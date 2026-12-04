"""Windows desktop launcher for Experiment Data Catalog."""
import argparse
import ctypes
import json
import logging
import os
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import traceback
from contextlib import closing, redirect_stderr, redirect_stdout, suppress
from ctypes import wintypes
from pathlib import Path, PureWindowsPath
from time import monotonic, sleep

from server import SCHEMA_VERSION, DataDirInUse, DataDirLock, SESSION_FILE, launch_url, make_server, prepare_file_replacement


TITLE = "实验数据目录 · Experiment Data Catalog"
PORT = 0
DESKTOP_SETTINGS = "desktop-settings.json"
MIN_WINDOW_SIZE = (780, 560)
MAX_LOG_SIZE = 5 * 1024 * 1024
TOOLBOX_TOOLS = {"xrd": "xrd", "tem": "tem", "sem": "tem", "uv-vis": "uvvis", "uvvis": "uvvis", "nmr": "nmr"}
BLOCKED_ATTACHMENT_SUFFIXES = frozenset("""
    .exe .com .bat .cmd .ps1 .psm1 .psd1 .vbs .vbe .js .jse .cjs .mjs .wsf .wsh .hta .scr .pif
    .msi .msp .msc .lnk .url .reg .jar .cpl .inf .scf .appref-ms .chm .py .pyw .dll .sys .drv .ocx
    .gadget .application .xbap .vxd .sh .bash .ps2 .ws .wsc .sct .slk .iqy .dqy .rqy .oqy
    .psc1 .psc2 .msh .msh1 .msh2 .mshxml .msh1xml .msh2xml .website .search-ms .searchconnector-ms
    .library-ms .settingcontent-ms .diagcab .appinstaller .appx .appxbundle .msix .msixbundle .msu
""".split())
SAFE_EXTERNAL_OPEN_SUFFIXES = frozenset("""
    .pdf .png .jpg .jpeg .gif .webp .tif .tiff .bmp .csv .tsv .txt .xy .asc .json .md .log .xlsx .xls
    .docx .doc .pptx .ppt .cif .xyz .vasp .mol .sdf .pdb .itx .opju .opj .raw .uxd .brml .ras .spc
    .jdx .dx .fid .mnova .dm3 .dm4 .ser .emi .mrc .zip .7z .tar .gz
""".split())


def local_state_dir():
    local = os.environ.get("LOCALAPPDATA")
    return (Path(local) if local else Path.home() / "AppData" / "Local") / "ExperimentDataCatalog"


def read_desktop_settings(state, *, updating=False):
    try:
        settings = json.loads((state / DESKTOP_SETTINGS).read_text(encoding="utf-8"))
        if isinstance(settings, dict):
            return settings
    except (FileNotFoundError, ValueError, RecursionError):
        pass
    except OSError:
        if updating:
            raise
    return {}


def update_desktop_settings(state, changes):
    import msvcrt

    state.mkdir(parents=True, exist_ok=True)
    path = state / DESKTOP_SETTINGS
    # The lock stays on the same file when another desktop window replaces the settings.
    with path.with_suffix(".lock").open("a+b") as lock:
        lock.seek(0)
        msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        try:
            data = {**read_desktop_settings(state, updating=True), **changes}
            with prepare_file_replacement(path, json.dumps(data, ensure_ascii=False).encode("utf-8")) as part:
                os.replace(part, path)
        finally:
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def preferred_window_background():
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize") as key:
            light, _ = winreg.QueryValueEx(key, "AppsUseLightTheme")
            if light == 0:
                return "#1c1e22"
    except (ImportError, OSError):
        pass
    return "#ffffff"


def window_dimensions(width, height):
    def dimension(value, default, lower, upper):
        return max(lower, min(upper, value)) if type(value) is int else default

    return dimension(width, 1280, MIN_WINDOW_SIZE[0], 3840), dimension(height, 850, MIN_WINDOW_SIZE[1], 2160)


def save_window_geometry(state, window):
    native = getattr(window, "native", None)
    placement = str(native.WindowState) if native is not None else ""
    if placement not in ("Normal", "Maximized", "Minimized"):
        return
    bounds = native.Size if placement == "Normal" else native.RestoreBounds
    # WinForms bounds are physical pixels. pywebview takes logical pixels at startup.
    scale = native._scale
    if not scale:
        return
    width, height = int(bounds.Width / scale), int(bounds.Height / scale)
    if width <= 0 or height <= 0:
        return
    width, height = window_dimensions(width, height)
    changes = {"window_width": width, "window_height": height}
    if placement != "Minimized":
        changes["window_maximized"] = placement == "Maximized"
    try:
        update_desktop_settings(state, changes)
    except OSError:
        logging.exception("Could not save desktop window geometry")


def saved_data_dir(state):
    try:
        path = read_desktop_settings(state).get("data_dir")
        if isinstance(path, str) and path.strip():
            saved = Path(path).expanduser().resolve()
            if not saved.exists() or saved.is_dir():
                return saved
    except (OSError, ValueError, RuntimeError):
        pass
    return state / "data"


def activate_catalog_window(data_dir):
    try:
        session = json.loads((data_dir / SESSION_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    pid = session.get("pid") if isinstance(session, dict) else None
    if type(pid) is not int or pid <= 0:
        return False

    user32 = ctypes.windll.user32
    enum_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.EnumWindows.argtypes = (enum_proc, wintypes.LPARAM)
    user32.GetWindowThreadProcessId.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
    user32.GetWindowTextW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
    user32.IsWindowVisible.argtypes = (wintypes.HWND,)
    user32.IsIconic.argtypes = (wintypes.HWND,)
    user32.ShowWindow.argtypes = (wintypes.HWND, ctypes.c_int)
    user32.SetForegroundWindow.argtypes = (wintypes.HWND,)
    match = None

    @enum_proc
    def search(hwnd, _):
        nonlocal match
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            title = ctypes.create_unicode_buffer(512)
            if user32.GetWindowTextW(hwnd, title, len(title)) and title.value.startswith(TITLE):
                match = hwnd
                return False
        return True

    user32.EnumWindows(search, 0)
    if match is None:
        return False
    if user32.IsIconic(match):
        user32.ShowWindow(match, 9)  # SW_RESTORE
    user32.SetForegroundWindow(match)
    return True


def find_lab_plot_toolbox():
    for value in (os.environ.get("LAB_PLOT_TOOLBOX_PATH"), read_desktop_settings(local_state_dir()).get("lab_plot_toolbox_path")):
        if isinstance(value, str) and value.strip():
            with suppress(OSError, ValueError, RuntimeError):
                path = Path(value.strip()).expanduser().resolve()
                if path.is_file():
                    return path
    base = Path(sys.executable if getattr(sys, "frozen", False) else __file__).resolve().parent
    candidates = (base / "LabPlotToolbox.exe", base.parent / "LabPlotToolbox.exe",
                  base.parent / "LabPlotToolbox" / "LabPlotToolbox.exe",
                  base.parent / "lab-plot-toolbox" / "main.py")
    return next((path for path in candidates if path.is_file()), None)


def reveal_in_explorer(path: Path):
    if os.name == "nt":
        shell, ole = ctypes.windll.shell32, ctypes.windll.ole32
        pidl_type = ctypes.c_void_p
        shell.ILCreateFromPathW.argtypes = (wintypes.LPCWSTR,)
        shell.ILCreateFromPathW.restype = pidl_type
        shell.SHOpenFolderAndSelectItems.argtypes = (pidl_type, wintypes.UINT, ctypes.POINTER(pidl_type), wintypes.DWORD)
        shell.SHOpenFolderAndSelectItems.restype = ctypes.c_long
        shell.ILFree.argtypes = (pidl_type,)
        shell.ILFree.restype = None
        ole.CoInitializeEx.argtypes = (ctypes.c_void_p, wintypes.DWORD)
        ole.CoInitializeEx.restype = ctypes.c_long
        ole.CoUninitialize.argtypes = ()
        ole.CoUninitialize.restype = None
        initialized = ole.CoInitializeEx(None, 2)
        try:
            item = shell.ILCreateFromPathW(str(path))
            if item:
                try:
                    if shell.SHOpenFolderAndSelectItems(item, 0, None, 0) == 0:
                        return
                finally:
                    shell.ILFree(item)
        finally:
            if initialized >= 0:
                ole.CoUninitialize()
    subprocess.Popen(f'explorer.exe /select,"{path}"')


def cleanup_attachment_folder(path):
    def retry_unlink(remove, name, _error):
        if remove is os.unlink:
            with suppress(OSError):
                mode = os.lstat(name).st_mode
                if stat.S_ISREG(mode) and not mode & stat.S_IWRITE:
                    os.chmod(name, mode | stat.S_IWRITE)
                    try:
                        remove(name)
                    except OSError:
                        os.chmod(name, mode)

    with suppress(OSError):
        shutil.rmtree(path, onerror=retry_unlink)


class DesktopAPI:
    _SWITCH_WAIT_SECONDS = 10.0

    def __init__(self, server, state, attachment_folder, webview):
        self._server = server
        self._state = state
        self._attachment_folder = attachment_folder
        self._webview = webview
        self._window = None
        self._bypass_close = False

    def _require_catalog_page(self):
        prefix = f"http://127.0.0.1:{self._server.server_port}{self._server.session_prefix}"
        if not (self._window.get_current_url() or "").startswith(prefix):
            raise PermissionError("请在本地实验目录页面中使用桌面控件。")

    def get_desktop_info(self):
        self._require_catalog_page()
        return {"desktop": True, "data_dir": str(self._server.store.data),
                "has_lab_plot_toolbox": bool(find_lab_plot_toolbox())}

    def pick_folder(self, initial_dir=""):
        self._require_catalog_page()
        directory = initial_dir or str(self._server.store.data)
        chosen = self._window.create_file_dialog(self._webview.FOLDER_DIALOG, directory=directory)
        return str(chosen[0]) if chosen else ""

    def switch_data_dir(self, path):
        self._require_catalog_page()
        if not isinstance(path, str) or not path.strip():
            raise ValueError("请选择数据目录。")
        resolved = Path(path.strip()).expanduser().resolve()
        if resolved == self._server.store.data.resolve():
            raise ValueError("当前已打开该数据目录。")
        resolved.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryFile(dir=resolved):
            pass
        try:
            with DataDirLock(resolved):
                pass
        except DataDirInUse as error:
            raise ValueError("目标数据目录正在被其他窗口使用。") from error
        database = resolved / "experiments.sqlite3"
        if database.is_file():
            try:
                with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
                    if db.execute("PRAGMA user_version").fetchone()[0] > SCHEMA_VERSION:
                        raise ValueError("目标数据目录数据库版本受限或已损坏，无法打开。")
                    db.execute("SELECT count(*) FROM sqlite_master").fetchone()
            except sqlite3.DatabaseError as error:
                raise ValueError("目标数据目录数据库版本受限或已损坏，无法打开。") from error
        command = [sys.executable]
        options = {"creationflags": subprocess.CREATE_NO_WINDOW}
        if getattr(sys, "frozen", False):
            options["env"] = dict(os.environ, PYINSTALLER_RESET_ENVIRONMENT="1")
        else:
            command.append(str(Path(__file__).resolve()))
        ready_path = Path(tempfile.mkdtemp(dir=self._attachment_folder)) / "ready.ok"
        launch_error = "无法打开目标数据目录，请检查目录状态。"
        pending = False
        try:
            try:
                process = subprocess.Popen([*command, "--data-dir", str(resolved), "--save-data-dir",
                                            "--switch-ready-file", str(ready_path)], **options)
            except OSError as error:
                raise RuntimeError(launch_error) from error
            poll = getattr(process, "poll", None)
            if callable(poll):
                deadline = monotonic() + self._SWITCH_WAIT_SECONDS
                while not ready_path.is_file():
                    if poll() is not None:
                        raise RuntimeError(launch_error)
                    remaining = deadline - monotonic()
                    if remaining <= 0:
                        pending = True
                        return {"ok": True, "pending": True, "data_dir": str(resolved)}
                    sleep(min(0.05, remaining))
            return {"ok": True, "data_dir": str(resolved)}
        finally:
            if not pending:
                cleanup_attachment_folder(ready_path.parent)

    def _save_data_dir(self):
        update_desktop_settings(self._state, {"data_dir": str(self._server.store.data.resolve())})

    def close_window(self):
        self._require_catalog_page()
        self._bypass_close = True
        self._window.destroy()

    def open_attachment_external(self, file_id, target="default"):
        self._require_catalog_page()
        if not isinstance(file_id, str) or not file_id or target not in ("default", "lab-plot-toolbox"):
            raise ValueError("请选择有效的附件与打开方式。")
        store = self._server.store
        with store.file_copy_lock:
            source, original, kind = store.file(file_id, include_kind=True)
            name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", original)
            if len(name) > 120:
                stem, suffix = os.path.splitext(name)
                name = stem[:100] + suffix[:20]
            name = name.rstrip(" .") or "attachment"
            is_reserved = getattr(os.path, "isreserved", None)
            reserved = (is_reserved(name) or is_reserved(Path(name).stem)) if is_reserved else PureWindowsPath(name).is_reserved()
            if reserved:
                name = "_" + name
            suffix = Path(name).suffix.lower()
            if (suffix or name.lower()) in BLOCKED_ATTACHMENT_SUFFIXES or name.lower() == "desktop.ini":
                raise ValueError("该文件类型存在执行风险，无法直接打开，请下载后检查。")
            toolbox = find_lab_plot_toolbox() if target == "lab-plot-toolbox" else None
            if target == "lab-plot-toolbox" and toolbox is None:
                raise FileNotFoundError("未找到 Lab Plot Toolbox。")
            copy = Path(tempfile.mkdtemp(dir=self._attachment_folder)) / name
            shutil.copyfile(source, copy)
            copy.chmod(stat.S_IREAD)
        if toolbox is None:
            if suffix in SAFE_EXTERNAL_OPEN_SUFFIXES:
                os.startfile(str(copy))
                return {"ok": True}
            reveal_in_explorer(copy)
            return {"ok": True, "revealed_only": True, "revealed": str(copy)}
        tool_key = TOOLBOX_TOOLS.get(kind.strip().lower(), "")
        command = [str(toolbox)]
        if tool_key:
            command.append(tool_key)
        if toolbox.suffix.lower() == ".py":
            python = toolbox.parent / ".venv" / "Scripts" / "pythonw.exe"
            if not python.is_file():
                python = ((shutil.which("pythonw") or shutil.which("python"))
                          if getattr(sys, "frozen", False) else sys.executable)
            if not python:
                raise FileNotFoundError("未找到用于启动 Lab Plot Toolbox 的 Python 环境。")
            command.insert(0, str(python))
        subprocess.Popen(command, cwd=toolbox.parent, creationflags=subprocess.CREATE_NO_WINDOW)
        reveal_in_explorer(copy)
        return {"ok": True, "revealed": str(copy), "tool": tool_key}


def guard_close(window, api, save_geometry=None):
    approved = checking = False

    def check():
        nonlocal approved, checking
        try:
            try:
                approved = window.run_js("window.confirmCatalogClose?.()") is not False
            except Exception:
                logging.exception("Could not confirm catalog close in WebView2")
                approved = True
            if approved:
                window.destroy()
        finally:
            checking = False

    def on_closing():
        nonlocal checking, save_geometry
        if api._bypass_close or approved or not window.events.loaded.is_set():
            if save_geometry is not None:
                save_geometry()
                save_geometry = None
            return True
        if not checking:
            checking = True
            # The host window's close event runs on the UI thread that must execute the script.
            threading.Thread(target=check, daemon=True).start()
        return False

    window.events.closing += on_closing


def run_desktop(data_dir, profile, port=PORT, save_data_dir=False, ready_file=""):
    with make_server(data_dir, port) as server:
        import webview
        from webview.guilib import initialize

        webview.settings["ALLOW_DOWNLOADS"] = True
        webview.settings["ALLOW_FILE_URLS"] = False
        if initialize("edgechromium").renderer != "edgechromium":
            raise RuntimeError("请安装 Microsoft Edge WebView2 Runtime。Install the Microsoft Edge WebView2 Runtime.")
        address = f"http://127.0.0.1:{server.server_port}"
        worker = threading.Thread(target=server.serve_forever, name="catalog-http", daemon=True)
        worker.start()
        folder = None
        try:
            folder = Path(tempfile.mkdtemp(prefix="catalog-attachments-"))
            print(f"WebView2: {address}\nData: {server.store.data}", flush=True)
            state = profile.parent
            api = DesktopAPI(server, state, folder, webview)
            settings = read_desktop_settings(state)
            width, height = window_dimensions(settings.get("window_width"), settings.get("window_height"))
            placement = {"maximized": True} if settings.get("window_maximized") is True else {}
            window = webview.create_window(TITLE, launch_url(server.server_port, server.session_token, desktop=1),
                                          js_api=api, width=width, height=height, min_size=MIN_WINDOW_SIZE,
                                          background_color=preferred_window_background(), **placement)
            api._window = window
            guard_close(window, api, lambda: save_window_geometry(state, window))
            if save_data_dir or ready_file:
                loaded = False
                load_lock = threading.Lock()

                def on_loaded():
                    nonlocal loaded
                    with load_lock:
                        if loaded:
                            return
                        try:
                            api._require_catalog_page()
                        except PermissionError:
                            return
                        if save_data_dir:
                            api._save_data_dir()
                        if ready_file:
                            path = Path(ready_file)
                            with suppress(FileNotFoundError), prepare_file_replacement(path, b"ok") as part:
                                os.replace(part, path)
                        loaded = True

                window.events.loaded += on_loaded
            webview.start(gui="edgechromium", private_mode=False, storage_path=str(profile))
        finally:
            try:
                server.shutdown()
                worker.join()
            finally:
                if folder is not None:
                    cleanup_attachment_folder(folder)


def main():
    if sys.platform != "win32":
        raise SystemExit("The desktop trial runs on Windows.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, help="Catalog data folder containing experiments.sqlite3 and files")
    parser.add_argument("--port", type=int, default=PORT, help="Local HTTP port (0 chooses a free port)")
    parser.add_argument("--save-data-dir", action="store_true", help="Remember the data folder after opening it")
    parser.add_argument("--switch-ready-file", default="")
    args = parser.parse_args()
    state = local_state_dir()
    log_path = state / "desktop.log"
    try:
        state.mkdir(parents=True, exist_ok=True)
        data_dir = (args.data_dir or saved_data_dir(state)).resolve()
        rotation_error = None
        try:
            if log_path.stat().st_size >= MAX_LOG_SIZE:
                log_path.replace(log_path.with_name("desktop.log.1"))
        except FileNotFoundError:
            pass
        except PermissionError as error:
            # Another desktop instance can have the log open without Windows delete sharing.
            rotation_error = error
        with log_path.open("a", encoding="utf-8", buffering=1) as log, redirect_stdout(log), redirect_stderr(log):
            if rotation_error:
                print(f"Could not rotate desktop.log: {rotation_error}")
            try:
                run_desktop(data_dir, state / "webview", args.port,
                            save_data_dir=args.save_data_dir, ready_file=args.switch_ready_file)
            except DataDirInUse as error:
                print(error)
                raise
            except Exception:
                traceback.print_exc()
                raise
    except DataDirInUse as error:
        if args.save_data_dir:
            return 1
        if activate_catalog_window(data_dir):
            return 0
        ctypes.windll.user32.MessageBoxW(0, str(error), TITLE, 0x40)
        return 1
    except Exception as error:
        if args.save_data_dir:
            return 1
        ctypes.windll.user32.MessageBoxW(0, f"无法启动实验数据目录。\nCould not open the catalog.\n\n{error}\n\n{log_path}", TITLE, 0x10)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
