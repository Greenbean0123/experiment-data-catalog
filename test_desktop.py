"""Test the Windows desktop launcher and its release ZIP using temporary catalogs."""
import ctypes
import errno
import io
import json
import os
import platform
import socket
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile
from contextlib import ExitStack, closing, contextmanager, redirect_stdout
from ctypes import wintypes
from http.client import HTTPConnection, HTTPException
from importlib.util import find_spec
from pathlib import Path, PurePosixPath
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch
from urllib.parse import parse_qs, urlencode, urlsplit

import desktop
import package_desktop
from package_app import FILES, ROOT
from package_desktop import APP_NAME, EXCLUDED_FILES, NOTICE_ENTRIES, RELEASE_NAME, RELEASE_ZIP
from server import APP_ID, SCHEMA_VERSION, SESSION_FILE, DataDirInUse, DataDirLock, Handler, make_server
from test_server import create_schema_zero_catalog, serving


def get(port, path, headers=None):
    client = HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        client.request("GET", path, headers=headers or {})
        with client.getresponse() as response:
            return response.status, response.read(), response.headers
    finally:
        client.close()


@unittest.skipUnless(sys.platform == "win32", "the desktop wrapper runs on Windows")
class DesktopTests(unittest.TestCase):
    def setUp(self):
        scope = ExitStack()
        self.addCleanup(scope.close)
        self.root = Path(scope.enter_context(tempfile.TemporaryDirectory(prefix="catalog-desktop-"))).resolve()
        self.state = self.root / "local" / "ExperimentDataCatalog"
        scope.enter_context(patch.dict(os.environ, LOCALAPPDATA=str(self.state.parent)))
        os.environ.pop("LAB_PLOT_TOOLBOX_PATH", None)
        self.dialog = scope.enter_context(patch.object(desktop.ctypes.windll.user32, "MessageBoxW"))
        self.webview = Mock(settings={}, FOLDER_DIALOG=object(), create_window=Mock(return_value=MagicMock()))
        guilib = Mock()
        guilib.initialize.return_value.renderer = "edgechromium"
        scope.enter_context(patch.dict(sys.modules, {"webview": self.webview, "webview.guilib": guilib}))

    def show_catalog_page(self, api):
        server = api._server
        window = self.webview.create_window.return_value
        window.get_current_url.return_value = f"http://127.0.0.1:{server.server_port}{server.session_prefix}?desktop=1"
        return window

    def test_data_dir_argument_is_resolved(self):
        (self.root / "input").mkdir()
        argument = self.root / "input" / ".." / "catalog"
        with patch.object(sys, "argv", ["desktop.py", "--data-dir", str(argument)]), \
                patch.object(desktop, "run_desktop") as run:
            self.assertEqual(desktop.main(), 0)
        run.assert_called_once_with(self.root / "catalog", self.state / "webview", 0, save_data_dir=False, ready_file="")

    def test_default_data_dir_is_under_local_app_data(self):
        with patch.object(sys, "argv", ["desktop.py"]), patch.object(desktop, "run_desktop") as run:
            self.assertEqual(desktop.main(), 0)
        self.assertEqual(desktop.PORT, 0)
        run.assert_called_once_with(self.state / "data", self.state / "webview", 0, save_data_dir=False, ready_file="")

    def test_saved_directory_reloads_and_explicit_arguments_override_it(self):
        self.state.mkdir(parents=True)
        prefs = self.state / desktop.DESKTOP_SETTINGS
        path = self.root / "实验台账"
        prefs.write_text(json.dumps({"data_dir": str(path)}, ensure_ascii=False), encoding="utf-8")
        with patch.object(sys, "argv", ["desktop.py"]), patch.object(desktop, "run_desktop") as run:
            self.assertEqual(desktop.main(), 0)
        run.assert_called_once_with(path, self.state / "webview", 0, save_data_dir=False, ready_file="")
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        explicit = self.root / "Other catalog"
        with patch.object(sys, "argv", ["desktop.py", "--data-dir", str(explicit), "--port", str(port)]), \
                patch.object(desktop, "run_desktop") as run:
            self.assertEqual(desktop.main(), 0)
        run.assert_called_once_with(explicit, self.state / "webview", port, save_data_dir=False, ready_file="")
        self.assertEqual(json.loads(prefs.read_text(encoding="utf-8")), {"data_dir": str(path)})
        path.write_text("This path is a file", encoding="utf-8")
        self.assertEqual(desktop.saved_data_dir(self.state), self.state / "data")
        for content in ("invalid", "[]", '{"data_dir":" "}', '{"data_dir":12}'):
            prefs.write_text(content, encoding="utf-8")
            self.assertEqual(desktop.saved_data_dir(self.state), self.state / "data")

    def test_preferred_window_background_reads_theme_and_falls_back(self):
        import winreg

        with patch.object(winreg, "OpenKey", return_value=MagicMock()) as open_key, \
                patch.object(winreg, "QueryValueEx", side_effect=[(0, winreg.REG_DWORD), (1, winreg.REG_DWORD), OSError()]):
            self.assertEqual(desktop.preferred_window_background(), "#1c1e22")
            self.assertEqual(desktop.preferred_window_background(), "#ffffff")
            self.assertEqual(desktop.preferred_window_background(), "#ffffff")
        open_key.assert_called_with(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        with patch.dict(sys.modules, {"winreg": None}):
            self.assertEqual(desktop.preferred_window_background(), "#ffffff")

    def test_window_restores_and_saves_normal_dimensions_from_maximized_close(self):
        self.state.mkdir(parents=True)
        prefs = self.state / desktop.DESKTOP_SETTINGS
        initial = {"data_dir": str(self.root / "First catalog"), "note": "keep", "window_width": 4999,
                   "window_height": 400, "window_maximized": True}
        prefs.write_text(json.dumps(initial), encoding="utf-8")
        other = str(self.root / "Second catalog")
        closing = self.webview.create_window.return_value.events.closing

        def close_window(**_settings):
            options = self.webview.create_window.call_args.kwargs
            self.assertEqual((options["width"], options["height"], options["min_size"]), (3840, 560, (780, 560)))
            self.assertIs(options["maximized"], True)
            self.assertEqual(options["background_color"], "#1c1e22")
            api = options["js_api"]
            window = self.show_catalog_page(api)
            window.events.loaded.is_set.return_value = True
            close, = closing.__iadd__.call_args.args
            window.destroy.side_effect = lambda: self.assertTrue(close())
            window.native = SimpleNamespace(WindowState="Maximized", RestoreBounds=SimpleNamespace(Width=1725, Height=1000),
                                            Size=SimpleNamespace(Width=3000, Height=1500), _scale=1.25)
            desktop.update_desktop_settings(self.state, {"data_dir": other})
            api.close_window()

        self.webview.start.side_effect = close_window
        with redirect_stdout(io.StringIO()), patch.object(desktop, "preferred_window_background", return_value="#1c1e22"):
            desktop.run_desktop(self.root / "catalog", self.state / "webview")
        self.assertEqual(json.loads(prefs.read_text(encoding="utf-8")),
                         {**initial, "data_dir": other, "window_width": 1380, "window_height": 800})

    def test_window_dimensions_ignore_invalid_settings_and_do_not_restore_minimized(self):
        self.assertEqual(desktop.window_dimensions(True, "800"), (1280, 850))
        self.assertEqual(desktop.window_dimensions(1, 5000), (780, 2160))
        window = SimpleNamespace(native=SimpleNamespace(WindowState="Normal", _scale=1,
                                                        Size=SimpleNamespace(Width=1140, Height=750)))
        desktop.update_desktop_settings(self.state, {"window_maximized": True, "data_dir": "catalog"})
        desktop.save_window_geometry(self.state, window)
        self.assertEqual(desktop.read_desktop_settings(self.state),
                         {"data_dir": "catalog", "window_width": 1140, "window_height": 750, "window_maximized": False})
        window.native.WindowState = "Minimized"
        window.native.RestoreBounds = SimpleNamespace(Width=1200, Height=800)
        desktop.save_window_geometry(self.state, window)
        self.assertEqual(desktop.read_desktop_settings(self.state),
                         {"data_dir": "catalog", "window_width": 1200, "window_height": 800, "window_maximized": False})

    def test_window_uses_live_session_and_releases_lock_on_close(self):
        data_dir = self.root / "catalog"
        session_path = data_dir / SESSION_FILE

        def close_window(**_settings):
            session = json.loads(session_path.read_text(encoding="utf-8"))
            url = urlsplit(self.webview.create_window.call_args.args[1])
            self.assertEqual((url.scheme, url.netloc, url.path), ("http", f"127.0.0.1:{session['port']}", "/"))
            self.assertEqual(parse_qs(url.query), {"token": [session["token"]], "desktop": ["1"]})
            self.assertEqual(get(session["port"], f"/?{url.query}")[0], 303)
            options = self.webview.create_window.call_args.kwargs
            self.assertEqual((options["width"], options["height"]), (1280, 850))
            self.assertNotIn("maximized", options)
            api = options["js_api"]
            window = self.show_catalog_page(api)
            with patch.object(desktop, "find_lab_plot_toolbox", return_value=None):
                self.assertEqual(api.get_desktop_info(), {"desktop": True, "data_dir": str(data_dir), "has_lab_plot_toolbox": False})
            window.create_file_dialog.return_value = (str(self.root),)
            self.assertEqual(api.pick_folder(str(self.root)), str(self.root))
            window.create_file_dialog.assert_called_with(self.webview.FOLDER_DIALOG, directory=str(self.root))
            window.create_file_dialog.return_value = None
            self.assertEqual(api.pick_folder(), "")
            window.create_file_dialog.assert_called_with(self.webview.FOLDER_DIALOG, directory=str(data_dir))

        self.webview.start.side_effect = close_window
        with redirect_stdout(io.StringIO()), patch.object(Handler, "log_message"):
            desktop.run_desktop(data_dir, self.state / "webview")
        self.webview.start.assert_called_once_with(gui="edgechromium", private_mode=False,
                                                   storage_path=str(self.state / "webview"))
        self.assertFalse(session_path.exists())
        with make_server(data_dir, 0):
            pass

    def test_distinct_catalogs_can_listen_on_two_ephemeral_ports(self):
        first, second = self.root / "first", self.root / "second"
        ports = []

        def run_other(**_settings):
            window_url = self.webview.create_window.call_args.args[1]
            port = urlsplit(window_url).port
            ports.append(port)
            self.assertEqual(get(port, "/api/health")[0], 200)
            if len(ports) == 1:
                desktop.run_desktop(second, self.state / "webview")
                self.assertEqual(get(port, "/api/health")[0], 200)

        self.webview.start.side_effect = run_other
        with redirect_stdout(io.StringIO()), patch.object(Handler, "log_message"):
            desktop.run_desktop(first, self.state / "webview")
        self.assertEqual(len(set(ports)), 2)
        self.assertTrue(all(0 < port <= 65535 for port in ports))
        self.assertFalse((first / SESSION_FILE).exists())
        self.assertFalse((second / SESSION_FILE).exists())

    def test_locked_catalog_is_reported_without_writing_to_it(self):
        data_dir = self.root / "catalog"
        with make_server(data_dir, 0) as owner:
            owner.store.save({"sample_id": "S-001", "notes": "demo sample"})
            session_path = data_dir / SESSION_FILE
            before = sorted(data_dir.rglob("*")), owner.store.db.read_bytes(), session_path.read_bytes()
            with patch.object(sys, "argv", ["desktop.py", "--data-dir", str(data_dir)]), \
                    patch.object(desktop, "activate_catalog_window", return_value=False) as activate:
                self.assertEqual(desktop.main(), 1)
            activate.assert_called_once_with(data_dir)
            self.webview.create_window.assert_not_called()
            self.webview.start.assert_not_called()
            self.dialog.assert_called_once()
            self.assertEqual(self.dialog.call_args.args[3], 0x40)
            message = "This data folder is already open in another Experiment Data Catalog window or service."
            self.assertIn(message, self.dialog.call_args.args[1])
            self.assertIn(message, (self.state / "desktop.log").read_text(encoding="utf-8"))
            self.assertEqual((sorted(data_dir.rglob("*")), owner.store.db.read_bytes(), session_path.read_bytes()), before)

    def test_duplicate_launch_restores_only_the_owning_catalog_window(self):
        data_dir = self.root / "catalog"
        user32 = Mock()

        def window_pid(hwnd, output):
            output._obj.value = 999 if hwnd == 101 else os.getpid()
            return 1

        def title(hwnd, buffer, length):
            value = "Unrelated window" if hwnd == 102 else desktop.TITLE + " — catalog"
            buffer.value = value[:length - 1]
            return len(buffer.value)

        def enum_windows(callback, parameter):
            for hwnd in (101, 102, 103, 104):
                if not callback(hwnd, parameter):
                    return False
            return True

        user32.EnumWindows.side_effect = enum_windows
        user32.GetWindowThreadProcessId.side_effect = window_pid
        user32.GetWindowTextW.side_effect = title
        user32.IsWindowVisible.return_value = True
        user32.IsIconic.return_value = True
        user32.SetForegroundWindow.return_value = 0
        with make_server(data_dir, 0), patch.object(desktop.ctypes.windll, "user32", user32), \
                patch.object(sys, "argv", ["desktop.py", "--data-dir", str(data_dir)]):
            self.assertEqual(desktop.main(), 0)
        user32.ShowWindow.assert_called_once_with(103, 9)
        user32.SetForegroundWindow.assert_called_once_with(103)
        user32.MessageBoxW.assert_not_called()
        self.webview.create_window.assert_not_called()

    def test_switch_data_directory_validates_and_relaunches_without_saving_in_parent(self):
        existing = self.root / "catalog"
        with make_server(existing, 0) as service, patch.object(desktop.subprocess, "Popen", return_value=None) as launch:
            api = desktop.DesktopAPI(service, self.state, self.root, self.webview)
            api._window = self.show_catalog_page(api)
            path = self.root / "new folder" / "nested"
            other = self.root / "fake.txt"
            other.write_bytes(b"not a folder")
            for invalid, message in ((None, "请选择数据目录。"), ("", "请选择数据目录。"),
                                     (" ", "请选择数据目录。"), (str(existing), "当前已打开该数据目录。")):
                with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, message):
                    api.switch_data_dir(invalid)
            with self.assertRaises(OSError):
                api.switch_data_dir(str(other))
            launch.assert_not_called()
            self.assertFalse((self.state / desktop.DESKTOP_SETTINGS).exists())
            self.assertEqual(api.switch_data_dir(str(path)), {"ok": True, "data_dir": str(path)})
            self.assertTrue(path.is_dir())
            self.assertEqual(list(path.iterdir()), [path / DataDirLock.FILENAME])
            with DataDirLock(path):
                pass
            args = launch.call_args.args[0]
            self.assertEqual(args[:-1], [sys.executable, str(Path(desktop.__file__).resolve()), "--data-dir", str(path),
                                         "--save-data-dir", "--switch-ready-file"])
            receipt = Path(args[-1])
            self.assertEqual((receipt.name, receipt.parent.parent), ("ready.ok", self.root))
            self.assertFalse(receipt.parent.exists())
            self.assertEqual(launch.call_args.kwargs, {"creationflags": subprocess.CREATE_NO_WINDOW})
            self.assertFalse((self.state / desktop.DESKTOP_SETTINGS).exists())
            launch.reset_mock()
            frozen = self.root / "frozen data"
            fake_exe = str(self.root / "ExperimentDataCatalog.exe")
            with patch.object(sys, "frozen", True, create=True), patch.object(sys, "executable", fake_exe):
                self.assertEqual(api.switch_data_dir(str(frozen)), {"ok": True, "data_dir": str(frozen)})
            args = launch.call_args.args[0]
            self.assertEqual(args[:-1], [fake_exe, "--data-dir", str(frozen), "--save-data-dir", "--switch-ready-file"])
            self.assertNotEqual(Path(args[-1]), receipt)
            self.assertEqual(launch.call_args.kwargs["creationflags"], subprocess.CREATE_NO_WINDOW)
            self.assertEqual(launch.call_args.kwargs["env"]["PYINSTALLER_RESET_ENVIRONMENT"], "1")
            self.assertFalse((self.state / desktop.DESKTOP_SETTINGS).exists())

    def test_switch_rejects_a_locked_or_unreadable_target_without_saving(self):
        existing, locked = self.root / "catalog", self.root / "locked"
        corrupt, future = self.root / "corrupted #库", self.root / "newer #库"
        for path in (corrupt, future):
            path.mkdir()
        (corrupt / "experiments.sqlite3").write_bytes(b"not a SQLite catalog")
        with closing(sqlite3.connect(future / "experiments.sqlite3")) as db:
            db.execute(f"PRAGMA user_version={SCHEMA_VERSION + 1}")
        self.state.mkdir(parents=True)
        settings = self.state / desktop.DESKTOP_SETTINGS
        prefs = json.dumps({"data_dir": str(existing)})
        settings.write_text(prefs, encoding="utf-8")
        invalid_database = "目标数据目录数据库版本受限或已损坏，无法打开。"
        with make_server(existing, 0) as service, make_server(locked, 0), \
                patch.object(desktop.subprocess, "Popen") as launch:
            api = desktop.DesktopAPI(service, self.state, self.root, self.webview)
            api._window = self.show_catalog_page(api)
            for target, message in ((locked, "目标数据目录正在被其他窗口使用。"),
                                    (corrupt, invalid_database), (future, invalid_database)):
                database = target / "experiments.sqlite3"
                before = database.read_bytes()
                with self.subTest(target=target), self.assertRaisesRegex(ValueError, message):
                    api.switch_data_dir(str(target))
                self.assertEqual(database.read_bytes(), before)
                self.assertEqual(settings.read_text(encoding="utf-8"), prefs)
            launch.assert_not_called()

    def test_switch_reports_child_failure_and_timeout_until_ready_receipt(self):
        existing, target = self.root / "catalog", self.root / "valid #库"
        self.state.mkdir(parents=True)
        settings = self.state / desktop.DESKTOP_SETTINGS
        previous = json.dumps({"data_dir": str(existing)})
        settings.write_text(previous, encoding="utf-8")
        with make_server(target, 0):
            pass
        launch_error = "无法打开目标数据目录，请检查目录状态。"
        with make_server(existing, 0) as service, patch.object(desktop.subprocess, "Popen") as launch:
            api = desktop.DesktopAPI(service, self.state, self.root, self.webview)
            api._window = self.show_catalog_page(api)
            launch.return_value.poll.return_value = 1
            with self.assertRaisesRegex(RuntimeError, launch_error):
                api.switch_data_dir(str(target))
            launch.side_effect = OSError()
            with self.assertRaisesRegex(RuntimeError, launch_error):
                api.switch_data_dir(str(target))
            launch.side_effect = None
            launch.return_value.poll.side_effect = [None, 1]
            with patch.object(desktop, "monotonic", side_effect=(0, 2.5)), patch.object(desktop, "sleep") as wait:
                with self.assertRaisesRegex(RuntimeError, launch_error):
                    api.switch_data_dir(str(target))
                wait.assert_called_once()
            failed_receipt = Path(launch.call_args.args[0][-1])
            self.assertFalse(failed_receipt.parent.exists())
            self.assertEqual(settings.read_text(encoding="utf-8"), previous)

            launch.return_value.poll.side_effect = None
            launch.return_value.poll.return_value = None
            settings.write_text(json.dumps({"data_dir": str(target)}), encoding="utf-8")
            with patch.object(desktop, "monotonic", side_effect=(0, 11)):
                self.assertEqual(api.switch_data_dir(str(target)), {"ok": True, "pending": True, "data_dir": str(target)})
            pending_receipt = Path(launch.call_args.args[0][-1])
            self.assertTrue(pending_receipt.parent.is_dir())
            self.assertFalse(pending_receipt.exists())
            api._window.destroy.assert_not_called()

            def ready(command, **_options):
                Path(command[-1]).write_bytes(b"ok")
                return launch.return_value

            launch.side_effect = ready
            with patch.object(desktop, "sleep") as wait:
                self.assertEqual(api.switch_data_dir(str(target)), {"ok": True, "data_dir": str(target)})
                wait.assert_not_called()
            self.assertFalse(Path(launch.call_args.args[0][-1]).parent.exists())

    def test_switch_child_saves_and_signals_once_the_catalog_page_loads(self):
        previous, target = self.root / "catalog", self.root / "target"
        self.state.mkdir(parents=True)
        settings = self.state / desktop.DESKTOP_SETTINGS
        ready = self.root / "ready.ok"
        prefs = {"data_dir": str(previous), "lab_plot_toolbox_path": str(self.root / "Toolbox.exe")}
        settings.write_text(json.dumps(prefs), encoding="utf-8")
        loaded_event = self.webview.create_window.return_value.events.loaded
        loaded_event.__iadd__.return_value = loaded_event

        def check_started(**_settings):
            session = json.loads((target / SESSION_FILE).read_text(encoding="utf-8"))
            self.assertEqual(get(session["port"], "/api/health", {"X-Catalog-Token": session["token"]})[0], 200)
            self.assertEqual(json.loads(settings.read_text(encoding="utf-8")), prefs)
            self.assertFalse(ready.exists())
            window = self.webview.create_window.return_value
            loaded = window.events.loaded.__iadd__.call_args.args[0]
            window.get_current_url.return_value = "about:blank"
            loaded()
            self.assertFalse(ready.exists())
            self.assertEqual(json.loads(settings.read_text(encoding="utf-8")), prefs)
            self.show_catalog_page(self.webview.create_window.call_args.kwargs["js_api"])
            loaded()
            self.assertEqual(json.loads(settings.read_text(encoding="utf-8")), {**prefs, "data_dir": str(target)})
            self.assertEqual(ready.read_bytes(), b"ok")
            with patch.object(desktop.os, "replace", side_effect=AssertionError("Repeated load wrote settings")):
                loaded()

        args = ["desktop.py", "--data-dir", str(target), "--save-data-dir", "--switch-ready-file", str(ready)]
        with patch.object(sys, "argv", args), \
                patch.object(Handler, "log_message"):
            with make_server(target, 0):
                self.assertEqual(desktop.main(), 1)
                self.assertEqual(json.loads(settings.read_text(encoding="utf-8")), prefs)
                self.webview.start.assert_not_called()
            self.webview.start.side_effect = RuntimeError("WebView2 failed before loading the catalog")
            self.assertEqual(desktop.main(), 1)
            self.assertEqual(json.loads(settings.read_text(encoding="utf-8")), prefs)
            self.assertFalse(ready.exists())
            self.webview.start.side_effect = check_started
            self.assertEqual(desktop.main(), 0, (self.state / "desktop.log").read_text(encoding="utf-8"))
        self.dialog.assert_not_called()
        self.assertEqual(desktop.saved_data_dir(self.state), target)
        self.assertFalse(list(self.state.glob(".part-*")))

    def test_external_apps_get_read_only_isolated_attachment_copies(self):
        data_dir = self.root / "catalog"
        toolbox = self.root / "LabPlotToolbox.exe"
        script = self.root / "toolbox" / "main.py"
        python = script.parent / ".venv" / "Scripts" / "pythonw.exe"
        python.parent.mkdir(parents=True)
        for path in (toolbox, script, python):
            path.touch()
        opened = []

        def record_copy(path):
            copy = Path(path)
            self.assertEqual(copy.read_bytes(), b"1,2\n")
            self.assertFalse(copy.stat().st_mode & stat.S_IWRITE)
            opened.append(copy)

        def run_actions(**_settings):
            api = self.webview.create_window.call_args.kwargs["js_api"]
            self.show_catalog_page(api)
            store = api._server.store
            record = store.save({"sample_id": "External copies"})
            key = store.add_file(record, 'CON.trace:1.csv', "XRD", io.BytesIO(b"1,2\n"), 4)
            source, _ = store.file(key)
            with patch.object(desktop.os, "startfile", side_effect=record_copy), \
                    patch.object(desktop, "find_lab_plot_toolbox", return_value=toolbox), \
                    patch.object(desktop, "reveal_in_explorer") as select_file, \
                    patch.object(desktop.subprocess, "Popen") as launch:
                def open_with_toolbox(file_id, tool, command):
                    launch.reset_mock()
                    select_file.reset_mock()
                    result = api.open_attachment_external(file_id, "lab-plot-toolbox")
                    revealed = result["revealed"]
                    self.assertEqual(result, {"ok": True, "revealed": revealed, "tool": tool})
                    cwd = script.parent if command[0] == str(python) else toolbox.parent
                    launch.assert_called_once_with(command, cwd=cwd, creationflags=subprocess.CREATE_NO_WINDOW)
                    select_file.assert_called_once_with(Path(revealed))
                    record_copy(revealed)

                self.assertTrue(api.get_desktop_info()["has_lab_plot_toolbox"])
                self.assertEqual(api.open_attachment_external(key), {"ok": True})
                self.assertEqual(opened[0].name, "_CON.trace_1.csv")
                self.assertNotEqual(opened[0], source)
                # Even a program that deliberately clears the read-only flag can only alter its copy.
                opened[0].chmod(stat.S_IWRITE)
                opened[0].write_bytes(b"changed")
                open_with_toolbox(key, "xrd", [str(toolbox), "xrd"])
                self.assertNotEqual(opened[0], opened[1])
                with patch.object(desktop, "find_lab_plot_toolbox", return_value=script):
                    open_with_toolbox(key, "xrd", [str(python), str(script), "xrd"])
                for kind in ("UV-Vis", "UVVis"):
                    store.add_catalog_item("categories", {"name": kind})
                for kind, tool in (("TEM", "tem"), ("SEM", "tem"), ("UV-Vis", "uvvis"), ("UVVis", "uvvis"),
                                   ("NMR", "nmr"), ("DFT", "")):
                    with self.subTest(kind=kind):
                        file_id = store.add_file(record, "trace.csv", kind, io.BytesIO(b"1,2\n"), 4)
                        command = [str(toolbox), tool] if tool else [str(toolbox)]
                        open_with_toolbox(file_id, tool, command)
            with patch.object(desktop, "find_lab_plot_toolbox", return_value=None):
                with self.assertRaisesRegex(FileNotFoundError, "未找到 Lab Plot Toolbox。"):
                    api.open_attachment_external(key, "lab-plot-toolbox")
            with patch.object(desktop, "find_lab_plot_toolbox", return_value=self.root / "main.py"), \
                    patch.object(desktop.shutil, "which", return_value=None), \
                    patch.object(sys, "frozen", True, create=True), \
                    self.assertRaisesRegex(FileNotFoundError, "未找到用于启动 Lab Plot Toolbox 的 Python 环境。"):
                api.open_attachment_external(key, "lab-plot-toolbox")
            with self.assertRaisesRegex(ValueError, "请选择有效的附件与打开方式。"):
                api.open_attachment_external(key, "unknown")
            self.assertEqual(source.read_bytes(), b"1,2\n")

        self.webview.start.side_effect = run_actions
        with redirect_stdout(io.StringIO()), patch.object(Handler, "log_message"):
            desktop.run_desktop(data_dir, self.state / "webview")
        self.assertEqual(len(opened), 9)
        self.assertFalse(opened[0].parent.parent.exists())
        self.assertFalse((data_dir / SESSION_FILE).exists())

    def test_shell_attachment_open_rejects_executable_suffixes_before_copy(self):
        folder = self.root / "attachment copies"
        folder.mkdir()
        self.addCleanup(desktop.cleanup_attachment_folder, folder)
        dangerous = """
            exe com bat cmd ps1 psm1 psd1 vbs vbe js jse cjs mjs wsf wsh hta scr pif msi msp msc lnk url
            reg jar cpl inf scf appref-ms chm py pyw dll sys drv ocx gadget application xbap vxd sh bash ps2
            ws wsc sct slk iqy dqy rqy oqy
        """.split()
        with make_server(self.root / "catalog", 0) as service, patch.object(desktop.os, "startfile") as shell_open, \
                patch.object(desktop, "reveal_in_explorer") as reveal:
            api = desktop.DesktopAPI(service, self.state, folder, self.webview)
            api._window = self.show_catalog_page(api)
            store = service.store
            record = store.save({"sample_id": "External attachment types"})

            def attach(name):
                return store.add_file(record, name, "XRD", io.BytesIO(b"data"), 4)

            for name in [*(f"trace.csv.{extension.upper()} . " for extension in dangerous), ".ExE", "Desktop.INI ."]:
                with self.subTest(name=name), self.assertRaisesRegex(ValueError, "该文件类型存在执行风险，无法直接打开，请下载后检查。"):
                    api.open_attachment_external(attach(name))
            shell_open.assert_not_called()
            reveal.assert_not_called()
            self.assertEqual(list(folder.iterdir()), [])
            for name, sanitized in (("trace.xy", "trace.xy"), ("intensity.RAW", "intensity.RAW"),
                                    ("plot.ASC .", "plot.ASC"), ("LPT1.csv", "_LPT1.csv")):
                with self.subTest(name=name):
                    self.assertEqual(api.open_attachment_external(attach(name)), {"ok": True})
                    opened = Path(shell_open.call_args.args[0])
                    self.assertEqual(opened.name, sanitized)
                    self.assertEqual(opened.read_bytes(), b"data")
            reveal.assert_not_called()
            shell_open.reset_mock()
            reveal_only = [(f"scan.{ext}", f"scan.{ext}") for ext in ("html", "htm", "svg", "mht", "mhtml", "xhtml",
                                                                    "xml", "ini", "custom")]
            reveal_only.extend((("acquisition", "acquisition"), ("CON" + " " * 116 + "discarded", "_CON")))
            for name, sanitized in reveal_only:
                with self.subTest(name=name):
                    result = api.open_attachment_external(attach(name))
                    copy = Path(result["revealed"])
                    self.assertEqual(result, {"ok": True, "revealed_only": True, "revealed": str(copy)})
                    self.assertEqual((copy.name, copy.read_bytes()), (sanitized, b"data"))
                    self.assertFalse(copy.stat().st_mode & stat.S_IWRITE)
                    reveal.assert_called_with(copy)
            shell_open.assert_not_called()
            self.assertEqual(reveal.call_count, len(reveal_only))

    def test_explorer_selection_handles_commas_spaces_and_full_width_pointers(self):
        path = self.root / "trace #1, 数据.csv"
        pidl = 0x1234567812345678 if ctypes.sizeof(ctypes.c_void_p) == 8 else 0x12345678
        for initialized, result in ((0, 0), (1, -1), (-2147417850, -1)):
            shell, ole = Mock(), Mock()
            shell.ILCreateFromPathW.return_value = pidl
            shell.SHOpenFolderAndSelectItems.return_value = result
            ole.CoInitializeEx.return_value = initialized
            with self.subTest(initialized=initialized, result=result), \
                    patch.object(desktop.ctypes.windll, "shell32", shell), patch.object(desktop.ctypes.windll, "ole32", ole), \
                    patch.object(desktop.subprocess, "Popen") as launch:
                desktop.reveal_in_explorer(path)
                shell.ILCreateFromPathW.assert_called_once_with(str(path))
                self.assertIs(shell.ILCreateFromPathW.restype, ctypes.c_void_p)
                self.assertIs(shell.SHOpenFolderAndSelectItems.argtypes[0], ctypes.c_void_p)
                self.assertIs(shell.ILFree.argtypes[0], ctypes.c_void_p)
                shell.SHOpenFolderAndSelectItems.assert_called_once_with(pidl, 0, None, 0)
                shell.ILFree.assert_called_once_with(pidl)
                ole.CoInitializeEx.assert_called_once_with(None, 2)
                self.assertEqual(ole.CoUninitialize.call_count, int(initialized >= 0))
                if result:
                    launch.assert_called_once_with(f'explorer.exe /select,"{path}"')
                else:
                    launch.assert_not_called()

    def test_exit_removes_read_only_copies_and_tolerates_an_open_copy(self):
        data_dir = self.root / "catalog"
        copied = []

        def hold_first_copy(path):
            copy = Path(path)
            self.assertFalse(copy.stat().st_mode & stat.S_IWRITE)
            if not copied:
                viewer.enter_context(copy.open("rb"))
            copied.append(copy)

        def run_viewer(**_settings):
            api = self.webview.create_window.call_args.kwargs["js_api"]
            self.show_catalog_page(api)
            self.addCleanup(desktop.cleanup_attachment_folder, api._attachment_folder)
            store = api._server.store
            record = store.save({"sample_id": "Locked copy"})
            key = store.add_file(record, "spectrum.csv", "XRD", io.BytesIO(b"1,2"), 3)
            api.open_attachment_external(key)
            api.open_attachment_external(key)

        self.webview.start.side_effect = run_viewer
        with ExitStack() as viewer, patch.object(tempfile, "tempdir", str(self.root)), \
                patch.object(desktop.os, "startfile", side_effect=hold_first_copy), \
                patch.object(sys, "argv", ["desktop.py", "--data-dir", str(data_dir)]):
            self.assertEqual(desktop.main(), 0)
            self.dialog.assert_not_called()
            held, unheld = copied
            self.assertEqual(held.read_bytes(), b"1,2")
            self.assertFalse(held.stat().st_mode & stat.S_IWRITE)
            self.assertFalse(unheld.exists())
            self.assertFalse((data_dir / SESSION_FILE).exists())
        desktop.cleanup_attachment_folder(held.parent.parent)
        self.assertFalse(held.parent.parent.exists())

    def test_close_window_bypasses_confirmation_for_the_current_catalog(self):
        with make_server(self.root / "catalog", 0) as service:
            api = desktop.DesktopAPI(service, self.state, self.root, self.webview)
            window = api._window = self.show_catalog_page(api)
            closing = window.events.closing
            window.events.loaded.is_set.return_value = True
            desktop.guard_close(window, api)
            on_closing, = closing.__iadd__.call_args.args

            def destroy():
                self.assertTrue(on_closing())

            window.destroy.side_effect = destroy
            api.close_window()
            window.destroy.assert_called_once_with()
            window.run_js.assert_not_called()

    def test_close_guard_retries_after_cancellation_and_allows_a_broken_renderer_to_close(self):
        api, window = Mock(_bypass_close=False), MagicMock()
        window.events.loaded.is_set.return_value = True
        closing = window.events.closing
        desktop.guard_close(window, api)
        on_closing, = closing.__iadd__.call_args.args
        window.destroy.side_effect = lambda: self.assertTrue(on_closing())

        def inline_thread(*, target, daemon):
            return Mock(start=Mock(side_effect=target))

        with patch.object(desktop.threading, "Thread", side_effect=inline_thread):
            window.run_js.return_value = False
            self.assertFalse(on_closing())
            window.destroy.assert_not_called()
            window.run_js.side_effect = RuntimeError("Renderer disconnected")
            with self.assertLogs(level="ERROR") as logs:
                self.assertFalse(on_closing())
            window.destroy.assert_called_once_with()
            self.assertTrue(on_closing())
        self.assertIn("Renderer disconnected", "\n".join(logs.output))

    def test_desktop_bridge_requires_the_current_catalog_page(self):
        with make_server(self.root / "catalog", 0) as service:
            api = desktop.DesktopAPI(service, self.state, self.root, self.webview)
            api._window = self.show_catalog_page(api)
            for url in (None, "https://example.org", f"http://127.0.0.1:{service.server_port}/s/other/"):
                api._window.get_current_url.return_value = url
                for call, args in ((api.get_desktop_info, ()), (api.pick_folder, ()),
                                   (api.switch_data_dir, (str(self.root / "unexpected"),)),
                                   (api.open_attachment_external, ("missing",)), (api.close_window, ())):
                    with self.subTest(url=url, method=call.__name__), \
                            self.assertRaisesRegex(PermissionError, "请在本地实验目录页面中使用桌面控件。"):
                        call(*args)
        self.assertFalse((self.root / "unexpected").exists())

    def test_finds_sibling_toolbox_executable_or_source(self):
        code = self.root / "experiment-data-catalog" / "desktop.py"
        sibling = self.root / "LabPlotToolbox" / "LabPlotToolbox.exe"
        source = self.root / "lab-plot-toolbox" / "main.py"
        for path in (sibling, source):
            path.parent.mkdir()
            path.touch()
        with patch.object(desktop, "__file__", str(code)):
            self.assertEqual(desktop.find_lab_plot_toolbox(), sibling)
            sibling.unlink()
            self.assertEqual(desktop.find_lab_plot_toolbox(), source)
        with patch.object(Path, "is_file", return_value=False):
            self.assertIsNone(desktop.find_lab_plot_toolbox())

    def test_toolbox_lookup_prefers_environment_then_saved_path(self):
        code = self.root / "desktop" / "desktop.py"
        code.parent.mkdir()
        sibling = code.parent / "LabPlotToolbox.exe"
        saved, environment = self.root / "Configured Toolbox.exe", self.root / "Environment Toolbox.exe"
        for path in (sibling, saved, environment):
            path.touch()
        self.state.mkdir(parents=True)
        settings = self.state / desktop.DESKTOP_SETTINGS
        settings.write_text(json.dumps({"lab_plot_toolbox_path": str(saved)}), encoding="utf-8")
        with patch.object(desktop, "__file__", str(code)), patch.dict(os.environ, LAB_PLOT_TOOLBOX_PATH=f" {environment} "):
            self.assertEqual(desktop.find_lab_plot_toolbox(), environment)
            environment.unlink()
            self.assertEqual(desktop.find_lab_plot_toolbox(), saved)
            saved.unlink()
            self.assertEqual(desktop.find_lab_plot_toolbox(), sibling)
            for content in ("{invalid", "[]", '{"lab_plot_toolbox_path":5}'):
                settings.write_text(content, encoding="utf-8")
                self.assertEqual(desktop.find_lab_plot_toolbox(), sibling)
            sibling.unlink()
            self.assertIsNone(desktop.find_lab_plot_toolbox())

    def test_log_rotation_replaces_old_generation_at_limit(self):
        self.state.mkdir(parents=True)
        log = self.state / "desktop.log"
        rotated = self.state / "desktop.log.1"
        rotated.write_bytes(b"older")
        content = b"a" * desktop.MAX_LOG_SIZE
        log.write_bytes(content)
        with patch.object(sys, "argv", ["desktop.py"]), \
                patch.object(desktop, "run_desktop", side_effect=lambda *args, **kwargs: print("launched")):
            self.assertEqual(desktop.main(), 0)
            self.assertEqual(rotated.read_bytes(), content)
            self.assertEqual(log.read_text(encoding="utf-8"), "launched\n")
            self.assertEqual(desktop.main(), 0)
        self.assertEqual(rotated.read_bytes(), content)
        self.assertEqual(log.read_text(encoding="utf-8"), "launched\nlaunched\n")


class LauncherDocumentationTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "win32", "stop.ps1 uses Windows PowerShell")
    def test_windows_stop_forwarder_propagates_the_start_scripts_exit_code(self):
        with tempfile.TemporaryDirectory() as folder:
            app = Path(folder)
            stop = app / "stop.ps1"
            stop.write_bytes((ROOT / stop.name).read_bytes())
            for code in (0, 17):
                with self.subTest(code=code):
                    (app / "start.ps1").write_text(f"param([switch]$Stop)\nif (-not $Stop) {{ exit 43 }}\nexit {code}\n",
                                                 encoding="ascii")
                    result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy",
                                             "Bypass", "-File", str(stop)], cwd=app, capture_output=True, timeout=10)
                    self.assertEqual(result.returncode, code, result.stderr)

    def test_windows_launcher_lists_current_python_install_locations_first(self):
        script = (ROOT / "start.ps1").read_text(encoding="utf-8")
        candidates = [script.index(f"'Python{version}/python.exe'") for version in (313, 312, 311, 310, 39)]
        self.assertEqual(candidates, sorted(candidates))

    @unittest.skipUnless(sys.platform == "win32", "start.ps1 uses Windows PowerShell")
    def test_windows_launcher_reopens_an_authenticated_session_without_truncating_logs(self):
        with tempfile.TemporaryDirectory(prefix="catalog startup ") as folder:
            app = Path(folder).resolve()
            for name in ("start.ps1", "server.py"):
                (app / name).write_bytes((ROOT / name).read_bytes())
            logs = [app / "server.log", app / "server-error.log"]
            for log in logs:
                log.write_bytes(b"Existing log")
            driver = app / "exercise.ps1"
            driver.write_text(r"""
param([string]$Launcher)
$ErrorActionPreference = 'Stop'
function Get-Command {
    param([string]$Name, [string]$ErrorAction)
    if ($Name -eq 'python') { [pscustomobject]@{Source = $env:CATALOG_TEST_PYTHON} }
}
function Start-Process {
    param([string]$FilePath, [string[]]$ArgumentList, [string]$WorkingDirectory, [string]$WindowStyle,
          [string]$RedirectStandardOutput, [string]$RedirectStandardError, [switch]$PassThru)
    if ($PassThru) {
        if (-not $RedirectStandardOutput -or -not $RedirectStandardError -or '--open' -notin $ArgumentList) {
            throw 'Missing the normal background launcher arguments'
        }
        Write-Host 'SPAWN'
        return [pscustomobject]@{HasExited = $false}
    }
    $session = Get-Content -Raw (Join-Path $PSScriptRoot 'data/.catalog-session.json') | ConvertFrom-Json
    $expected = "http://127.0.0.1:$($session.port)/?token=$([uri]::EscapeDataString($session.token))"
    if ($FilePath -cne $expected) { throw 'Unexpected session URL' }
    Write-Host 'REOPEN'
}
function Start-Sleep { param([int]$Seconds) }
& $Launcher
exit $LASTEXITCODE
""", encoding="ascii")
            env = {**os.environ, "CATALOG_TEST_PYTHON": sys.executable, "ProgramFiles": str(app / "program-files")}
            command = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                       "-File", str(driver), str(app / "start.ps1")]
            with make_server(app / "data", 0) as service, serving(service), patch.object(Handler, "log_message"):
                active = subprocess.run(command, env=env, cwd=app, capture_output=True, timeout=15)
                self.assertEqual(active.returncode, 0, active.stderr)
                self.assertIn(b"REOPEN", active.stdout)
                self.assertNotIn(b"SPAWN", active.stdout)
                self.assertEqual([log.read_bytes() for log in logs], [b"Existing log", b"Existing log"])

                metadata = app / "data" / SESSION_FILE
                session = json.loads(metadata.read_text(encoding="utf-8"))
                session["token"] = ("A" if session["token"][0] != "A" else "B") + session["token"][1:]
                metadata.write_text(json.dumps(session), encoding="utf-8")
                stale = subprocess.run(command, env=env, cwd=app, capture_output=True, timeout=15)
                self.assertEqual(stale.returncode, 0, stale.stderr)
                self.assertIn(b"SPAWN", stale.stdout)
                self.assertNotIn(b"REOPEN", stale.stdout)

    def test_readme_covers_current_desktop_and_catalog_workflows(self):
        docs = (ROOT / "README.md").read_text(encoding="utf-8")
        for feature in ("--port 0", "至少保留一个非示例项目", "PNG/JPEG/GIF/WebP", ".tif/.tiff", ".pdf",
                        ".csv/.tsv/.txt/.xy/.asc", "GB18030", "X/Y 列", "管理常用", "Manage presets"):
            self.assertIn(feature, docs)
        self.assertNotIn("18766", docs)
        self.assertNotIn("项目暂不支持删除", docs)


class ReleaseZipTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "win32", "the build launcher targets Windows")
    def test_build_relaunches_with_clean_python_environment(self):
        environment = {"PATH": str(ROOT), "PYTHONPATH": "shadow", "PYTHONHOME": "other-python",
                       "PYTHONSTARTUP": "startup.py", "PYTHONUSERBASE": "user",
                       "PYTHONOPTIMIZE": "2", "PYTHONNOUSERSITE": "0"}
        with patch.dict(os.environ, environment, clear=True), \
                patch.object(subprocess, "run", return_value=Mock(returncode=0)) as launch:
            self.assertTrue(package_desktop.build_in_isolated_process())
        self.assertIn("-I", launch.call_args.args[0])
        self.assertEqual(launch.call_args.kwargs["env"], {"PATH": str(ROOT), "PYTHONNOUSERSITE": "1"})

    def test_origin_check_rejects_foreign_modules_and_binaries(self):
        with tempfile.TemporaryDirectory(prefix="catalog-origin-") as folder:
            checkout = Path(folder) / "checkout"
            outside = checkout.with_name("checkout-shadow")
            with patch.object(package_desktop, "ROOT", checkout):
                package_desktop.validate_origins([
                    ("desktop", checkout / "desktop.py", "PYSOURCE"),
                    ("csv", Path(sys.base_prefix) / "Lib" / "csv.py", "PYMODULE"),
                    ("webview", Path(sys.prefix) / "Lib" / "site-packages" / "webview" / "__init__.py", "PYMODULE"),
                    ("namespace", None, "PYMODULE"),
                ])
                with self.assertRaises(SystemExit) as error:
                    package_desktop.validate_origins([
                        ("csv", outside / "csv.py", "PYMODULE"),
                        ("sqlite3.dll", outside / "sqlite3.dll", "BINARY"),
                    ])
        self.assertIn(f"csv: {(outside / 'csv.py').resolve()}", str(error.exception))
        self.assertIn(f"sqlite3.dll: {(outside / 'sqlite3.dll').resolve()}", str(error.exception))

    def test_missing_notices_are_reported_together(self):
        missing = {
            "licenses/Python.txt": Path("missing-python-license.txt"),
            "licenses/OpenSSL-3.0.16.txt": Path("missing-openssl-license.txt"),
        }
        with patch.object(package_desktop, "LOCAL_NOTICES", missing), \
                patch.object(package_desktop, "WHEEL_NOTICES", {}), self.assertRaises(SystemExit) as error:
            package_desktop.collect_notices()
        self.assertIn("Missing required desktop redistribution notices", str(error.exception))
        for name in missing:
            self.assertIn(name, str(error.exception))

    def test_release_zip_has_all_required_notices(self):
        if not RELEASE_ZIP.is_file():
            self.skipTest(f"build {RELEASE_ZIP.name} with package_desktop.py to run this test")
        release = PurePosixPath(RELEASE_NAME)
        with zipfile.ZipFile(RELEASE_ZIP) as archive:
            entries = {PurePosixPath(name) for name in archive.namelist()}
            self.assertEqual({release / "_internal" / name for name in FILES} - entries, set())
            self.assertIn(release / f"{APP_NAME}.exe", entries)
            notices = {entry.relative_to(release).as_posix() for entry in entries
                       if entry.parts[:2] == (RELEASE_NAME, "licenses")}
            self.assertEqual(notices, NOTICE_ENTRIES)
            self.assertTrue({"licenses/OpenSSL-3.0.16.txt", "licenses/Python.txt", "licenses/pywebview/LICENSE",
                             "licenses/pythonnet/LICENSE", "licenses/proxy_tools/LICENSE-upstream.txt"} <= notices)
            for filename in ("LICENSE", "THIRD_PARTY_NOTICES.txt"):
                self.assertEqual(archive.read(f"{RELEASE_NAME}/licenses/experiment-data-catalog/{filename}"),
                                 (ROOT / filename).read_bytes())
            for name in sorted(notices):
                with self.subTest(notice=name):
                    content = archive.read(f"{RELEASE_NAME}/{name}")
                    self.assertTrue(content.strip())
                    if name in FILES:
                        self.assertEqual(content, (ROOT / name).read_bytes())
            internal = {entry.relative_to(release / "_internal").as_posix() for entry in entries
                        if entry.parts[:2] == (RELEASE_NAME, "_internal")}
            self.assertTrue(internal.isdisjoint(EXCLUDED_FILES))
            for entry in entries:
                self.assertTrue({"data", "research"}.isdisjoint(part.lower() for part in entry.parts), str(entry))
                self.assertNotIn(entry.suffix.lower(), {".sqlite3", ".log", ".db"}, str(entry))
            if find_spec("PyInstaller") is not None:
                with tempfile.TemporaryDirectory(prefix="catalog-zip-audit-") as folder:
                    exe = archive.extract((release / f"{APP_NAME}.exe").as_posix(), folder)
                    package_desktop.validate_bundle(exe, internal)


@unittest.skipUnless(sys.platform == "win32" and platform.machine().upper() == "AMD64", "the ZIP targets Windows x64")
class PackagedDesktopTests(unittest.TestCase):
    def setUp(self):
        if not RELEASE_ZIP.is_file():
            self.skipTest(f"build {RELEASE_ZIP.name} with package_desktop.py to run this test")
        folder = tempfile.TemporaryDirectory(prefix="catalog-packaged-")
        self.addCleanup(self.clean_folder, folder)
        root = Path(folder.name).resolve()
        with zipfile.ZipFile(RELEASE_ZIP) as archive:
            archive.extractall(root)
        self.exe = root / RELEASE_NAME / f"{APP_NAME}.exe"
        self.data_dir = root / "catalog"
        local = root / "local"
        self.log = local / "ExperimentDataCatalog" / "desktop.log"
        self.env = dict(os.environ, LOCALAPPDATA=str(local), APPDATA=str(root / "roaming"),
                        TEMP=str(root), TMP=str(root))

    @staticmethod
    def clean_folder(folder):
        # Windows may retain image or WebView2 profile handles briefly after process exit.
        deadline = time.monotonic() + 15
        while True:
            try:
                folder.cleanup()
                return
            except PermissionError:
                if time.monotonic() >= deadline:
                    raise
            time.sleep(0.1)

    @contextmanager
    def launched(self):
        import _winapi

        class JobAccounting(ctypes.Structure):
            _fields_ = [
                ("total_user", ctypes.c_int64), ("total_kernel", ctypes.c_int64),
                ("period_user", ctypes.c_int64), ("period_kernel", ctypes.c_int64),
                ("page_faults", wintypes.DWORD), ("total_processes", wintypes.DWORD),
                ("active_processes", wintypes.DWORD), ("terminated_processes", wintypes.DWORD),
            ]

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        handle, dword = wintypes.HANDLE, wintypes.DWORD
        for function, args, result in (
            (kernel.CreateJobObjectW, [ctypes.c_void_p, wintypes.LPCWSTR], handle),
            (kernel.AssignProcessToJobObject, [handle, handle], wintypes.BOOL),
            (kernel.TerminateJobObject, [handle, wintypes.UINT], wintypes.BOOL),
            (kernel.QueryInformationJobObject, [handle, ctypes.c_int, ctypes.c_void_p, dword, ctypes.c_void_p],
             wintypes.BOOL),
            (kernel.ResumeThread, [handle], dword),
        ):
            function.argtypes, function.restype = args, result

        command = subprocess.list2cmdline([str(self.exe), "--data-dir", str(self.data_dir), "--port", "0"])
        with ExitStack() as scope:
            job = kernel.CreateJobObjectW(None, None)
            if not job:
                raise ctypes.WinError(ctypes.get_last_error())
            scope.callback(_winapi.CloseHandle, job)
            # Attach while suspended so any WebView2 child starts inside the same job.
            process, thread, pid, _ = _winapi.CreateProcess(
                str(self.exe), command, None, None, False, 0x00000004, self.env,  # CREATE_SUSPENDED
                str(self.exe.parent), subprocess.STARTUPINFO())
            scope.callback(_winapi.CloseHandle, process)
            scope.callback(_winapi.CloseHandle, thread)
            if not kernel.AssignProcessToJobObject(job, process):
                error = ctypes.WinError(ctypes.get_last_error())
                _winapi.TerminateProcess(process, 1)
                _winapi.WaitForSingleObject(process, 10000)
                raise error
            try:
                if kernel.ResumeThread(thread) == 0xFFFFFFFF:
                    raise ctypes.WinError(ctypes.get_last_error())
                yield process, pid
            finally:
                if not kernel.TerminateJobObject(job, 1):
                    raise ctypes.WinError(ctypes.get_last_error())
                self.assertEqual(_winapi.WaitForSingleObject(process, 15000), _winapi.WAIT_OBJECT_0,
                                 "packaged exe did not terminate during cleanup")
                info = JobAccounting()
                deadline = time.monotonic() + 15
                while True:
                    # JobObjectBasicAccountingInformation includes descendants after the launcher exits.
                    if not kernel.QueryInformationJobObject(job, 1, ctypes.byref(info), ctypes.sizeof(info), None):
                        raise ctypes.WinError(ctypes.get_last_error())
                    if not info.active_processes:
                        break
                    if time.monotonic() >= deadline:
                        self.fail(f"{info.active_processes} processes remain in the packaged app's Windows job")
                    time.sleep(0.1)

    def wait_for_session(self, process, pid):
        import _winapi

        session_path = self.data_dir / SESSION_FILE
        deadline = time.monotonic() + 60
        while _winapi.WaitForSingleObject(process, 0) == _winapi.WAIT_TIMEOUT and time.monotonic() < deadline:
            if session_path.is_file():
                session = json.loads(session_path.read_text(encoding="utf-8"))
                # After a forced exit, the old session file can outlive its process.
                if session["pid"] == pid:
                    port = session["port"]
                    self.assertTrue(0 < port <= 65535)
                    try:
                        status, body, _ = get(port, "/api/health")
                    except (OSError, HTTPException):
                        pass
                    else:
                        if status == 200:
                            self.assertEqual(json.loads(body)["app"], APP_ID)
                            return session
            time.sleep(0.1)
        details = self.log.read_text(encoding="utf-8") if self.log.is_file() else "no desktop log"
        self.fail(f"Packaged app did not open an ephemeral port: {details}")

    @staticmethod
    def probe_port(port):
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            probe.bind(("127.0.0.1", port))

    def assert_port_released(self, port):
        deadline = time.monotonic() + 10
        while True:
            try:
                self.probe_port(port)
                return
            except OSError as error:
                if error.winerror not in (errno.WSAEADDRINUSE, errno.WSAEACCES):
                    raise
                if time.monotonic() >= deadline:
                    self.fail(f"Packaged app left port {port} unavailable: {error}")
            time.sleep(0.1)

    def close_window(self, pid):
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.FindWindowExW.argtypes = (wintypes.HWND, wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR)
        user32.FindWindowExW.restype = wintypes.HWND
        user32.GetWindowThreadProcessId.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        user32.IsWindowVisible.argtypes = (wintypes.HWND,)
        user32.IsWindowVisible.restype = wintypes.BOOL
        user32.PostMessageW.argtypes = (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
        user32.PostMessageW.restype = wintypes.BOOL
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            window = user32.FindWindowExW(None, None, None, desktop.TITLE)
            while window:
                owner = wintypes.DWORD()
                user32.GetWindowThreadProcessId(window, ctypes.byref(owner))
                if owner.value == pid and user32.IsWindowVisible(window):
                    if not user32.PostMessageW(window, 0x0010, 0, 0):  # WM_CLOSE
                        raise ctypes.WinError(ctypes.get_last_error())
                    return
                window = user32.FindWindowExW(None, window, None, desktop.TITLE)
            time.sleep(0.1)
        self.fail(f"No visible catalog window for PID {pid}")

    def open_catalog(self, session):
        port = session["port"]
        query = urlencode({"token": session["token"], "desktop": 1})
        status, _, response = get(port, f"/?{query}")
        prefix = f"/s/{session['instance']}/"
        self.assertEqual((status, response["Location"]), (303, prefix + "?desktop=1"))
        headers = {"Cookie": response["Set-Cookie"].split(";", 1)[0], "X-Catalog-Local": "1",
                   "Origin": f"http://127.0.0.1:{port}"}
        self.assertEqual(get(port, response["Location"], headers)[0], 200)
        status, body, _ = get(port, prefix + "api/experiments", headers)
        self.assertEqual(status, 200)
        return json.loads(body)["experiments"], prefix, headers

    def test_migrates_legacy_catalog_and_releases_session_on_window_close(self):
        import _winapi

        file_id = "b" * 32
        create_schema_zero_catalog(self.data_dir, file_id=file_id)
        with self.launched() as (process, pid):
            session = self.wait_for_session(process, pid)
            records, prefix, headers = self.open_catalog(session)
            record, = records
            self.assertEqual((record["id"], record["sample_id"], record["notes"], record["revision"]),
                             ("old", "XY-III-352-01", "Original", 4))
            attachment, = record["files"]
            self.assertEqual((attachment["id"], attachment["name"]), (file_id, "raw.txt"))
            self.assertEqual(get(session["port"], f"{prefix}api/files/{file_id}", headers)[:2], (200, b"raw"))
            snapshot, = (self.data_dir / "migration-backups").glob("experiments-schema0-*.sqlite3")
            with closing(sqlite3.connect(snapshot)) as db:
                self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (0,))
                self.assertEqual(db.execute("SELECT id, sample_id, notes FROM experiments").fetchall(),
                                 [("old", "XY-III-352-01", "Original")])
                self.assertEqual(db.execute("SELECT id, experiment_id, name FROM files").fetchall(),
                                 [(file_id, "old", "raw.txt")])
                self.assertNotIn("project_id", {column[1] for column in db.execute("PRAGMA table_info(experiments)")})
            with closing(sqlite3.connect(self.data_dir / "experiments.sqlite3")) as db:
                self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (SCHEMA_VERSION,))
            self.close_window(pid)
            self.assertEqual(_winapi.WaitForSingleObject(process, 15000), _winapi.WAIT_OBJECT_0,
                             "packaged exe did not exit after WM_CLOSE")
            self.assertEqual(_winapi.GetExitCodeProcess(process), 0)
            self.assertFalse((self.data_dir / SESSION_FILE).exists())
            self.assert_port_released(session["port"])

    def test_recovers_stale_session_after_forced_exit(self):
        with self.launched() as (process, pid):
            original = self.wait_for_session(process, pid)
            self.assertEqual(self.open_catalog(original)[0], [])
            with self.assertRaises(DataDirInUse):
                DataDirLock(self.data_dir).release()
        stale_path = self.data_dir / SESSION_FILE
        self.assertEqual(json.loads(stale_path.read_text(encoding="utf-8")), original)
        self.assert_port_released(original["port"])
        with self.launched() as (process, pid):
            restarted = self.wait_for_session(process, pid)
            self.assertNotEqual(restarted["instance"], original["instance"])
            self.assertNotEqual(restarted["token"], original["token"])
            self.assertEqual(self.open_catalog(restarted)[0], [])
        self.assert_port_released(restarted["port"])


if __name__ == "__main__":
    unittest.main()
