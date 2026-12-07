"use strict";

const I18n = typeof module !== "undefined" ? require("./i18n.js") : CatalogI18n;

// Lab-specific conventions come from the catalog's data/local-catalog.json (see README), never from source:
// precursor display names with aliases (display-level only; stored values stay exactly as recorded),
// suggested phase tags per project, and sample-ID prefixes whose notebook "1" is the same book as "I".
const precursorKey = value => String(value ?? "").toLowerCase().replace(/\s+/g, "");
const PRECURSOR_ALIASES = new Map(), PRECURSOR_ORDER = new Map(), SOLVENT_ALIASES = new Map(), SOLVENT_ORDER = new Map(), SOLVENT_ALIAS_TERMS = new Map(), PHASE_PRESETS = new Map(), notebookPrefixes = new Set();
const SEARCH_TEXT_CACHE = new WeakMap();
let searchConfigEpoch = 0;
const invalidateSearchCache = () => { searchConfigEpoch++; };
const textList = value => Array.isArray(value) ? value.filter(item => typeof item === "string" && item.trim()).map(item => item.trim()) : [];

function configureCatalog(conventions = {}) {
  invalidateSearchCache();
  for (const table of [PRECURSOR_ALIASES, PRECURSOR_ORDER, SOLVENT_ALIASES, SOLVENT_ORDER, SOLVENT_ALIAS_TERMS, PHASE_PRESETS]) table.clear();
  notebookPrefixes.clear();
  const settings = conventions && typeof conventions === "object" ? conventions : {};
  for (const entry of Array.isArray(settings.precursor_aliases) ? settings.precursor_aliases : []) {
    const label = typeof entry?.label === "string" ? entry.label.trim() : "";
    if (!label || PRECURSOR_ORDER.has(label)) continue;
    PRECURSOR_ORDER.set(label, PRECURSOR_ORDER.size);
    for (const alias of [label, ...textList(entry.aliases)]) PRECURSOR_ALIASES.set(precursorKey(alias), label);
  }
  for (const entry of Array.isArray(settings.solvent_aliases) ? settings.solvent_aliases : []) {
    const label = typeof entry?.label === "string" ? entry.label.trim() : "";
    if (!label || SOLVENT_ORDER.has(label)) continue;
    SOLVENT_ORDER.set(label, SOLVENT_ORDER.size);
    const terms = [...new Set([label, ...textList(entry.aliases)])];
    SOLVENT_ALIAS_TERMS.set(label, terms);
    for (const alias of terms) SOLVENT_ALIASES.set(precursorKey(alias), label);
  }
  const phases = settings.phase_presets && typeof settings.phase_presets === "object" ? settings.phase_presets : {};
  for (const [project, list] of Object.entries(phases)) PHASE_PRESETS.set(project, textList(list).slice(0, 20));
  for (const prefix of textList(settings.notebook_prefixes)) if (/^[A-Za-z]{1,20}$/.test(prefix)) notebookPrefixes.add(prefix.toUpperCase());
}
const CORE_CONDITIONS = ["precursor", "temperature", "duration", "solvent"];

// Per-project field settings from the server (GET /api/experiments → project_settings). Built-in condition fields can be
// switched off or renamed per project; template fields can be promoted to key fields that behave like conditions.
const PROJECT_SETTINGS = new Map();
const BUILTIN_OF = {precursor: "precursor", precursors: "precursor", temperature: "temperature", duration: "duration",
  solvent: "materials", solvents: "materials", ligand: "materials", materials: "materials"};
const BUILTIN_DEFAULT_LABELS = {precursor: "前驱体", temperature: "温度", duration: "反应 / 取样时间", materials: "溶剂 / 配体"};
function configureProjects(map = {}) {
  invalidateSearchCache();
  PROJECT_SETTINGS.clear();
  for (const [id, entry] of Object.entries(map && typeof map === "object" ? map : {})) {
    if (entry && typeof entry === "object" && entry.settings && typeof entry.settings === "object") PROJECT_SETTINGS.set(id, entry);
  }
}
const projectEntry = projectId => PROJECT_SETTINGS.get(projectId || "default");
// With no project selected a built-in stays visible while any project uses it.
function builtinEnabled(projectId, field) {
  const key = BUILTIN_OF[field] || field;
  if (!projectId) return !PROJECT_SETTINGS.size || [...PROJECT_SETTINGS.values()].some(entry => entry.settings.builtin?.[key]?.enabled !== false);
  return projectEntry(projectId)?.settings?.builtin?.[key]?.enabled !== false;
}
// The custom label for the current language, falling back to the other language; "" means the default label.
function builtinCustomLabel(projectId, field, language = "zh") {
  if (!projectId) return "";
  const label = projectEntry(projectId)?.settings?.builtin?.[BUILTIN_OF[field] || field]?.label || {};
  const pick = value => typeof value === "string" ? value.trim() : "";
  return pick(language === "en" ? label.en : label.zh);
}
function builtinLabel(projectId, field, language = "zh") {
  const key = BUILTIN_OF[field] || field;
  return builtinCustomLabel(projectId, key, language) || I18n.translate(BUILTIN_DEFAULT_LABELS[key] || key, language);
}
// Caption with unit, e.g. "温度 / °C"; the default wording is kept exactly when no custom label is set.
const BUILTIN_CAPTIONS = {precursor: "前驱体", temperature: "温度 / °C", duration: "反应 / 取样时间 · min", materials: "溶剂 / 配体"};
function builtinCaption(projectId, field, language = "zh") {
  const key = BUILTIN_OF[field] || field, custom = builtinCustomLabel(projectId, key, language);
  if (!custom) return I18n.translate(BUILTIN_CAPTIONS[key] || key, language);
  return key === "temperature" ? `${custom} / °C` : key === "duration" ? `${custom} · min` : custom;
}
const keyFieldId = info => typeof info.id === "string" && info.id ? info.id : `key:${info.section}:${String(info.label).toLowerCase()}`;
function keyFieldsOf(projectId) {
  const fields = projectEntry(projectId)?.fields;
  return Array.isArray(fields) ? fields.filter(field => field && field.available !== false && typeof field.label === "string") : [];
}
function findKeyField(projectId, id) {
  return keyFieldsOf(projectId).find(info => keyFieldId(info) === id) || null;
}
// A key field resolves in the record's own template version: same section, same label (case-insensitive), same type.
function keyFieldValue(record, info) {
  const label = String(info.label).toLowerCase();
  const field = record.template?.fields?.find(item => item.section === info.section && item.type === info.type && String(item.label).toLowerCase() === label);
  const values = record.lab_data?.values || {};
  if (!field || !Object.hasOwn(values, field.key)) return {present: false, field: field || null};
  const unit = field.unit || "";
  return {present: true, field, value: values[field.key], unit, unitDiffers: info.type === "number" && unit !== (info.unit || "")};
}
function keyFieldText(result) {
  if (!result.present) return "";
  const value = Array.isArray(result.value) ? result.value.join(" / ") : String(result.value);
  return result.unit ? `${value} ${result.unit}` : value;
}
function keyFieldMembers(record, id) {
  const info = findKeyField(record.project_id, id);
  if (!info) return [];
  const result = keyFieldValue(record, info);
  if (!result.present) return [];
  if (Array.isArray(result.value)) return result.value.map(String);
  if (info.type === "number" && result.unitDiffers) return [result.unit ? `${result.value} ${result.unit}` : `${result.value} (—)`];
  return [String(result.value)];
}
const ROMAN = {I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10};

function canonicalPrecursor(value) {
  const raw = String(value ?? "").trim();
  return PRECURSOR_ALIASES.get(precursorKey(raw)) || raw;
}

function canonicalSolvent(value) {
  const raw = String(value ?? "").trim();
  return SOLVENT_ALIASES.get(precursorKey(raw)) || raw;
}

function solventSearchTerms(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return [];
  const canon = canonicalSolvent(raw);
  const mapped = [...SOLVENT_ALIASES.entries()].filter(([, target]) => target === canon).map(([key]) => key);
  return [...new Set([raw, canon, ...(SOLVENT_ALIAS_TERMS.get(canon) || []), ...mapped])];
}

function conditionValue(record, field) {
  return field === "precursor" ? recordPrecursors(record).map(canonicalPrecursor).join(" + ") : field === "solvent" ? conditionMembers(record, "solvent").join(" + ") : record[field] ?? "";
}

function recordPrecursors(record) {
  return record.precursors ?? (record.precursor ? [record.precursor] : []);
}

function conditionMembers(record, field) {
  if (String(field).startsWith("key:")) return keyFieldMembers(record, field);
  if (field === "precursor") return recordPrecursors(record).map(canonicalPrecursor);
  if (field === "solvent") return [...new Set(recordSolvents(record).map(canonicalSolvent).filter(Boolean))];
  return [String(conditionValue(record, field))];
}

function recordSolvents(record) {
  const values = Array.isArray(record.solvents) ? record.solvents : record.solvent ? [record.solvent] : [];
  return [...new Set([...values, ...(record.ligand ? [record.ligand] : [])])];
}

function materialSummary(record) {
  const amountList = Array.isArray(record.material_amounts) ? record.material_amounts : [];
  const amounts = new Map(amountList.map(item => [item.name, item]));
  const merged = new Map();
  for (const rawName of recordSolvents(record)) {
    const canon = canonicalSolvent(rawName) || rawName;
    const matched = amounts.get(rawName)
      ?? amounts.get(canon)
      ?? amountList.find(item => (canonicalSolvent(item.name) || item.name) === canon);
    const current = merged.get(canon);
    if (!merged.has(canon)) {
      merged.set(canon, matched ? {amount: matched.amount, unit: matched.unit} : null);
    } else if (!current && matched) {
      merged.set(canon, {amount: matched.amount, unit: matched.unit});
    }
  }
  return [...merged.entries()].map(([name, item]) => name + (item ? ` (${item.amount} ${item.unit})` : "")).join(" + ");
}

function resultSummary(record) {
  return {phases: [], morphologies: [], confirmation: "", conclusion: "", evidence_ids: [], ...record.result_summary};
}

function resultConfirmation(record, language = "zh") {
  return I18n.translate(({pending: "待确认", confirmed: "已确认"})[resultSummary(record).confirmation] || "尚未记录结果", language);
}

function recordMatchesPayload(record, payload) {
  const expected = Object.fromEntries(Object.entries(payload).filter(([key]) => !["revision", "copy_from", "shared_token"].includes(key)).map(([key, value]) => [key, typeof value === "string" ? value.trim() : value]));
  expected.experiment_no ||= inferredExperimentNo(expected.sample_id);
  if (expected.solvents) {
    expected.solvents = [...new Set(expected.solvents.map(value => value.trim()))];
    expected.solvent = expected.solvents.join(" + ");
  }
  if (expected.precursors) {
    expected.precursors = [...new Set(expected.precursors.map(value => value.trim()))];
    expected.precursor = expected.precursors.join(" + ");
  }
  if (expected.result_summary) {
    const result = resultSummary({result_summary: expected.result_summary});
    for (const field of ["phases", "morphologies", "evidence_ids"]) result[field] = [...new Set(result[field].map(value => value.trim()))];
    result.conclusion = result.conclusion.trim();
    result.confirmation ||= result.phases.length || result.morphologies.length || result.conclusion || result.evidence_ids.length ? "pending" : "";
    expected.result_summary = result;
  }
  if (expected.lab_data) expected.lab_data = compactLabData(expected.lab_data);
  return Object.keys(expected).every(key => {
    const actual = key === "lab_data" ? compactLabData(record[key] || {}) : key === "precursors" ? recordPrecursors(record) : record[key];
    return JSON.stringify(actual) === JSON.stringify(expected[key]);
  });
}

function compareConditionValues(a, b, locale = "zh-CN", field = "precursor") {
  // Configured names keep their configured order; everything else follows in natural order.
  const orderMap = field === "solvent" ? SOLVENT_ORDER : PRECURSOR_ORDER;
  const rank = value => orderMap.get(value) ?? Infinity;
  const left = rank(a), right = rank(b);
  if (left !== right) return left < right ? -1 : 1;
  return String(a).localeCompare(String(b), locale, {numeric: true});
}

function canonicalExperimentNo(value) {
  // With a configured prefix, notebook "1" and "I" are the same book: XY-1-279 is shown as XY-I-279.
  const label = String(value ?? "");
  const match = label.match(/^([A-Za-z]+)-1-(?=[0-9])/);
  return match && notebookPrefixes.has(match[1].toUpperCase()) ? match[1] + "-I-" + label.slice(match[0].length) : label;
}

function inferredExperimentNo(sampleId) {
  return /^([A-Za-z]+-(?:[IVX]+|\d+)-\d+)(?=$|[-_\s(])/i.exec(sampleId)?.[1].toUpperCase() || sampleId;
}

function compareExperimentNo(a, b) {
  const key = value => {
    const match = /^([A-Za-z]+)-([IVX]+)-(\d+)(.*)$/i.exec(value);
    return match ? [0, match[1].toUpperCase(), ROMAN[match[2].toUpperCase()] ?? 99, Number(match[3]), match[4]] : [1, "", 0, 0, value];
  };
  const left = key(a), right = key(b);
  for (let index = 0; index < left.length; index++) {
    const x = left[index], y = right[index];
    if (x === y) continue;
    return typeof x === "number" ? x - y : x.localeCompare(y, "en", {numeric: true});
  }
  return 0;
}

function missingConditions(records) {
  return [...new Set(records.flatMap(record => {
    const waived = ["not_measured", "measurement_failed", "no_target"].includes(record.lab_data?.outcome);
    const keys = keyFieldsOf(record.project_id).filter(info => info.check_missing && !(info.section === "result" && waived)
      && !keyFieldValue(record, info).present).map(info => info.label);
    if (record.template) return [...record.template.fields.filter(field => field.section === "condition" && field.required &&
      !Object.hasOwn(record.lab_data?.values || {}, field.key)).map(field => field.label), ...keys];
    return [...CORE_CONDITIONS.filter(field => builtinEnabled(record.project_id, field)).filter(field => {
      const value = conditionValue(record, field);
      return value === null || value === undefined || String(value).trim() === "";
    }), ...keys];
  }))];
}

const OUTCOME_LABELS = {not_measured: "未测量", measurement_failed: "测量失败", no_target: "未获得目标结果", measured: "已测量"};
const fieldCaption = field => field.label + (field.unit ? " (" + field.unit + ")" : "");
const fieldIdentity = (record, field) => JSON.stringify([record.project_id, record.template.revision, field.key]);
const comparisonCaption = (record, field, language) => fieldCaption(field) + " · " + I18n.recordLabel(record, "project_name", language) + " v" + record.template.revision;
const storedFields = (record, section) => (record.template?.fields || []).filter(field => field.section === section)
  .map(field => ({...field, value: record.lab_data?.values?.[field.key]}));
const shownValue = value => Array.isArray(value) ? value.join(" / ") : (value ?? "");
const asciiFold = text => text.replace(/[A-Z]/g, char => char.toLowerCase());
const compactLabData = details => Object.fromEntries(Object.entries(details).filter(([key, value]) =>
  key === "values" ? Object.keys(value).length : Boolean(value)));

// Round tick values (1/2/2.5/5 × 10^n) inside [min, max].
function niceTicks(min, max, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) return Number.isFinite(min) ? [min] : [];
  const raw = (max - min) / count, power = 10 ** Math.floor(Math.log10(raw));
  if (!Number.isFinite(power) || power <= 0) return [min, max];
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * power).reduce((best, value) => Math.abs(Math.log(value / raw)) < Math.abs(Math.log(best / raw)) ? value : best);
  if (min + step === min) return [min, max];
  const ticks = [];
  for (let value = Math.ceil(min / step - 1e-9) * step; value <= max + step * 1e-9; value += step) ticks.push(Number(value.toPrecision(12)));
  return ticks;
}

// SNIP background (Morhac): LLS transform, then iterative peak clipping with a decreasing window.
function snipBackground(ys, halfWidth) {
  const n = ys.length, m = Math.max(1, Math.min(Math.round(halfWidth), Math.floor((n - 1) / 2)));
  if (n < 3) return ys.slice();
  // Pad both ends with the edge value so points near the ends are clipped too (otherwise they keep raw values).
  const lls = y => Math.log(Math.log(Math.sqrt(Math.max(y, 0) + 1) + 1) + 1);
  const total = n + 2 * m;
  let v = new Float64Array(total), next = new Float64Array(total);
  for (let i = 0; i < total; i++) v[i] = lls(ys[Math.min(n - 1, Math.max(0, i - m))]);
  for (let p = m; p >= 1; p--) {
    for (let i = 0; i < total; i++) next[i] = i >= p && i < total - p ? Math.min(v[i], (v[i - p] + v[i + p]) / 2) : v[i];
    [v, next] = [next, v];
  }
  return Array.from(v.subarray(m, m + n), w => { const a = Math.exp(Math.exp(w) - 1) - 1; return a * a - 1; });
}

// Preview-only processing; returns new points, the source array is never changed.
// window (x units) is the widest feature kept as signal; broader features (e.g. amorphous humps) go into the background.
// backgroundValues: a background already stored in the file (e.g. the bkg column of a refinement export); used as-is when present.
function processSeries(points, {background = false, normalize = false, window = 1, backgroundValues = null} = {}) {
  if (!background && !normalize) return points;
  let ys = points.map(point => point[1]);
  if (background && backgroundValues && backgroundValues.length === points.length) {
    ys = ys.map((y, i) => y - backgroundValues[i]);
  } else if (background && points.length > 2) {
    const steps = [];
    for (let i = 1; i < points.length; i += Math.max(1, Math.floor(points.length / 200))) steps.push(Math.abs(points[i][0] - points[i - 1][0]));
    steps.sort((a, b) => a - b);
    const step = steps[steps.length >> 1] || 0;
    const base = snipBackground(ys, step > 0 ? window / step : 50);
    ys = ys.map((y, i) => y - base[i]);
  }
  if (normalize) {
    let low = Infinity, high = -Infinity;
    for (const y of ys) { if (y < low) low = y; if (y > high) high = y; }
    const floor = background ? 0 : low, span = (high - floor) || 1;
    ys = ys.map(y => (y - floor) / span);
  }
  return points.map((point, i) => [point[0], ys[i]]);
}

// Overlay/stack preparation for plotting; never changes the source arrays.
function prepareSeries(series, {stack = false, normalize = false} = {}) {
  const lines = series.map(item => {
    let low = Infinity, high = -Infinity;
    for (const [, y] of item.points) { if (y < low) low = y; if (y > high) high = y; }
    const span = high - low || 1;
    const points = normalize ? item.points.map(([x, y]) => [x, (y - low) / span]) : item.points;
    return {...item, raw: item.raw || item.points, points, low: normalize ? 0 : low, high: normalize ? 1 : high};
  });
  let gap = 0;
  for (const line of lines) gap = Math.max(gap, line.high - line.low);
  gap = (gap || 1) * 1.08;
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  lines.forEach((line, index) => {
    line.offset = stack ? index * gap - line.low : 0;
    let minX = Infinity, maxX = -Infinity, previous = line.points[0]?.[0];
    let asc = true, desc = true;
    for (const [x] of line.points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      asc &&= x >= previous; desc &&= x <= previous;
      previous = x;
    }
    line.minX = minX;
    line.maxX = maxX;
    line.order = asc ? "asc" : desc ? "desc" : "nonmono";
    xmin = Math.min(xmin, minX);
    xmax = Math.max(xmax, maxX);
    ymin = Math.min(ymin, line.low + line.offset);
    ymax = Math.max(ymax, line.high + line.offset);
  });
  return {lines, xmin, xmax, ymin, ymax};
}

function nearestIndex(points, x, order) {
  if (!points.length) return -1;
  if (order === "asc" || order === "desc") {
    let low = 0, high = points.length - 1;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (order === "asc" ? points[mid][0] < x : points[mid][0] > x) low = mid;
      else high = mid;
    }
    return Math.abs(points[low][0] - x) <= Math.abs(points[high][0] - x) ? low : high;
  }
  let best = 0, distance = Infinity;
  points.forEach(([value], index) => {
    const delta = Math.abs(value - x);
    if (delta < distance) { distance = delta; best = index; }
  });
  return best;
}

const escapeXml = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[char]));
const plotFormatNumber = value => Number(value.toPrecision(6)).toString();
const EXPORT_SERIES_COLORS = ["#246ac3", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948", "#0d9488", "#b45309", "#7c3aed", "#be185d"];

// Peak-preserving min/max pixel-bucket decimation for dense SVG polylines.
// Keeps [first, min, max, last] in original index order per X bucket and preserves X turnarounds on cyclic scans.
function decimatePolylinePoints(points, maxBuckets = 900, range = null) {
  if (!Array.isArray(points) || !points.length) return [];
  const n = points.length;
  let slice = points;
  let xmin = Infinity, xmax = -Infinity;
  if (range && Number.isFinite(range.min) && Number.isFinite(range.max) && range.max > range.min) {
    xmin = range.min;
    xmax = range.max;
    const kept = [];
    let lastKept = -1, prevInside = false;
    for (let i = 0; i < n; i++) {
      const x = points[i][0];
      const inside = x >= xmin && x <= xmax;
      const crossesPrev = i > 0 && ((points[i - 1][0] < xmin && x > xmax) || (points[i - 1][0] > xmax && x < xmin));
      if (inside || crossesPrev) {
        if (i > 0 && lastKept !== i - 1) kept.push(points[i - 1]);
        kept.push(points[i]);
        lastKept = i;
      } else if (prevInside) {
        kept.push(points[i]);
        lastKept = i;
      }
      prevInside = inside;
    }
    slice = kept;
  }
  const m = slice.length;
  if (!m) return [];
  const buckets = Math.max(32, Math.floor(maxBuckets) || 900);
  if (m <= buckets * 2) return slice;
  if (!Number.isFinite(xmin) || !Number.isFinite(xmax) || !(xmax > xmin)) {
    xmin = Infinity; xmax = -Infinity;
    for (let i = 0; i < m; i++) {
      const x = slice[i][0];
      if (x < xmin) xmin = x;
      if (x > xmax) xmax = x;
    }
  }
  const span = xmax - xmin;
  const bucketOf = i => span > 0
    ? Math.min(buckets - 1, Math.max(0, Math.floor((slice[i][0] - xmin) / span * buckets)))
    : Math.min(buckets - 1, Math.floor(i / m * buckets));
  const out = [];
  let curBucket = bucketOf(0), curDir = 0;
  let firstIdx = 0, lastIdx = 0, minIdx = 0, maxIdx = 0;
  let minY = slice[0][1], maxY = slice[0][1];
  const flush = () => {
    const picks = [firstIdx];
    if (minIdx !== firstIdx) picks.push(minIdx);
    if (maxIdx !== firstIdx && maxIdx !== minIdx) picks.push(maxIdx);
    if (lastIdx !== firstIdx && lastIdx !== minIdx && lastIdx !== maxIdx) picks.push(lastIdx);
    picks.sort((a, b) => a - b);
    for (const idx of picks) out.push(slice[idx]);
  };
  for (let i = 1; i < m; i++) {
    const b = bucketOf(i);
    const dx = slice[i][0] - slice[i - 1][0];
    const dir = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const turnaround = dir !== 0 && curDir !== 0 && dir !== curDir;
    if (b !== curBucket || turnaround) {
      flush();
      curBucket = b;
      curDir = dir;
      firstIdx = lastIdx = minIdx = maxIdx = i;
      minY = maxY = slice[i][1];
    } else {
      if (dir !== 0) curDir = dir;
      const y = slice[i][1];
      if (y < minY) { minY = y; minIdx = i; }
      if (y > maxY) { maxY = y; maxIdx = i; }
      lastIdx = i;
    }
  }
  flush();
  return out;
}

function sanitizeExportFilename(name) {
  return String(name || "spectrum")
    .replace(/[\\/:*?"<>|\u0000-\u001f\s]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120) || "spectrum";
}

// Build a clean, self-styled standalone publication SVG from the active plot state.
function buildStandalonePlotSvg(state, {title = "", subtitle = ""} = {}) {
  if (!state?.prepared?.lines?.length) return "";
  const {L, R, T, B, VW, VH, sx, sy, xTicks = [], yTicks = [], xLabel = "", yTitle = "", multiple = false, stack = false} = state;
  const headerH = title ? (subtitle ? 36 : 22) : 0;
  const showLegend = multiple && !stack;
  const legendCols = Math.max(1, Math.min(3, Math.floor((R - L) / 210)));
  const legendRows = showLegend ? Math.ceil(state.prepared.lines.length / legendCols) : 0;
  const legendH = showLegend ? legendRows * 18 + 14 : 0;
  const totalH = VH + headerH + legendH;
  const yShift = headerH;
  const colorOf = line => multiple ? EXPORT_SERIES_COLORS[(line.slot || 0) % EXPORT_SERIES_COLORS.length] : EXPORT_SERIES_COLORS[0];
  const linesData = state.renderedLines || state.prepared.lines.map(line => ({line, points: line.points}));
  const headerSvg = title
    ? `<text x="${L}" y="18" font-size="13" font-weight="600" fill="#14171d">${escapeXml(title)}</text>`
      + (subtitle ? `<text x="${L}" y="32" font-size="10.5" fill="#5e6673">${escapeXml(subtitle)}</text>` : "")
    : "";
  const gridSvg = yTicks.map(value => {
    const y = (sy(value) + yShift).toFixed(1);
    return `<line x1="${L}" x2="${R}" y1="${y}" y2="${y}" stroke="#e2e6ed" stroke-dasharray="3 4"/><text x="${L - 8}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#5e6673">${plotFormatNumber(value)}</text>`;
  }).join("") + xTicks.map(value => {
    const x = sx(value).toFixed(1);
    return `<line x1="${x}" x2="${x}" y1="${(B + yShift).toFixed(1)}" y2="${(B + yShift + 4).toFixed(1)}" stroke="#9ca3af"/><text x="${x}" y="${(B + yShift + 19).toFixed(1)}" text-anchor="middle" font-size="11" fill="#5e6673">${plotFormatNumber(value)}</text>`;
  }).join("");
  const curvesSvg = linesData.map(({line, points}) => {
    if (!points.length) return "";
    const pts = points.map(([x, y]) => `${sx(x).toFixed(1)},${(sy(y + line.offset) + yShift).toFixed(1)}`).join(" ");
    return `<polyline fill="none" stroke="${colorOf(line)}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/>`;
  }).join("");
  const stackLabels = stack && multiple
    ? state.prepared.lines.map(line => `<text x="${R - 4}" y="${(sy(line.low + line.offset) + yShift - 6).toFixed(1)}" text-anchor="end" font-size="11" fill="#14171d" paint-order="stroke" stroke="#ffffff" stroke-width="3" stroke-linejoin="round">${escapeXml(line.label)}</text>`).join("")
    : "";
  const legendSvg = showLegend
    ? `<g class="export-legend">${state.prepared.lines.map((line, index) => {
        const col = index % legendCols, row = Math.floor(index / legendCols);
        const colW = (R - L) / legendCols;
        const lx = L + col * colW, ly = VH + yShift + 12 + row * 18;
        return `<line x1="${lx.toFixed(1)}" x2="${(lx + 16).toFixed(1)}" y1="${ly.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="${colorOf(line)}" stroke-width="2.2" stroke-linecap="round"/><text x="${(lx + 22).toFixed(1)}" y="${(ly + 4).toFixed(1)}" font-size="11" fill="#14171d">${escapeXml(line.label)}</text>`;
      }).join("")}</g>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${VW}" height="${totalH}" viewBox="0 0 ${VW} ${totalH}">`
    + `<style>text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}</style>`
    + `<defs><clipPath id="export-plot-clip"><rect x="${L}" y="${T + yShift}" width="${R - L}" height="${B - T}"/></clipPath></defs>`
    + `<rect x="0" y="0" width="${VW}" height="${totalH}" fill="#ffffff"/>`
    + headerSvg
    + `<g class="plot-axis">${gridSvg}<line x1="${L}" x2="${R}" y1="${B + yShift}" y2="${B + yShift}" stroke="#6b7280" stroke-width="1"/><line x1="${L}" x2="${L}" y1="${T + yShift}" y2="${B + yShift}" stroke="#d1d5db" stroke-width="1"/>`
    + `<text x="${L}" y="${yShift + 16}" font-size="11.5" font-weight="600" fill="#14171d">${escapeXml(yTitle)}</text>`
    + `<text x="${((L + R) / 2).toFixed(1)}" y="${yShift + 308}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#14171d">${escapeXml(xLabel)}</text></g>`
    + `<g clip-path="url(#export-plot-clip)">${curvesSvg}</g>${stackLabels}${legendSvg}</svg>`;
}

function inferCategoryFromFilename(filename, availableKinds) {
  const tokens = " " + filename.toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ";
  const tokenFor = kind => kind.toLowerCase().replace(/-/g, " ");
  const available = availableKinds.filter(kind => /^[A-Za-z][A-Za-z0-9-]*$/.test(kind));
  const names = new Set(available.map(tokenFor));
  const aliases = {tem: ["hrtem"], "uv vis": ["uv", "uvvis"], uvvis: ["uv", "uv vis"], uv: ["uvvis", "uv vis"], ftir: ["ir"], ir: ["ftir"]};
  const matches = available.filter(kind => {
    const name = tokenFor(kind);
    const text = name === "uv" ? tokens.replace(/\buv vis\b/g, "") : tokens;
    const alternatives = Object.hasOwn(aliases, name) ? aliases[name] : [];
    return text.includes(" " + name + " ") ||
      alternatives.some(alias => !names.has(alias) && tokens.includes(" " + alias + " "));
  });
  return matches.length === 1 ? matches[0] : "";
}

function isDatasetRecord(record) {
  return record.sample_id.startsWith("资料集-") &&
    (record.notes.startsWith("批量导入：local-") || record.series === "导入报告 / Import report");
}

function filterRecords(records, filters) {
  const query = (filters.query || "").trim().toLocaleLowerCase();
  const inRange = (value, low, high) => {
    if (low === "" && high === "") return true;
    if (value === null || value === undefined) return false;
    return (low === "" || value >= Number(low)) && (high === "" || value <= Number(high));
  };
  return records.filter(record => {
    if (Boolean(record.archived) !== Boolean(filters.archived)) return false;
    if (filters.project && (record.project_id || "default") !== filters.project) return false;
    if (filters.condition) {
      if (isDatasetRecord(record)) return false;
      if (filters.condition.field === "missing") {
        const missing = missingConditions([record]);
        if (filters.condition.value ? !missing.includes(filters.condition.value) : !missing.length) return false;
      } else {
        if (BUILTIN_OF[filters.condition.field] && !builtinEnabled(record.project_id, filters.condition.field)) return false;
        const members = conditionMembers(record, filters.condition.field);
        const targetValue = filters.condition.field === "solvent" ? canonicalSolvent(filters.condition.value) : filters.condition.value;
        if (!(members.length ? members : [""]).includes(targetValue)) return false;
      }
    }
    // A built-in switched off for the selected project no longer filters (its hidden control may keep an old value).
    // With several projects shown, an active filter only matches records whose own project uses that field.
    const shown = field => !filters.project || builtinEnabled(filters.project, field);
    const applies = (field, active) => {
      if (!active || !shown(field)) return null;
      return builtinEnabled(record.project_id, field);
    };
    for (const field of ["precursor", "solvent", "ligand", "status"]) {
      if (!filters[field]) continue;
      if (field === "status") { if (!conditionMembers(record, field).includes(filters[field])) return false; continue; }
      const own = applies(field, true);
      const filterVal = field === "solvent" ? canonicalSolvent(filters[field]) : filters[field];
      if (own === false || (own && !conditionMembers(record, field).includes(filterVal))) return false;
    }
    for (const [field, low, high] of [["temperature", filters.tempMin ?? "", filters.tempMax ?? ""], ["duration", filters.timeMin ?? "", filters.timeMax ?? ""]]) {
      const own = applies(field, low !== "" || high !== "");
      if (own === false || (own && !inRange(record[field], low, high))) return false;
    }
    for (const filter of Array.isArray(filters.keyFilters) ? filters.keyFilters : []) {
      if (isDatasetRecord(record)) return false;
      const result = keyFieldValue(record, filter.info);
      if (filter.info.type === "number") {
        if (filter.min === "" && filter.max === "") continue;
        if (!result.present || result.unitDiffers || !inRange(Number(result.value), filter.min, filter.max)) return false;
      } else if (filter.info.type === "text") {
        if (!filter.text) continue;
        if (!result.present || !String(result.value).toLocaleLowerCase().includes(filter.text.toLocaleLowerCase())) return false;
      } else if (filter.value) {
        if (!result.present || !(Array.isArray(result.value) ? result.value : [result.value]).includes(filter.value)) return false;
      }
    }
    if (filters.kind === "none" && record.files.length) return false;
    if (filters.kind && filters.kind !== "none" && !record.files.some(file => file.kind === filters.kind)) return false;
    const result = resultSummary(record);
    if ((filters.phase || filters.morphology || filters.resultConfirmation || filters.outcome) && isDatasetRecord(record)) return false;
    if (filters.phase && !result.phases.includes(filters.phase)) return false;
    if (filters.morphology && !result.morphologies.includes(filters.morphology)) return false;
    if (filters.resultConfirmation === "unrecorded" && (result.confirmation || record.lab_data?.outcome ||
        storedFields(record, "result").some(field => field.value !== undefined))) return false;
    if (filters.resultConfirmation && filters.resultConfirmation !== "unrecorded" && result.confirmation !== filters.resultConfirmation) return false;
    if (filters.outcome && (record.lab_data?.outcome || "") !== filters.outcome) return false;
    if (!query) return true;
    const cacheKey = `${filters.language || "zh"}|${searchConfigEpoch}|${record.revision ?? 0}`;
    let byKey = SEARCH_TEXT_CACHE.get(record);
    let text = byKey?.get(cacheKey);
    if (text === undefined) {
      const uses = field => builtinEnabled(record.project_id, field);
      const rawSolvents = recordSolvents(record);
      const canonSolvents = conditionMembers(record, "solvent");
      const solventSearchTokens = uses("materials") ? [...new Set([...rawSolvents, ...canonSolvents, record.solvent || "", record.ligand || "", ...rawSolvents.flatMap(solventSearchTerms), ...canonSolvents.flatMap(solventSearchTerms)])] : [];
      text = [record.sample_id, record.experiment_no, canonicalExperimentNo(record.experiment_no, record.project_id), ...(uses("precursor") ? conditionMembers(record, "precursor") : []), ...solventSearchTokens, record.series, record.project_name, I18n.recordLabel(record, "project_name", filters.language), I18n.recordLabel(record, "sample_id", filters.language),
        I18n.recordLabel(record, "series", filters.language), record.experiment_date, uses("precursor") ? record.precursor : "",
        uses("materials") ? materialSummary(record) : "", record.notes, I18n.recordLabel(record, "notes", filters.language), record.status, I18n.translate(record.status, filters.language),
        ...result.phases, ...result.morphologies, result.conclusion, resultConfirmation(record, filters.language),
        ...record.extra_conditions.flatMap(condition => [condition.name, condition.value, condition.unit]),
        record.lab_data?.treatment, OUTCOME_LABELS[record.lab_data?.outcome] ? I18n.translate(OUTCOME_LABELS[record.lab_data.outcome], filters.language) : "",
        ...[...storedFields(record, "condition"), ...storedFields(record, "result")].flatMap(field => [field.label, shownValue(field.value), field.unit]),
        ...record.files.flatMap(file => [file.name, file.kind, I18n.dataKind(file.kind, filters.language)])].join(" ").toLocaleLowerCase();
      if (!byKey) { byKey = new Map(); SEARCH_TEXT_CACHE.set(record, byKey); }
      byKey.set(cacheKey, text);
    }
    return text.includes(query);
  });
}

function groupRecords(records) {
  const groups = new Map();
  for (const record of records) {
    const dataset = isDatasetRecord(record);
    const number = canonicalExperimentNo(record.experiment_no || record.sample_id, record.project_id);
    const projectId = record.project_id || "default";
    const key = dataset ? "dataset:" + record.id : `experiment:${projectId}:${number.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, {key, number, projectId, dataset, records: []});
    groups.get(key).records.push(record);
  }
  for (const group of groups.values()) group.records.sort((a, b) => a.sample_id.localeCompare(b.sample_id, "en", {numeric: true}));
  return [...groups.values()].sort((a, b) => Number(a.dataset) - Number(b.dataset) || compareExperimentNo(a.number, b.number));
}

function comparisonRows(records, language = "zh") {
  const t = key => I18n.translate(key, language);
  // Built-ins appear while any compared sample's project uses them; a shared project's custom label is used.
  const projects = [...new Set(records.map(record => record.project_id || "default"))];
  const shared = projects.length === 1 ? projects[0] : "";
  const fields = [["实验系列", "series"], ["实验编号", "experiment_no"], ["实验日期", "experiment_date"], ["前驱体", "precursor"],
    ["温度 / °C", "temperature"], ["反应 / 取样时间 · min", "duration"], ["溶剂 / 配体", "solvent"], ["记录状态", "status"], ["实验项目", "project_name"]]
    .filter(([, key]) => !BUILTIN_OF[key] || projects.some(project => builtinEnabled(project, key)));
  const rows = fields.map(([label, key]) => ({label: BUILTIN_OF[key] ? builtinCaption(shared, key, language) : t(label), values: records.map(record =>
    BUILTIN_OF[key] && !builtinEnabled(record.project_id, key) ? "" : key === "status" ? t(record[key]) : ["series", "project_name"].includes(key) ? I18n.recordLabel(record, key, language) : (key === "solvent" ? materialSummary(record) : record[key]))}));
  const keyInfos = new Map(projects.flatMap(project => keyFieldsOf(project).map(info => [keyFieldId(info), info])));
  for (const [id, info] of keyInfos) {
    rows.push({label: info.label + (info.unit ? ` (${info.unit})` : ""), key: id, values: records.map(record => {
      const own = findKeyField(record.project_id, id);
      return own ? keyFieldText(keyFieldValue(record, own)) : "";
    })});
  }
  const names = [...new Set(records.flatMap(record => record.extra_conditions.map(item => item.name)))];
  for (const name of names) {
    rows.push({label: name, values: records.map(record => {
      const field = record.extra_conditions.find(item => item.name === name);
      return field && field.value !== "" ? `${field.value}${field.unit ? " " + field.unit : ""}` : "";
    })});
  }
  for (const section of ["condition", "result"]) {
    const fieldsBySample = records.map(record => new Map(storedFields(record, section).map(field =>
      [fieldIdentity(record, field), {...field, caption: comparisonCaption(record, field, language)}])));
    const fields = new Map(fieldsBySample.flatMap(fields => [...fields]));
    for (const [id, field] of fields) {
      rows.push({label: field.caption, values: fieldsBySample.map(fields => shownValue(fields.get(id)?.value))});
    }
  }
  if (records.some(record => record.lab_data?.outcome)) rows.push({label: t("表征结果状态"), values: records.map(record => t(OUTCOME_LABELS[record.lab_data?.outcome] || "尚未记录"))});
  rows.push({label: t("数据附件"), values: records.map(record => record.files.map(file => `${I18n.dataKind(file.kind, language)} · ${file.name}`).join("\n"))});
  rows.push({label: t("备注"), values: records.map(record => I18n.recordLabel(record, "notes", language))});
  for (const [label, field] of [["物相", "phases"], ["形貌", "morphologies"], ["结果结论", "conclusion"]]) {
    rows.push({label: t(label), values: records.map(record => Array.isArray(resultSummary(record)[field]) ? resultSummary(record)[field].join(" / ") : resultSummary(record)[field])});
  }
  rows.push({label: t("结果确认"), values: records.map(record => resultConfirmation(record, language))});
  rows.push({label: t("关联表征证据"), values: records.map(record => record.files.filter(file => resultSummary(record).evidence_ids.includes(file.id)).map(file => `${I18n.dataKind(file.kind, language)} · ${file.name}`).join("\n"))});
  return rows.map(row => ({...row, different: new Set(row.values.map(value => value ?? "")).size > 1}));
}

// Standalone baseline/scientific TIFF decoder for TEM/SEM micrographs (8/16/32-bit grayscale, RGB, palette; uncompressed, PackBits, LZW).
const ALLOWED_TIFF_TAGS = new Set([256, 257, 258, 259, 262, 273, 274, 277, 278, 279, 284, 317, 320, 322, 323, 324, 325, 339]);

function unpackPackBits(src, expected) {
  const out = new Uint8Array(expected);
  let i = 0, o = 0;
  while (i < src.length && o < expected) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) {
      const count = n + 1;
      if (src.length - i < count) throw new Error("Truncated TIFF PackBits stream");
      const copyLen = Math.min(count, expected - o);
      out.set(src.subarray(i, i + copyLen), o);
      i += count;
      o += copyLen;
    } else if (n !== -128) {
      if (i >= src.length) break;
      const count = 1 - n, val = src[i++];
      const fillLen = Math.min(count, expected - o);
      if (fillLen > 0) out.fill(val, o, o + fillLen);
      o += fillLen;
    }
  }
  if (o !== expected) throw new Error("Truncated TIFF PackBits stream");
  return out;
}

function tryUnpackTiffLzw(src, expected, earlyChange) {
  const out = new Uint8Array(expected);
  const CLEAR = 256, EOI = 257, bumpOffset = earlyChange ? 1 : 0;
  let table = [], codeSize = 9, bitBuf = 0, bitCount = 0, bytePos = 0, outPos = 0, prev = null;
  const resetTable = () => {
    table = new Array(258);
    for (let i = 0; i < 256; i++) table[i] = Uint8Array.of(i);
    codeSize = 9; prev = null;
  };
  resetTable();
  const nextCode = () => {
    while (bitCount < codeSize) {
      if (bytePos >= src.length) return EOI;
      bitBuf = (bitBuf << 8) | src[bytePos++];
      bitCount += 8;
    }
    const shift = bitCount - codeSize;
    const code = (bitBuf >>> shift) & ((1 << codeSize) - 1);
    bitCount = shift;
    bitBuf &= (1 << shift) - 1;
    return code;
  };
  while (outPos < expected) {
    const code = nextCode();
    if (code === EOI) break;
    if (code === CLEAR) { resetTable(); continue; }
    let entry;
    if (code < table.length && table[code]) entry = table[code];
    else if (code === table.length && prev) {
      entry = new Uint8Array(prev.length + 1);
      entry.set(prev, 0); entry[prev.length] = prev[0];
    } else return null;
    const copyLen = Math.min(entry.length, expected - outPos);
    out.set(entry.subarray(0, copyLen), outPos);
    outPos += copyLen;
    if (prev && table.length < 4096) {
      const combined = new Uint8Array(prev.length + 1);
      combined.set(prev, 0); combined[prev.length] = entry[0];
      table.push(combined);
      if (table.length === 512 - bumpOffset) codeSize = 10;
      else if (table.length === 1024 - bumpOffset) codeSize = 11;
      else if (table.length === 2048 - bumpOffset) codeSize = 12;
    }
    prev = entry;
  }
  return outPos === expected ? out : null;
}

function decodeTiff(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 8) throw new Error("Invalid TIFF header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const le = bytes[0] === 0x49 && bytes[1] === 0x49;
  if (!le && !(bytes[0] === 0x4d && bytes[1] === 0x4d)) throw new Error("Invalid TIFF byte order");
  if (view.getUint16(2, le) !== 42) throw new Error("Unsupported TIFF version");
  const ifdOffset = view.getUint32(4, le);
  if (ifdOffset < 0 || ifdOffset + 2 > bytes.byteLength) throw new Error("Corrupt TIFF IFD");
  const entryCount = view.getUint16(ifdOffset, le);
  const typeSizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8};
  const tags = new Map();
  for (let i = 0; i < entryCount; i++) {
    const base = ifdOffset + 2 + i * 12;
    if (base + 12 > bytes.byteLength) break;
    const tag = view.getUint16(base, le);
    if (!ALLOWED_TIFF_TAGS.has(tag)) continue;
    const type = view.getUint16(base + 2, le), count = view.getUint32(base + 4, le);
    const typeSize = typeSizes[type];
    if (!typeSize) continue;
    const maxCount = tag === 320 ? 196608 : 65536;
    if (count > maxCount) throw new Error("Unsupported TIFF tag count");
    const size = typeSize * count;
    const valueOffset = size <= 4 ? base + 8 : view.getUint32(base + 8, le);
    if (valueOffset < 0 || valueOffset + size > bytes.byteLength) continue;
    const values = [];
    for (let j = 0; j < count; j++) {
      const p = valueOffset + j * typeSize;
      if (type === 1 || type === 7) values.push(view.getUint8(p));
      else if (type === 3) values.push(view.getUint16(p, le));
      else if (type === 4) values.push(view.getUint32(p, le));
      else if (type === 5) { const d = view.getUint32(p + 4, le); values.push(d ? view.getUint32(p, le) / d : 0); }
      else if (type === 6) values.push(view.getInt8(p));
      else if (type === 8) values.push(view.getInt16(p, le));
      else if (type === 9) values.push(view.getInt32(p, le));
      else if (type === 10) { const d = view.getInt32(p + 4, le); values.push(d ? view.getInt32(p, le) / d : 0); }
      else if (type === 11) values.push(view.getFloat32(p, le));
      else if (type === 12) values.push(view.getFloat64(p, le));
    }
    tags.set(tag, values);
  }
  const scalar = (tag, fallback) => tags.get(tag)?.[0] ?? fallback;
  const width = scalar(256, 0), height = scalar(257, 0);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 64000000) throw new Error("Unsupported TIFF dimensions");
  const orientation = scalar(274, 1);
  if (!Number.isInteger(orientation) || orientation < 1 || orientation > 8) throw new Error("Unsupported TIFF orientation");
  const samplesPerPixel = scalar(277, 1);
  if (!Number.isInteger(samplesPerPixel) || samplesPerPixel < 1 || samplesPerPixel > 4) throw new Error("Unsupported TIFF samplesPerPixel");
  const bitsTag = tags.get(258);
  const bitsList = bitsTag === undefined ? [8] : bitsTag;
  if (!bitsList.length) throw new Error("Unsupported TIFF bitsPerSample");
  const bits = bitsList[0];
  if (bitsList.some(b => b !== bits)) throw new Error("Unsupported TIFF bitsPerSample");
  if (![1, 8, 16, 32].includes(bits) || (scalar(284, 1) === 2 && samplesPerPixel > 1)) throw new Error("Unsupported TIFF sample layout");
  const compression = scalar(259, 1), photometric = scalar(262, samplesPerPixel >= 3 ? 2 : 1);
  const predictor = scalar(317, 1), sampleFormat = scalar(339, 1);
  const colorMap = tags.get(320) || null;
  if (predictor !== 1 && (predictor !== 2 || (bits !== 8 && bits !== 16))) throw new Error("Unsupported TIFF predictor");
  if (![1, 2, 3].includes(sampleFormat) || (sampleFormat === 3 && bits !== 32) || (sampleFormat === 3 && photometric === 2)) throw new Error("Unsupported TIFF sample format");
  const decompress = (chunk, expected) => {
    if (compression === 1) {
      if (chunk.byteLength < expected) throw new Error("Truncated TIFF uncompressed data");
      const data = chunk.subarray(0, expected);
      return predictor === 1 ? data : Uint8Array.from(data);
    }
    if (compression === 32773) return unpackPackBits(chunk, expected);
    if (compression === 5) {
      const decoded = tryUnpackTiffLzw(chunk, expected, true) || tryUnpackTiffLzw(chunk, expected, false);
      if (!decoded) throw new Error("Corrupt TIFF LZW stream");
      return decoded;
    }
    throw new Error("Unsupported TIFF compression: " + compression);
  };
  const undoPredictor = (block, rowPixels, blockRows) => {
    if (predictor !== 2 || (bits !== 8 && bits !== 16)) return;
    const stride = samplesPerPixel;
    if (bits === 8) {
      const rowBytes = rowPixels * stride;
      for (let r = 0; r < blockRows; r++) {
        const start = r * rowBytes;
        for (let c = stride; c < rowBytes; c++) block[start + c] = (block[start + c] + block[start + c - stride]) & 0xff;
      }
    } else {
      const bView = new DataView(block.buffer, block.byteOffset, block.byteLength);
      const rowSamples = rowPixels * stride;
      for (let r = 0; r < blockRows; r++) {
        const base = r * rowSamples * 2;
        for (let c = stride; c < rowSamples; c++) {
          const cur = bView.getUint16(base + c * 2, le), prevVal = bView.getUint16(base + (c - stride) * 2, le);
          bView.setUint16(base + c * 2, (cur + prevVal) & 0xffff, le);
        }
      }
    }
  };
  const rowBytesFull = Math.ceil((width * samplesPerPixel * bits) / 8);
  if (rowBytesFull * height > 256 * 1024 * 1024) throw new Error("TIFF buffer exceeds preview limit");
  const rawPixels = new Uint8Array(rowBytesFull * height);
  const tileOffsets = tags.get(324), tileCounts = tags.get(325);
  if (tileOffsets && tileCounts) {
    const tw = scalar(322, width), th = scalar(323, height);
    if (!Number.isInteger(tw) || !Number.isInteger(th) || tw < 1 || th < 1 || tw > 65536 || th > 65536) throw new Error("Invalid TIFF tile dimensions");
    const tileRowBytes = Math.ceil((tw * samplesPerPixel * bits) / 8);
    if (tileRowBytes * th > 64 * 1024 * 1024) throw new Error("Invalid TIFF tile dimensions");
    if (tileCounts.length < tileOffsets.length) throw new Error("Invalid TIFF tile byte counts");
    const tilesAcross = Math.ceil(width / tw);
    if (tileOffsets.length < tilesAcross * Math.ceil(height / th)) throw new Error("Incomplete TIFF tiles");
    for (let idx = 0; idx < tileOffsets.length; idx++) {
      const off = tileOffsets[idx], len = tileCounts[idx];
      if (!Number.isFinite(off) || !Number.isFinite(len) || off < 0 || len < 0 || off + len > bytes.byteLength) throw new Error("Truncated TIFF tile");
      const tx = (idx % tilesAcross) * tw, ty = Math.floor(idx / tilesAcross) * th;
      if (ty >= height || tx >= width) continue;
      const block = decompress(bytes.subarray(off, off + len), tileRowBytes * th);
      undoPredictor(block, tw, th);
      const copyRows = Math.min(th, height - ty);
      const copyBytes = bits >= 8 ? Math.min(tw, width - tx) * samplesPerPixel * (bits / 8) : Math.min(tileRowBytes, rowBytesFull - Math.floor(tx / 8));
      const dstXByte = bits >= 8 ? tx * samplesPerPixel * (bits / 8) : Math.floor(tx / 8);
      for (let r = 0; r < copyRows; r++) rawPixels.set(block.subarray(r * tileRowBytes, r * tileRowBytes + copyBytes), (ty + r) * rowBytesFull + dstXByte);
    }
  } else {
    const offsets = tags.get(273) || [], counts = tags.get(279) || [];
    if (!offsets.length) throw new Error("Missing TIFF strip offsets");
    const rowsPerStrip = Math.min(height, scalar(278, height));
    if (!Number.isInteger(rowsPerStrip) || rowsPerStrip < 1) throw new Error("Invalid TIFF rowsPerStrip");
    let y = 0;
    for (let s = 0; s < offsets.length && y < height; s++) {
      const rowsHere = Math.min(rowsPerStrip, height - y);
      const expected = rowBytesFull * rowsHere;
      const off = offsets[s], len = counts[s] ?? (bytes.byteLength - off);
      if (!Number.isFinite(off) || !Number.isFinite(len) || off < 0 || len < 0 || off + len > bytes.byteLength) throw new Error("Truncated TIFF strip");
      const block = decompress(bytes.subarray(off, off + len), expected);
      undoPredictor(block, width, rowsHere);
      rawPixels.set(block.subarray(0, expected), y * rowBytesFull);
      y += rowsHere;
    }
    if (y < height) throw new Error("Incomplete TIFF strips");
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  // Write directly into the oriented image so large micrographs need only one RGBA buffer.
  const transpose = orientation >= 5;
  const outputWidth = transpose ? height : width, outputHeight = transpose ? width : height;
  const flipX = [2, 3, 6, 7].includes(orientation), flipY = [3, 4, 7, 8].includes(orientation);
  const xStep = flipX ? -1 : 1, yStep = flipY ? -outputWidth : outputWidth;
  const origin = (flipX ? outputWidth - 1 : 0) + (flipY ? (outputHeight - 1) * outputWidth : 0);
  const columnStep = transpose ? yStep : xStep, rowStep = transpose ? xStep : yStep;
  const pixelOffset = (x, y) => (origin + x * columnStep + y * rowStep) * 4;
  const image = {width: outputWidth, height: outputHeight, rgba};
  const pView = new DataView(rawPixels.buffer, rawPixels.byteOffset, rawPixels.byteLength);
  const readSample = (rowStart, sampleIndex) => {
    if (bits === 1) return (rawPixels[rowStart + (sampleIndex >> 3)] >> (7 - (sampleIndex & 7))) & 1;
    if (bits === 8) return sampleFormat === 2 ? pView.getInt8(rowStart + sampleIndex) : rawPixels[rowStart + sampleIndex];
    if (bits === 16) return sampleFormat === 2 ? pView.getInt16(rowStart + sampleIndex * 2, le) : pView.getUint16(rowStart + sampleIndex * 2, le);
    return sampleFormat === 3 ? pView.getFloat32(rowStart + sampleIndex * 4, le) : (sampleFormat === 2 ? pView.getInt32(rowStart + sampleIndex * 4, le) : pView.getUint32(rowStart + sampleIndex * 4, le));
  };
  if (photometric <= 1 && (bits >= 16 || sampleFormat !== 1)) {
    // Auto-stretch 16/32-bit scientific micrographs (e.g., FEI TIA / Gatan TEM counts) in two passes without extra buffers.
    let min = Infinity, max = -Infinity;
    for (let y = 0; y < height; y++) {
      const rs = y * rowBytesFull;
      for (let x = 0; x < width; x++) {
        const v = readSample(rs, x * samplesPerPixel);
        if (Number.isFinite(v)) { if (v < min) min = v; if (v > max) max = v; }
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) { min = 0; max = 1; }
    const span = (max - min) || 1;
    for (let y = 0; y < height; y++) {
      const rs = y * rowBytesFull;
      for (let x = 0; x < width; x++) {
        const raw = readSample(rs, x * samplesPerPixel);
        const v = Number.isFinite(raw) ? raw : min;
        let lum = Math.round(((v - min) / span) * 255);
        if (photometric === 0) lum = 255 - lum;
        const o = pixelOffset(x, y);
        rgba[o] = rgba[o + 1] = rgba[o + 2] = lum; rgba[o + 3] = 255;
      }
    }
    return image;
  }
  const scale = bits === 1 ? 255 : bits === 16 ? 1 / 257 : bits === 32 ? 1 / 16843009 : 1;
  const palLen = colorMap ? Math.floor(colorMap.length / 3) : 0;
  for (let y = 0; y < height; y++) {
    const rs = y * rowBytesFull;
    for (let x = 0; x < width; x++) {
      const si = x * samplesPerPixel, o = pixelOffset(x, y);
      if (photometric === 3 && colorMap && palLen) {
        const idx = Math.min(palLen - 1, Math.max(0, Math.floor(readSample(rs, si)) || 0));
        rgba[o] = colorMap[idx] >> 8; rgba[o + 1] = colorMap[idx + palLen] >> 8; rgba[o + 2] = colorMap[idx + palLen * 2] >> 8; rgba[o + 3] = 255;
      } else if (photometric === 2 && samplesPerPixel >= 3) {
        rgba[o] = Math.round(readSample(rs, si) * scale);
        rgba[o + 1] = Math.round(readSample(rs, si + 1) * scale);
        rgba[o + 2] = Math.round(readSample(rs, si + 2) * scale);
        rgba[o + 3] = samplesPerPixel >= 4 ? Math.round(readSample(rs, si + 3) * scale) : 255;
      } else {
        let lum = Math.round(readSample(rs, si) * scale);
        if (photometric === 0) lum = 255 - lum;
        rgba[o] = rgba[o + 1] = rgba[o + 2] = lum;
        rgba[o + 3] = samplesPerPixel >= 2 ? Math.round(readSample(rs, si + 1) * scale) : 255;
      }
    }
  }
  return image;
}

if (typeof module !== "undefined") module.exports = {resultSummary, resultConfirmation, materialSummary, recordMatchesPayload, filterRecords, groupRecords, comparisonRows, niceTicks, prepareSeries, nearestIndex, decimatePolylinePoints, sanitizeExportFilename, buildStandalonePlotSvg, snipBackground, processSeries, inferCategoryFromFilename, canonicalPrecursor, canonicalSolvent, canonicalExperimentNo, configureCatalog, configureProjects, builtinEnabled, builtinLabel, builtinCaption, keyFieldsOf, keyFieldValue, keyFieldId, compareExperimentNo, compareConditionValues, missingConditions, decodeTiff, invalidateSearchCache};
if (typeof document !== "undefined") initialize();

function initialize() {
  const $ = id => document.getElementById(id);
  // Dynamic dimensions live in the linked stylesheet to respect the inline-style CSP.
  const cssRules = [...($("catalog-style")?.sheet?.cssRules || [])];
  const [layoutStyle, tooltipStyle, recordsTooltipStyle, imageStageStyle] = [".workspace-layout", ".plot-tooltip", "#records-pattern-plot .plot-tooltip", ".image-preview-stage"]
    .map(selector => cssRules.find(rule => rule.selectorText === selector)?.style);
  let language = "zh";
  try { language = localStorage.getItem("catalog-language") === "en" ? "en" : "zh"; } catch {}
  const t = (key, values = {}) => I18n.translate(key, language, values);
  const recordLabel = (record, field) => I18n.recordLabel(record, field, language);
  let theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  try {
    const saved = localStorage.getItem("catalog-theme");
    if (["light", "dark"].includes(saved)) theme = saved;
  } catch {}
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[char]));
  const display = value => value === "" || value === null || value === undefined ? '<span class="muted">—</span>' : escape(value);
  const text = key => `<span data-i18n="${escape(key)}">${escape(t(key))}</span>`;
  const sizeText = size => size >= 1024 ** 3 ? `${(size / 1024 ** 3).toFixed(2)} GB` : size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${(size / 1024).toFixed(1)} KB`;
  const statusClass = value => value === "待补全" ? "pending" : value === "已记录" ? "recorded" : value === "待表征" ? "waiting" : value === "已完成" ? "done" : "";
  const statusTag = value => `<span class="status ${statusClass(value)}" data-i18n="${escape(value)}">${escape(t(value))}</span>`;
  const kindText = kind => `<span data-kind-label="${escape(kind)}">${escape(I18n.dataKind(kind, language))}</span>`;
  const fileTags = files => [...new Set(files.map(file => file.kind))].map(kind => `<span class="data-tag ${kind === "NMR" ? "nmr" : ""}">${kindText(kind)}</span>`).join("");
  let records = [], visible = [], selected = new Set(), archived = false, detailId = null;
  let projects = [], kinds = [], projectId = "default", catalogType = "projects", catalogTarget = "project-select", catalogSaving = false;
  let templates = {}, editorTemplate = null, editorDataset = false, editorLabProject = "", editorCopyFrom = "";
  let templateProject = "", templateRevision = 0, templateDirty = false, templateSaving = false;
  let importProject = "", folderFiles = new Map(), folderPlan = null, importBatch = "", importing = false;
  const folderOverrides = new Map(), folderSkipped = new Set();
  let comparisonRecords = [], comparisonPlotVersion = 0, comparisonScatterVersion = 0;
  const conditionLabels = {precursor: "前驱体", temperature: "温度", duration: "时间", solvent: "溶剂 / 配体"};
  let routeApplied = false, routeReplace = false;
  let conditionOptions = {}, chartCondition = null, statusSaving = false;
  let workspaceView = false, workspaceKey = "", workspaceSample = "", workspaceKind = "", workspaceFile = "", workspaceGroups = [];
  let previewVersion = 0, previewCache = new Map(), previewMode = "plot", previewModeFile = "", previewFile = null, deletingCategory = "";
  const OVERLAY_MAX = 8;
  const TEXT_SPECTRUM_RE = /\.(csv|tsv|txt|xy|asc)$/i;
  const PREVIEWABLE_RE = /\.(csv|tsv|txt|xy|asc|png|jpe?g|gif|webp|tiff?|pdf)$/i;
  let workspaceCsvFiles = [], overlaySlots = new Map(), overlayScope = "", overlayLayout = "stack", activePlot = null;
  let plotZoomRange = null, plotZoomFile = "", plotBrush = null, plotClipSeq = 0;
  const RECORDS_OVERLAY_MAX = 12, RECORDS_GRID_PAGE_SIZE = 12;
  let recordsPatternsOpen = false, recordsPatternScope = "filtered", recordsPatternKind = "", recordsPatternMode = "overlay", recordsPatternLayout = "stack";
  const recordsPatternPrefs = {method: null, normalize: true, window: 4};
  let recordsPatternWavelength = "", recordsPatternZoomRange = null, recordsPatternBrush = null, recordsActivePlot = null;
  let recordsPatternSlots = new Map(), recordsPatternPinned = new Set(), recordsPatternFileChoice = new Map();
  let recordsPatternBatch = 0, recordsPatternGridPage = 0, recordsPatternVersion = 0, recordsPatternFocusRecordId = "";
  const previewAxes = new Map(), shareRowsMap = new Map();
  const dialogReturnFocus = new WeakMap();
  function showModalDialog(dialog) {
    if (!dialog || dialog.open) return;
    const active = document.activeElement;
    if (active && active !== document.body && !dialog.contains(active) && !active.closest?.("dialog")) {
      dialogReturnFocus.set(dialog, active);
    }
    dialog.showModal();
  }
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.addEventListener("close", () => {
      const target = dialogReturnFocus.get(dialog);
      dialogReturnFocus.delete(dialog);
      if (!target) return;
      queueMicrotask(() => {
        if (document.querySelector("dialog[open]")) return;
        if (document.activeElement && document.activeElement !== document.body && !dialog.contains(document.activeElement)) return;
        if (target.isConnected && !target.disabled && !target.closest("[hidden]")) {
          try { target.focus({preventScroll: true}); } catch {}
        }
      });
    });
  }
  let detailQueuedFiles = [], workspaceQueuedFiles = [];
  let detailQueueOwner = "", workspaceQueueOwner = "", workspaceUploadScope = "";
  let detailUploadKindTouched = false, workspaceUploadKindTouched = false, imageZoom = 0;
  let hasSavedProject = false, lastExperimentsEtag = "", desktopInfo = null, exportingCsv = false, sharingZip = false;
  let moreFiltersOpen = false, precursorExpanded = false, solventExpanded = false, managingSolvents = false;
  const CHOICE_COLLAPSE_LIMIT = 10;
  // null = automatic: background subtraction + normalization on for XRD, off for other data.
  const plotPrefs = {method: null, normalize: null, window: 4};
  let plotWavelength = "";
  const processedCache = new Map();
  let dashboardTab = "overview", recordsDomDirty = true, dashboardDomDirty = true;
  let backupStatus = null, backupTimer = null, backupStarting = false;
  let trashCount = 0, trashItems = [], trashTotal = 0, trashBusy = false, trashSelected = new Set(), trashRenaming = "";
  let fileTarget = null, fileSaving = false, historyFileEvents = [], sessionExpired = false, categoryCounts = null, demoProjectId;
  let trashLoadVersion = 0, trashScope = null, trashDrafts = new Map();
  let keyFilterSignature = "", keyFilterState = new Map(), bulkActive = [], bulkKeyInfos = new Map();
  let listScrolledTo = "";
  try { $("experiment-order").value = localStorage.getItem("catalog-experiment-order") === "desc" ? "desc" : "asc"; } catch {}
  try {
    const savedProject = localStorage.getItem("catalog-project");
    if (savedProject !== null) { projectId = savedProject; hasSavedProject = true; }
  } catch {}
  const projectLabel = id => recordLabel({project_id: id, project_name: projects.find(project => project.id === id)?.name || ""}, "project_name");
  const expanded = new Set();
  let editId = null, editRevision = null, editorTitle = "新建实验", dirty = false, saving = false, uploading = false, toastTimer;
  let editorShared = null;
  const individualConditions = new Set();
  let loaded = false, loadError = null, loadVersion = 0, presetSaving = false;
  const form = $("record-form");
  let resultDraft = {phases: [], morphologies: []};
  let resultAutoPending = false, previewPhaseSaving = false;
  let previewPhaseError = null;
  let bulkTargets = [], bulkPlan = null, bulkPreview = null, bulkBusy = false, bulkDirty = false;
  let historyBatches = [], historyDetail = null, historyRecord = "", historyOffset = 0, historyMore = false, undoPreview = null;
  let reviewItems = [], reviewItem = null, reviewPlan = null, reviewAddRecord = "", workflowBusy = false, workflowDirty = false;
  const historyActions = {create: "新建样品", edit: "编辑样品", bulk: "批量编辑", shared: "更新共用条件", status: "更新实验状态", archive: "归档或恢复", import: "照片条件回填", undo: "撤销修改", review: "核对并回填"};
  const workflowFields = {sample_id: "样品编号", experiment_no: "实验编号", series: "实验系列", experiment_date: "实验日期", precursor: "前驱体", temperature: "温度 / °C", duration: "反应 / 取样时间 · min", materials: "溶剂 / 配体", solvents: "溶剂 / 配体", extra_conditions: "自定义条件", material_amounts: "添加量", notes: "备注", status: "记录状态", result_summary: "结果摘要", archived: "已归档", project_id: "实验项目", lab_data: "样品扩展数据"};
  const bulkFields = [
    {field: "precursors", label: "前驱体", type: "list"},
    {field: "temperature", label: "温度 / °C", type: "number"},
    {field: "duration", label: "反应 / 取样时间 · min", type: "number"},
    {field: "solvents", label: "溶剂 / 配体", type: "list"},
    {field: "status", label: "记录状态", type: "status"},
    {field: "phases", label: "物相", type: "list"},
    {field: "morphologies", label: "形貌", type: "list"},
    {field: "confirmation", label: "结果确认", type: "confirmation"},
    {field: "conclusion", label: "结果结论", type: "textarea"}
  ];

  function toast(message) {
    clearTimeout(toastTimer);
    $("toast").textContent = message;
    $("toast").hidden = false;
    toastTimer = setTimeout(() => { $("toast").hidden = true; }, 5000);
  }

  async function api(path, options = {}) {
    const {etag, ...fetchOptions} = options;
    const method = (fetchOptions.method || "GET").toUpperCase();
    const headers = {"X-Catalog-Local": "1", ...(etag ? {"If-None-Match": etag} : {}), ...fetchOptions.headers};
    if (fetchOptions.body && typeof fetchOptions.body === "string") headers["Content-Type"] = "application/json";
    const controller = new AbortController();
    const timer = fetchOptions.signal || (fetchOptions.body && typeof fetchOptions.body !== "string") ? null : setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(path, {...fetchOptions, cache: "no-store", headers, signal: fetchOptions.signal || controller.signal});
      if (response.status === 304) return {notModified: true, etag: response.headers?.get?.("ETag") || etag || ""};
      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 401) showSessionExpired();
        const error = new Error(payload.error || "操作失败，请重试。");
        error.status = response.status || 400;
        error.payload = payload;
        throw error;
      }
      if (method !== "GET" && method !== "HEAD") lastExperimentsEtag = "";
      const nextEtag = response.headers?.get?.("ETag");
      if (nextEtag && payload && typeof payload === "object") Object.defineProperty(payload, "_etag", {value: nextEtag, enumerable: false});
      return payload;
    } catch (error) {
      if (error.status) throw error;
      if (controller.signal.aborted) throw new Error("请求超时，结果尚未确认；当前编辑内容仍保留。");
      throw new Error("无法连接本地服务。请重新启动实验数据目录后重试；编辑内容仍保留在当前页面。");
    } finally { clearTimeout(timer); }
  }

  async function downloadPostBlob(path, payload, defaultFilename) {
    let response;
    try {
      response = await fetch(path, {
        method: "POST",
        cache: "no-store",
        headers: {"X-Catalog-Local": "1", "Content-Type": "application/json"},
        body: JSON.stringify(payload)
      });
    } catch {
      throw new Error("无法连接本地服务，请确认程序仍在运行。");
    }
    if (!response.ok) {
      if (response.status === 401) showSessionExpired();
      const body = await response.json().catch(() => ({}));
      const error = new Error(body.error || "操作失败，请重试。");
      error.status = response.status || 400;
      throw error;
    }
    const disposition = response.headers?.get?.("Content-Disposition") || "";
    const utf8Name = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    let filename = defaultFilename;
    if (utf8Name) {
      try { filename = decodeURIComponent(utf8Name[1]) || defaultFilename; } catch { filename = defaultFilename; }
    }
    let blob;
    try {
      blob = await response.blob();
    } catch {
      throw new Error("无法连接本地服务，请确认程序仍在运行。");
    }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    const timer = setTimeout(() => URL.revokeObjectURL(url), 60000);
    timer?.unref?.();
  }

  // Static labels that name a built-in field; a project's custom label replaces them (format keys are translated).
  const FIELD_TEXT_KEYS = {
    "前驱体": ["precursor", "{label}"], "全部前驱体": ["precursor", "全部{label}"], "前驱体（可多选）": ["precursor", "{label}（可多选）"],
    "新增前驱体": ["precursor", "新增{label}"], "前驱体名称": ["precursor", "{label}名称"],
    "温度 / °C": ["temperature", "{label} / °C"], "温度": ["temperature", "{label}"],
    "反应 / 取样时间 · min": ["duration", "{label} · min"], "时间": ["duration", "{label}"],
    "溶剂 / 配体": ["materials", "{label}"], "全部溶剂 / 配体": ["materials", "全部{label}"], "溶剂 / 配体（可多选）": ["materials", "{label}（可多选）"],
    "新增溶剂 / 配体": ["materials", "新增{label}"], "溶剂 / 配体名称": ["materials", "{label}名称"]
  };
  function applyFieldSettings() {
    const project = projectId || "";
    for (const element of document.querySelectorAll("[data-i18n]")) {
      const mapping = FIELD_TEXT_KEYS[element.dataset.i18n];
      if (!mapping || element.closest("#editor, #bulk-editor")) continue;
      const custom = builtinCustomLabel(project, mapping[0], language);
      element.textContent = custom ? t(mapping[1], {label: custom}) : t(element.dataset.i18n);
    }
    const visible = field => builtinEnabled(project, field);
    for (const [id, field] of [["filter-precursor", "precursor"], ["filter-solvent", "materials"]]) $(id).closest("label").hidden = !visible(field);
    for (const [id, field] of [["temp-min", "temperature"], ["time-min", "duration"]]) $(id).closest("fieldset").hidden = !visible(field);
    const table = document.querySelector(".records-table");
    for (const field of ["precursor", "temperature", "duration", "materials"]) table?.classList.toggle(`hide-${field}`, !visible(field));
    for (const option of $("dashboard-condition-field").options) if (BUILTIN_OF[option.value]) option.hidden = option.disabled = !visible(option.value);
    const select = $("dashboard-condition-field"), chosen = select.value;
    for (const option of [...select.querySelectorAll("option[data-key-field]")]) option.remove();
    for (const info of project ? keyFieldsOf(project) : []) {
      const option = document.createElement("option");
      option.value = keyFieldId(info); option.dataset.keyField = "1";
      option.textContent = info.label + (info.unit ? ` (${info.unit})` : "");
      select.append(option);
    }
    if ([...select.options].some(option => option.value === chosen && !option.disabled)) select.value = chosen;
    else select.value = [...select.options].find(option => !option.disabled)?.value ?? "";
    if (chartCondition && chartCondition.field !== "missing" && ![...select.options].some(option => option.value === chartCondition.field && !option.disabled)) chartCondition = null;
    renderKeyFilters(project);
  }
  function renderKeyFilters(project) {
    const infos = project ? keyFieldsOf(project) : [];
    const box = $("key-filters");
    box.hidden = !infos.length;
    const signature = JSON.stringify([project, language, infos.map(info => [keyFieldId(info), info.type, info.unit, info.options])]);
    if (signature === keyFilterSignature) return;
    keyFilterSignature = signature;
    for (const [id, state] of [...keyFilterState]) {
      const info = infos.find(item => keyFieldId(item) === id);
      if (!info) keyFilterState.delete(id);
      else if (state.value && !(info.options || []).includes(state.value)) delete state.value;
    }
    box.innerHTML = infos.map(info => {
      const id = escape(keyFieldId(info)), state = keyFilterState.get(keyFieldId(info)) || {};
      const caption = escape(info.label + (info.unit ? ` (${info.unit})` : ""));
      if (info.type === "number") return `<fieldset><legend>${caption}</legend><div class="range"><input type="number" step="any" data-key-filter="${id}" data-key-part="min" value="${escape(state.min ?? "")}" placeholder="${escape(t("最低"))}" aria-label="${escape(t("{field} 最低", {field: info.label}))}"><span>—</span><input type="number" step="any" data-key-filter="${id}" data-key-part="max" value="${escape(state.max ?? "")}" placeholder="${escape(t("最高"))}" aria-label="${escape(t("{field} 最高", {field: info.label}))}"></div></fieldset>`;
      if (info.type === "text") return `<label><span>${caption}</span><input type="search" data-key-filter="${id}" data-key-part="text" value="${escape(state.text ?? "")}" placeholder="${escape(t("包含…"))}"></label>`;
      return `<label><span>${caption}</span><select data-key-filter="${id}" data-key-part="value"><option value="">${escape(t("全部"))}</option>${(info.options || []).map(option => `<option value="${escape(option)}" ${state.value === option ? "selected" : ""}>${escape(option)}</option>`).join("")}</select></label>`;
    }).join("");
  }

  const visibleFilterValue = (id, field) => builtinEnabled(projectId, field) ? $(id).value : "";
  function filters() {
    return {archived, language, project: projectId, condition: chartCondition, query: $("search").value, status: $("filter-status").value, kind: $("filter-kind").value,
      precursor: visibleFilterValue("filter-precursor", "precursor"), solvent: visibleFilterValue("filter-solvent", "materials"),
      phase: $("filter-phase").value, morphology: $("filter-morphology").value, resultConfirmation: $("filter-result-confirmation").value, outcome: $("filter-outcome").value,
      tempMin: visibleFilterValue("temp-min", "temperature"), tempMax: visibleFilterValue("temp-max", "temperature"),
      timeMin: visibleFilterValue("time-min", "duration"), timeMax: visibleFilterValue("time-max", "duration"),
      keyFilters: projectId ? keyFieldsOf(projectId).map(info => ({info, min: "", max: "", value: "", text: "", ...keyFilterState.get(keyFieldId(info))}))
        .filter(filter => filter.min !== "" || filter.max !== "" || filter.value || filter.text) : []};
  }

  function setShareLink(id, rows) {
    const link = $(id);
    link.hidden = !rows.length;
    if (!rows.length || rows.length > 500) {
      shareRowsMap.delete(id);
      link.removeAttribute("href");
      link.textContent = t("一次最多导出 500 条样品");
      return;
    }
    shareRowsMap.set(id, rows.map(row => ({id: row.id, revision: row.revision})));
    if (rows.length <= 80) {
      const query = new URLSearchParams({ids: rows.map(row => row.id).join(","),
        revisions: rows.map(row => row.revision).join(","), lang: language});
      link.href = "api/experiments/share.zip?" + query;
    } else {
      link.href = "#share";
    }
    link.textContent = t("导出实验包（{count} 条样品）", {count: rows.length});
    link.title = t("导出所选实验的全部同状态样品与附件");
  }

  function activeAdvancedFilterCount() {
    let count = 0;
    for (const id of ["filter-phase", "filter-morphology", "filter-outcome", "filter-result-confirmation"]) {
      if ($(id)?.value) count++;
    }
    for (const state of keyFilterState.values()) {
      if (state && (state.min !== "" && state.min !== undefined || state.max !== "" && state.max !== undefined || state.value || state.text)) count++;
    }
    return count;
  }

  function syncMoreFilters() {
    const wrap = $("advanced-filters-wrap"), btn = $("toggle-more-filters");
    if (!wrap || !btn) return;
    const count = activeAdvancedFilterCount();
    const show = moreFiltersOpen || count > 0;
    wrap.hidden = !show;
    btn.setAttribute("aria-expanded", String(show));
    btn.classList.toggle("has-active", count > 0);
    btn.textContent = count > 0 ? t("更多筛选（{count}）", {count}) : t("更多筛选");
  }

  function render({keepWorkspaceControls = false, tabOnly = false} = {}) {
    if (!tabOnly) recordsDomDirty = dashboardDomDirty = true;
    applyFieldSettings();
    syncMoreFilters();
    const scoped = records.filter(record => !projectId || (record.project_id || "default") === projectId);
    const active = scoped.filter(record => !record.archived);
    const experiments = groupRecords(active).filter(group => !group.dataset);
    $("stat-total").textContent = experiments.length;
    $("stat-samples").textContent = experiments.reduce((count, group) => count + group.records.length, 0);
    $("stat-files").textContent = active.reduce((count, record) => count + record.files.length, 0);
    $("stat-pending").textContent = experiments.filter(group => missingConditions(group.records).length).length;
    $("nav-count").textContent = experiments.length;
    $("archive-count").textContent = scoped.length - active.length;
    $("breadcrumb-project").textContent = projectId ? projectLabel(projectId) : t("全部项目");
    const kind = $("filter-kind").value;
    const showDashboard = !loadError && !archived && !kind && dashboardTab === "overview";
    $("overview-view").hidden = workspaceView;
    $("experiment-workspace").hidden = !workspaceView;
    const pageTitle = workspaceView ? t("实验工作台") : archived ? t("已归档实验") : kind && kind !== "none" ? t("{kind} 数据", {kind: I18n.dataKind(kind, language)}) : t("实验管理");
    $("page-title").textContent = pageTitle;
    $("breadcrumb-current").textContent = pageTitle;
    document.title = `${t("实验数据目录")} · ${pageTitle}`;
    for (const [id, activeView] of [["active-view", !workspaceView && !archived && (!kind || kind === "none")], ["archived-view", !workspaceView && archived], ["experiment-view", workspaceView]]) {
      $(id).classList.toggle("active", activeView);
      $(id).setAttribute("aria-pressed", String(activeView));
    }
    const fileCounts = new Map();
    for (const record of active) for (const file of record.files) fileCounts.set(file.kind, (fileCounts.get(file.kind) || 0) + 1);
    $("category-nav").innerHTML = kinds.map(value => {
      const label = I18n.dataKind(value, language), current = !workspaceView && !archived && kind === value;
      const count = fileCounts.get(value) || 0;
      const icon = ({XRD: "#i-peaks", NMR: "#i-wave", TEM: "#i-scope", SEM: "#i-sem", DFT: "#i-cube", "其他": "#i-folder"})[value] || "#i-chart";
      return `<button class="nav-item ${current ? "active" : ""} ${count === 0 ? "is-zero" : ""}" ${["XRD", "NMR"].includes(value) ? `id="${value.toLowerCase()}-view"` : ""} data-kind-view="${escape(value)}" aria-pressed="${current}" title="${escape(label)}" aria-label="${escape(label)}"><svg class="icon" aria-hidden="true"><use href="${icon}"/></svg><span>${escape(label)}</span><b>${count}</b></button>`;
    }).join("");
    const f = filters();
    $("chart-filter").hidden = !chartCondition;
    if (chartCondition) $("chart-filter-label").textContent = chartCondition.field === "missing"
      ? (chartCondition.value ? t("缺少条件 · {field}", {field: t(conditionLabels[chartCondition.value] || chartCondition.value)}) :
        t(scoped.some(record => record.template) ? "缺少条件" : "缺少核心条件"))
      : `${[...$("dashboard-condition-field").options].find(option => option.value === chartCondition.field)?.textContent || chartCondition.field} · ${chartCondition.value === "" ? t("尚未记录") : chartCondition.value}`;
    // Only ranges whose controls are visible are validated.
    const invalid = (builtinEnabled(projectId, "temperature") && f.tempMin !== "" && f.tempMax !== "" && Number(f.tempMin) > Number(f.tempMax)) ||
      (builtinEnabled(projectId, "duration") && f.timeMin !== "" && f.timeMax !== "" && Number(f.timeMin) > Number(f.timeMax));
    $("filter-error").hidden = !invalid && !loadError;
    $("filter-error").textContent = loadError ? I18n.translateError(loadError, language) : invalid ? t("筛选范围的下限不能大于上限。") : "";
    visible = invalid ? [] : filterRecords(records, f);
    const ids = new Set(visible.map(record => record.id));
    selected = new Set([...selected].filter(id => ids.has(id)));
    const groups = groupRecords(visible), datasets = groups.filter(group => group.dataset).length;
    $("result-count").textContent = !loaded ? t(loadError ? "读取失败" : "正在读取实验记录…") : t("{count} 个实验 · {samples} 条样品 · {datasets} 个资料集", {count: groups.length - datasets, samples: visible.length - datasets, datasets});
    $("selection-count").textContent = selected.size ? t("已选择 {count} 条", {count: selected.size}) : "";
    document.querySelector(".list-bar")?.classList.toggle("has-selection", selected.size > 0);
    $("clear-selection").hidden = selected.size === 0;
    $("compare").disabled = selected.size < 2 || selected.size > 6;
    $("compare").title = t("对比最多 6 条样品；批量编辑最多 500 条。");
    $("bulk-edit").disabled = archived || !selected.size || records.some(record => selected.has(record.id) && isDatasetRecord(record));
    $("select-visible").disabled = archived || !visible.some(record => !isDatasetRecord(record));
    $("export-csv").disabled = !visible.length;
    const shareRecords = selected.size ? groupRecords(scoped.filter(record => Boolean(record.archived) === archived))
        .filter(group => !group.dataset && group.records.some(record => selected.has(record.id)))
        .flatMap(group => group.records) : [];
    setShareLink("share-selected", shareRecords);
    if (!workspaceView && !showDashboard && recordsDomDirty) {
      renderRecords(groups, scoped);
      recordsDomDirty = false;
    }
    $("empty-state").hidden = visible.length > 0 || !loaded;
    const noRecords = !scoped.some(record => Boolean(record.archived) === archived);
    $("empty-title").textContent = t(noRecords ? (archived ? "没有归档记录" : "还没有实验记录") : "没有符合条件的实验");
    $("empty-message").textContent = t(noRecords ? (archived ? "已归档记录会保留条件和附件，随时可以恢复。" : "从一条实验开始，逐步补全条件和表征数据。") : "试试调整筛选条件；未记录的数值不会匹配数值范围。");
    $("empty-new").hidden = archived || !noRecords;
    $("sync-state").textContent = loaded ? "● " + t("数据已从本机读取") : t(loadError ? "本地服务连接失败" : "读取中");
    renderDashboard(active, experiments, showDashboard);
    renderRecordsPatterns({showPanel: !workspaceView && !showDashboard});
    if (workspaceView) renderWorkspace(active, keepWorkspaceControls);
    else syncWorkspaceUploadTarget();
    syncRoute();
  }

  function renderRecords(groups, scoped) {
    const totals = new Map(groupRecords(scoped.filter(record => Boolean(record.archived) === archived)).map(group => [group.key, group.records.length]));
    $("records").innerHTML = groups.map(group => {
      if (group.dataset) return sampleRow(group.records[0], true);
      const open = expanded.has(group.key), files = group.records.flatMap(record => record.files);
      const count = group.records.length, total = totals.get(group.key);
      const countText = count === total ? t("{count} 条样品", {count}) : t("匹配 {count} / {total} 条样品", {count, total});
      const summary = field => {
        const values = [...new Set(group.records.map(record => field === "solvent" ? materialSummary(record) : conditionValue(record, field)))];
        return values.length === 1 ? display(values[0]) : `<span class="muted" title="${escape(values.map(value => value === "" ? t("尚未记录") : value).join(" / "))}">${t(values.includes("") ? "不同取值，含未记录" : "不同取值")}</span>`;
      };
      const panelId = `samples-${escape(group.records[0].id)}`;
      const addButton = `<button class="quiet" data-add-sample="${escape(group.number)}" data-project="${escape(group.projectId)}" ${archived ? "disabled" : ""} aria-label="${escape(t("为 {sample} 添加样品", {sample: group.number}))}"><svg class="icon" aria-hidden="true"><use href="#i-plus"/></svg>${t("添加样品")}</button>`;
      const statuses = [...new Set(group.records.map(record => record.status))].map(statusTag).join("");
      const groupPlotBtn = files.length ? `<button type="button" class="quiet row-pattern-btn" data-open-pattern-group="${escape(group.key)}" title="${escape(t("查看数据图"))}" aria-label="${escape(t("查看数据图") + " · " + group.number)}"><svg class="icon" aria-hidden="true"><use href="#i-peaks"/></svg><span>${escape(t("看图"))}</span></button>` : "";
      return `<tr class="experiment-group ${open ? "is-expanded" : ""}" data-experiment="${escape(group.number)}" data-project="${escape(group.projectId)}">
        <td class="check-cell"><button class="group-toggle" data-expand="${escape(group.key)}" aria-expanded="${open}" ${open ? `aria-controls="${panelId}"` : ""} aria-label="${escape(t(open ? "收起 {sample}" : "展开 {sample}", {sample: group.number}))}"><svg class="icon" aria-hidden="true"><use href="#i-chevron"/></svg></button></td>
        <td><button class="sample-link" data-expand="${escape(group.key)}" aria-expanded="${open}" ${open ? `aria-controls="${panelId}"` : ""}>${escape(group.number)}</button><span class="subline">${escape(countText)}${!projectId ? " · " + escape(projectLabel(group.projectId)) : ""}</span></td>
        <td class="group-value col-precursor">${groupCell(group, "precursor", summary)}</td><td class="numeric col-temperature">${groupCell(group, "temperature", summary)}</td><td class="numeric col-duration">${groupCell(group, "duration", summary)}</td>
        <td class="group-value col-materials">${groupCell(group, "solvent", summary)}</td>
        <td class="file-types">${files.length ? fileTags(files) : `<span class="muted">${t("未关联")}</span>`}<span class="subline">${escape(t("{count} 个附件", {count: files.length}))}${groupPlotBtn}</span></td><td class="status-cell">${statuses}</td>
        <td>${open ? "" : addButton}</td></tr>` +
        (open ? `<tr class="expansion-row"><td colspan="9"><section class="sample-panel" id="${panelId}" aria-label="${escape(group.number + " · " + t("样品与数据"))}">
          <div class="sample-panel-header"><div><h3>${t("样品与数据")}</h3><span>${escape(countText)}<span class="panel-separator">/</span>${escape(t("{count} 个附件", {count: files.length}))}</span></div>${addButton}</div>
          <table class="sample-table"><thead><tr><th class="check-cell"><span class="sr-only">${t("选择实验")}</span></th><th>${t("样品 / 系列")}</th><th>${t("条件摘要")}</th><th>${t("数据附件")}</th><th>${t("记录状态")}</th><th><span class="sr-only">${t("打开详情")}</span></th></tr></thead><tbody>${group.records.map(record => sampleRow(record)).join("")}</tbody></table>
          </section></td></tr>` : "");
    }).join("");
  }

  function renderDashboard(active, experiments, show) {
    $("dashboard-panels").hidden = !show;
    $("dashboard-aside").hidden = !show;
    $("records-panel").hidden = show;
    $("dashboard-layout").classList.toggle("show-records", !show);
    for (const [id, pressed] of [["dashboard-overview-tab", show], ["dashboard-records-tab", !show]]) {
      $(id).setAttribute("aria-pressed", String(pressed));
      $(id).classList.toggle("active", pressed);
    }
    if (!show || workspaceView || !dashboardDomDirty) return;
    dashboardDomDirty = false;
    const samples = experiments.flatMap(group => group.records), field = $("dashboard-condition-field").value;
    const conditions = new Map();
    for (const group of field ? experiments : []) for (const record of group.records) {
      if (BUILTIN_OF[field] && !builtinEnabled(record.project_id, field)) continue;
      const members = conditionMembers(record, field);
      for (const value of members.length ? members : [""]) {
        if (!conditions.has(value)) conditions.set(value, new Map());
        conditions.get(value).set(group.key, group);
      }
    }
    $("dashboard-condition-column").textContent = $("dashboard-condition-field").selectedOptions[0]?.textContent || t("条件");
    const keyInfo = field.startsWith("key:") ? findKeyField(projectId, field) : null;
    const numeric = field === "temperature" || field === "duration" || keyInfo?.type === "number";
    const expandedConditions = new Set([...$("dashboard-condition-rows").querySelectorAll("details[open]")].map(details => details.dataset.conditionMore));
    $("dashboard-condition-rows").innerHTML = [...conditions].sort(([a], [b]) => Number(a === "") - Number(b === "") || (numeric ? Number(a) - Number(b) : compareConditionValues(a, b, language === "en" ? "en" : "zh-CN"))).map(([value, groups]) => {
      const unit = field === "temperature" ? " °C" : field === "duration" ? " min" : keyInfo?.type === "number" && keyInfo.unit && !Number.isNaN(Number(value)) ? " " + keyInfo.unit : "";
      const label = value === "" ? t("尚未记录") : value + unit;
      const links = [...groups.values()].map(group => `<button class="condition-experiment" data-condition-experiment="${escape(group.key)}" aria-label="${escape(t("打开实验 {sample}", {sample: group.number}) + (!projectId ? " · " + projectLabel(group.projectId) : ""))}">${escape(group.number)}${!projectId ? `<small>${escape(projectLabel(group.projectId))}</small>` : ""}</button>`);
      const moreKey = JSON.stringify([projectId, field, value]);
      const hasFiles = [...groups.values()].some(group => group.records.some(record => record.files.length > 0));
      const patternBtn = hasFiles ? `<button type="button" class="quiet condition-pattern-btn" data-condition-patterns="${escape(value)}" title="${escape(t("直接查看此条件的数据图"))}" aria-label="${escape(t("直接查看此条件的数据图") + " · " + label)}"><svg class="icon" aria-hidden="true"><use href="#i-peaks"/></svg></button>` : "";
      return `<tr><th scope="row"><div class="condition-row-cell"><button class="condition-filter ${value === "" ? "muted" : ""}" data-condition-value="${escape(value)}" aria-label="${escape(t("查看此条件下的实验") + " · " + label)}">${escape(label)}</button>${patternBtn}</div></th><td class="condition-count">${groups.size}</td><td><div class="condition-experiments">${links.slice(0, 8).join("")}</div>${links.length > 8 ? `<details class="condition-more" data-condition-more="${escape(moreKey)}" ${expandedConditions.has(moreKey) ? "open" : ""}><summary>${t("更多实验")}</summary><div class="condition-experiments">${links.slice(8).join("")}</div></details>` : ""}</td></tr>`;
    }).join("") || `<tr><td colspan="3" class="condition-empty">${t(loaded ? "还没有实验记录" : "正在读取实验记录…")}</td></tr>`;
    const statuses = ["待补全", "已记录", "待表征", "已完成"].map(label => ({label, count: samples.filter(record => record.status === label).length}));
    let offset = 0;
    const segments = statuses.map(({count}, index) => {
      const length = samples.length ? count / samples.length * 100 : 0;
      const circle = `<circle cx="75" cy="75" r="54" pathLength="100" fill="none" stroke-width="18" stroke-dasharray="${length} ${100 - length}" stroke-dashoffset="${-offset}" transform="rotate(-90 75 75)" class="chart-stroke-${index}"/>`;
      offset += length;
      return count ? circle : "";
    }).join("");
    $("dashboard-status").innerHTML = `<svg viewBox="0 0 150 150" role="img" aria-label="${escape(t("样品状态"))}"><circle cx="75" cy="75" r="54" fill="none" stroke="var(--border)" stroke-width="18"/>${segments}<text x="75" y="74" text-anchor="middle" class="donut-number">${samples.length}</text><text x="75" y="94" text-anchor="middle" class="donut-label">${t("样品记录")}</text></svg><div class="chart-legend">${statuses.map(({label, count}, i) => `<div><span class="legend-dot chart-bg-${i}"></span><span>${t(label)}</span><b>${count}</b></div>`).join("")}</div>`;
    $("dashboard-recent").innerHTML = [...active].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 6).map(record => `<button class="recent-record" data-dashboard-open="${escape(record.id)}"><span class="recent-icon"><svg class="icon" aria-hidden="true"><use href="#i-flask"/></svg></span><span><strong>${escape(canonicalExperimentNo(recordLabel(record, "sample_id"), record.project_id))}</strong><small>${escape(new Date(record.updated_at).toLocaleDateString(language === "en" ? "en-US" : "zh-CN"))} · ${t("{count} 个附件", {count: record.files.length})}</small></span></button>`).join("") || `<p class="field-help">${t("还没有实验记录")}</p>`;
    const incomplete = experiments.filter(group => missingConditions(group.records).length);
    $("dashboard-pending").textContent = t(samples.some(record => record.template) ?
      "{count} / {total} 个实验缺少条件。" : "{count} / {total} 个实验缺少核心条件（前驱体、温度、时间、溶剂 / 配体）。",
      {count: incomplete.length, total: experiments.length});
    $("dashboard-missing").innerHTML = missingConditions(samples).map(field => ({field, count: incomplete.filter(group => missingConditions(group.records).includes(field)).length}))
      .filter(({count}) => count).sort((a, b) => b.count - a.count)
      .map(({field, count}) => `<button class="quiet" data-missing-field="${escape(field)}">${escape(t("缺{field}", {field: t(conditionLabels[field] || field)}))}<b>${count}</b></button>`).join("");
    $("dashboard-show-pending").disabled = incomplete.length === 0;
  }

  function currentWorkspaceGroup() {
    return workspaceGroups.find(group => group.key === workspaceKey);
  }

  function workspaceRecords() {
    return (currentWorkspaceGroup()?.records || []).filter(record => !workspaceSample || record.id === workspaceSample);
  }

  function currentSingleWorkspaceSample() {
    if (!workspaceView) return null;
    const chosen = workspaceRecords();
    return chosen.length === 1 && !chosen[0].archived ? chosen[0] : null;
  }

  function syncWorkspaceUploadTarget() {
    const activeSampleId = currentSingleWorkspaceSample()?.id || "";
    const scope = workspaceView ? JSON.stringify([projectId, workspaceKey, workspaceSample, activeSampleId]) : "";
    if (scope === workspaceUploadScope) return;
    workspaceUploadScope = scope;
    clearWorkspaceUploadQueue();
  }

  function renderWorkspace(active, keepWorkspaceControls) {
    const query = $("experiment-search").value.trim().toLocaleLowerCase();
    workspaceGroups = groupRecords(active).filter(group => !group.dataset &&
      (!$("workspace-status-filter").value || group.records.some(record => record.status === $("workspace-status-filter").value)) &&
      (!query || [group.number, ...group.records.map(record => record.sample_id)].some(value => value.toLocaleLowerCase().includes(query))));
    if ($("experiment-order").value === "desc") workspaceGroups.reverse();
    if (!currentWorkspaceGroup()) {
      routeReplace = true;
      workspaceKey = workspaceGroups[0]?.key || "";
      workspaceSample = "";
      workspaceFile = "";
    }
    if (!currentWorkspaceGroup()?.records.some(record => record.id === workspaceSample)) workspaceSample = "";
    syncWorkspaceUploadTarget();
    $("workspace-count").textContent = t("{count} 个实验", {count: workspaceGroups.length});
    const scrollTop = $("experiment-list").scrollTop;
    // Compact one-line index: number + sample count; details move to the tooltip, notebook headers aid scanning.
    let lastBook = null;
    $("experiment-list").innerHTML = workspaceGroups.map(group => {
      const book = /^([A-Za-z]+-[IVX]+)-\d/i.exec(group.number)?.[1].toUpperCase() || t("其他编号");
      const header = book !== lastBook ? `<p class="index-group" aria-hidden="true">${escape(book)}</p>` : "";
      lastBook = book;
      const files = group.records.reduce((sum, record) => sum + record.files.length, 0);
      const statuses = [...new Set(group.records.map(record => record.status))];
      const details = `${t("{count} 条样品", {count: group.records.length})} · ${files} ${t("文件")} · ${statuses.map(value => t(value)).join(" / ")}${!projectId ? " · " + projectLabel(group.projectId) : ""}`;
      const flags = statuses.length === 1 && statuses[0] !== "待补全"
        ? statusTag(statuses[0])
        : statuses.map(value => `<span class="index-status-dot ${statusClass(value)}" title="${escape(t(value))}"></span>`).join("");
      return header + `<button class="experiment-index-item ${group.key === workspaceKey ? "active" : ""}" data-workspace-key="${escape(group.key)}" aria-current="${group.key === workspaceKey ? "true" : "false"}" title="${escape(group.number + " · " + details)}" aria-label="${escape(group.number + " · " + details)}"><strong>${escape(group.number)}</strong>${flags ? `<span class="index-statuses">${flags}</span>` : ""}${!projectId ? `<small>${escape(projectLabel(group.projectId))}</small>` : ""}<span class="index-count">${group.records.length}</span></button>`;
    }).join("");
    const activeItem = $("experiment-list").querySelector(".experiment-index-item.active");
    if (activeItem && listScrolledTo !== workspaceKey) {
      listScrolledTo = workspaceKey;
      const list = $("experiment-list");
      if (activeItem.offsetTop < scrollTop || activeItem.offsetTop + activeItem.offsetHeight > scrollTop + list.clientHeight) list.scrollTop = Math.max(0, activeItem.offsetTop - list.clientHeight / 3);
      else list.scrollTop = scrollTop;
    } else $("experiment-list").scrollTop = scrollTop;
    const group = currentWorkspaceGroup();
    $("workspace-empty").hidden = Boolean(group);
    $("workspace-detail").hidden = !group;
    $("workspace-empty-title").textContent = t(!loaded ? (loadError ? "读取失败" : "正在读取实验记录…") : "没有符合条件的实验");
    $("workspace-empty-message").textContent = loadError ? I18n.translateError(loadError, language) : t("选择其他项目、调整搜索或新建实验。资料集仍在实验管理中。");
    if (!group) { previewVersion++; return; }
    $("workspace-experiment-title").textContent = group.number;
    setShareLink("share-workspace", group.records);
    const missing = missingConditions(group.records);
    $("workspace-experiment-meta").textContent = `${projectLabel(group.projectId)} · ${t("{count} 条样品", {count: group.records.length})} · ${[...new Set(group.records.map(record => record.status))].map(value => t(value)).join(" / ")}` +
      (missing.length ? ` · ${t("缺：{fields}", {fields: missing.map(field => t(conditionLabels[field] || field)).join(language === "en" ? ", " : "、")})}` : "");
    $("workspace-sample").innerHTML = `<option value="">${t("全部样品")}</option>` + group.records.map(record => `<option value="${escape(record.id)}">${escape(recordLabel(record, "sample_id"))}</option>`).join("");
    $("workspace-sample").value = workspaceSample;
    $("workspace-open-record").disabled = !workspaceSample && group.records.length > 1;
    $("workspace-edit-record").disabled = $("workspace-open-record").disabled;
    $("workspace-edit-results").disabled = $("workspace-open-record").disabled;
    $("workspace-edit-results").classList.toggle("is-hidden-multi", $("workspace-open-record").disabled);
    $("workspace-edit-help").hidden = !$("workspace-edit-record").disabled;
    const chosen = workspaceRecords();
    const statusScope = chosen.map(record => `${record.id}:${record.revision}`).join("|");
    if ($("workspace-status").dataset.scope !== statusScope) {
      if (!keepWorkspaceControls) $("workspace-status").value = chosen.every(record => record.status === chosen[0].status) ? chosen[0].status : "";
      $("workspace-status").dataset.scope = statusScope;
      $("workspace-status-error").hidden = true;
    }
    syncWorkspaceStatus();
    const workspaceProject = chosen[0]?.project_id || projectId;
    const fields = [["前驱体", "precursor"], ["温度 / °C", "temperature"], ["反应 / 取样时间 · min", "duration"], ["溶剂 / 配体", "solvent"], ["实验日期", "experiment_date"]]
      .filter(([, key]) => !BUILTIN_OF[key] || builtinEnabled(workspaceProject, key));
    const formatWorkspaceValues = values => values.length <= 1
      ? values.map(value => value === "" ? `<span class="muted">${t("尚未记录")}</span>` : escape(value)).join("")
      : `<div class="cond-val-chips">${values.map(value => value === "" ? `<span class="cond-val-chip muted">${t("尚未记录")}</span>` : `<span class="cond-val-chip">${escape(value)}</span>`).join('<span class="sr-only"> / </span>')}</div>`;
    const keyRows = keyFieldsOf(workspaceProject).map(info => {
      const values = [...new Set(chosen.map(record => keyFieldText(keyFieldValue(record, info))))];
      return `<div class="key-field-row"><dt>${escape(info.label)}</dt><dd>${formatWorkspaceValues(values)}</dd></div>`;
    }).join("");
    $("workspace-conditions").innerHTML = keyRows + fields.map(([label, key]) => {
      const values = [...new Set(chosen.map(record => key === "solvent" ? materialSummary(record) : conditionValue(record, key)))];
      const raw = key === "precursor" ? [...new Set(chosen.map(record => record.precursor).filter(Boolean))].filter(value => !values.includes(value)) : [];
      return `<div><dt>${escape(BUILTIN_OF[key] ? builtinCaption(workspaceProject, key, language) : t(label))}</dt><dd ${raw.length ? `title="${escape(t("原始记录：") + raw.join(" / "))}"` : ""}>${formatWorkspaceValues(values)}</dd></div>`;
    }).join("") + (chosen.length === 1 ? chosen[0].extra_conditions.map(item => `<div><dt>${escape(item.name)}</dt><dd>${display(item.value)} ${escape(item.unit)}</dd></div>`).join("") + templateValuesHtml(chosen[0], "condition") : "");
    $("workspace-lineage").innerHTML = chosen.length === 1 ? lineageHtml(chosen[0]) : "";
    renderWorkspaceData(keepWorkspaceControls);
  }

  const isToolboxFile = file => Boolean(file && /^(xrd|tem|sem|uv-?vis|nmr)$/i.test(String(file.kind || "").trim()));

  function syncWorkspaceUploadSection(chosen) {
    const section = $("workspace-upload-section");
    if (!section) return;
    const singleActive = chosen.length === 1 && !chosen[0].archived;
    $("workspace-upload-box").hidden = !singleActive;
    $("workspace-upload-hint").hidden = !singleActive;
    $("workspace-upload-multi-hint").hidden = singleActive || Boolean(chosen[0]?.archived);
    section.hidden = Boolean(chosen.length === 1 && chosen[0].archived);
    if (singleActive && !workspaceUploadKindTouched && !workspacePendingFiles().length) {
      $("workspace-upload-kind").value = workspaceDefaultUploadKind();
    }
    updateWorkspaceFileLabel();
  }

  function renderWorkspaceData(keepPlot = false) {
    const chosen = workspaceRecords();
    const opened = new Set([...$("workspace-result-content").querySelectorAll("details[open]")].map(item => item.dataset.resultSample));
    $("workspace-result-content").innerHTML = chosen.map(record => `<details class="sample-result-card" data-result-sample="${escape(record.id)}" ${chosen.length === 1 || opened.has(record.id) ? "open" : ""}><summary><strong>${escape(recordLabel(record, "sample_id"))}</strong><span>${escape(resultSummary(record).phases.join(" / "))}</span><span class="muted">${escape(resultConfirmation(record, language))}</span></summary><div class="result-card-body">${resultHtml(record)}${chosen.length > 1 ? `<button class="quiet" data-edit-result="${escape(record.id)}">${t("编辑结果")}</button>` : ""}</div></details>`).join("");
    const files = chosen.flatMap(record => record.files.map(file => ({...file, sample: recordLabel(record, "sample_id")})));
    if (workspaceKind && !kinds.includes(workspaceKind)) workspaceKind = "";
    const presentKinds = kinds.filter(kind => files.some(file => file.kind === kind) || kind === workspaceKind);
    $("workspace-kinds").innerHTML = ["", ...presentKinds].map(kind => `<button data-workspace-kind="${escape(kind)}" aria-pressed="${workspaceKind === kind}" class="${workspaceKind === kind ? "active" : ""}">${kind ? kindText(kind) : t("总览")}<span>${files.filter(file => !kind || file.kind === kind).length}</span></button>`).join("");
    const filtered = files.filter(file => !workspaceKind || file.kind === workspaceKind);
    $("workspace-file-count").textContent = t("{count} 个附件", {count: filtered.length});
    if (!filtered.some(file => file.id === workspaceFile)) workspaceFile = (filtered.find(file => PREVIEWABLE_RE.test(file.name)) || filtered[0])?.id || "";
    $("workspace-file").innerHTML = filtered.map(file => `<option value="${escape(file.id)}">${escape(file.name)} · ${escape(file.sample)}</option>`).join("") || `<option value="">${t("尚未关联数据文件。")}</option>`;
    $("workspace-file").value = workspaceFile;
    $("workspace-file").disabled = !filtered.length;
    const file = filtered.find(file => file.id === workspaceFile);
    $("workspace-download").hidden = !file;
    if (file) $("workspace-download").href = `api/files/${encodeURIComponent(file.id)}`; else $("workspace-download").removeAttribute("href");
    $("workspace-open-external").hidden = !(desktopInfo?.desktop && file);
    $("workspace-open-toolbox").hidden = !(desktopInfo?.has_lab_plot_toolbox && isToolboxFile(file));
    $("workspace-file-meta").textContent = file ? `${file.sample} · ${sizeText(file.size)}${file.source ? " · " + t("来源副本：") + file.source : ""}` : "";
    syncWorkspaceUploadSection(chosen);
    $("workspace-notes").innerHTML = chosen.map(record => {
      const translated = recordLabel(record, "notes");
      return `<details class="workspace-note" ${chosen.length === 1 ? "open" : ""}><summary>${escape(recordLabel(record, "sample_id"))} ${statusTag(record.status)}</summary><div class="notes">${escape(translated || t("尚未填写备注。"))}</div>${translated !== record.notes ? `<details class="notes-original"><summary>${t("查看原文")}</summary><div class="notes">${escape(record.notes)}</div></details>` : ""}</details>`;
    }).join("");
    workspaceCsvFiles = filtered.filter(item => TEXT_SPECTRUM_RE.test(item.name));
    renderPreviewPhases();
    if (!keepPlot || file?.id !== previewFile?.id) renderPreview(file);
  }

  async function previewData(id, axes = null) {
    const cacheKey = axes ? `${id}|${axes.x},${axes.y}` : id;
    if (previewCache.has(cacheKey)) return previewCache.get(cacheKey);
    const query = axes ? `?x=${encodeURIComponent(axes.x)}&y=${encodeURIComponent(axes.y)}` : "";
    const data = await api(`api/files/${encodeURIComponent(id)}/preview${query}`);
    previewCache.set(cacheKey, data);
    if (previewCache.size > 24) previewCache.delete(previewCache.keys().next().value);
    return data;
  }

  // Overlay selection: color slot follows the file, so unchecking one never repaints the others.
  function syncOverlaySelection(file) {
    const scope = `${workspaceKey}|${workspaceSample}|${workspaceKind}`;
    const ids = new Set(workspaceCsvFiles.map(item => item.id));
    if (overlayScope !== scope) {
      overlayScope = scope;
      overlaySlots = new Map();
      const sameKind = workspaceCsvFiles.filter(item => item.kind === file.kind);
      const ordered = [file, ...sameKind.filter(item => item.id !== file.id)].slice(0, OVERLAY_MAX);
      ordered.sort((a, b) => workspaceCsvFiles.indexOf(a) - workspaceCsvFiles.indexOf(b));
      ordered.forEach((item, index) => overlaySlots.set(item.id, index));
    }
    for (const id of [...overlaySlots.keys()]) if (!ids.has(id)) overlaySlots.delete(id);
  }

  function toggleOverlayFile(id, checked) {
    if (!checked) { overlaySlots.delete(id); return; }
    if (overlaySlots.size >= OVERLAY_MAX || overlaySlots.has(id)) return;
    const used = new Set(overlaySlots.values());
    let slot = 0;
    while (used.has(slot)) slot++;
    overlaySlots.set(id, slot);
  }

  function axisName(label, axis) {
    const value = String(label || "").trim();
    if (axis === "x" && /^(?:2[-_ ]?theta|two[-_ ]?theta|2\s*θ)(?:\s*(?:°|\((?:°|deg(?:rees?)?)\)))?$/i.test(value)) return "2θ (°)";
    if (axis === "y" && /^(yobs|y_obs|intensity|counts?|int)$/i.test(value)) return t("强度 (a.u.)");
    return value || t(axis === "x" ? "第一列" : "第二列");
  }

  function hasBraggAngle(file, data) {
    const label = String(data.labels?.[0] || "").trim();
    if (axisName(label, "x") === "2θ (°)") return true;
    if (file.kind !== "XRD" || /^q\b|\brad(?:ian)?s?\b|\bcm\s*\^?\s*[-−]\s*1\b/i.test(label)) return false;
    return !label || /theta|2\s*θ|\bangle\b|deg|°/i.test(label);
  }

  const plotNumber = plotFormatNumber;

  function plotSvg(series, {stack = false, normalize = false, background = false, xLabel = "", yLabel = "", bragg = false, container = $("workspace-preview"), scatter = false, xRange = null} = {}) {
    // Size the coordinate system to the real container so 11px text stays 11px on narrow screens.
    const VW = Math.max(320, Math.min(1100, Math.round((container.clientWidth || 806) - 26)));
    const prepared = prepareSeries(series, {stack});
    const dataXmin = prepared.xmin, dataXmax = prepared.xmax;
    let xmin = dataXmin, xmax = dataXmax, ymin = prepared.ymin, ymax = prepared.ymax, zoomed = false;
    if (!scatter && xRange && Number.isFinite(xRange.min) && Number.isFinite(xRange.max) && xRange.max > xRange.min) {
      const zMin = Math.max(dataXmin, xRange.min), zMax = Math.min(dataXmax, xRange.max);
      if (zMax > zMin && (zMin > dataXmin || zMax < dataXmax)) {
        xmin = zMin; xmax = zMax; zoomed = true;
        if (!stack) {
          let vMin = Infinity, vMax = -Infinity;
          for (const line of prepared.lines) {
            for (const [x, y] of line.points) {
              if (x >= xmin && x <= xmax) {
                const vy = y + line.offset;
                if (vy < vMin) vMin = vy;
                if (vy > vMax) vMax = vy;
              }
            }
          }
          if (Number.isFinite(vMin) && Number.isFinite(vMax)) { ymin = vMin; ymax = vMax; }
        }
      }
    }
    const width = xmax - xmin || 1, height = ymax - ymin || 1;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return {html: `<p>${t("数值范围过大，请下载查看。")}</p>`, state: null};
    const L = 64, R = VW - 30, T = 26, B = 266, VH = 316;
    const sx = value => L + (xmin === xmax ? 0.5 : (value - xmin) / width) * (R - L);
    const sy = value => B - (ymin === ymax ? 0.5 : (value - ymin) / height) * (B - T);
    const yTicks = stack ? [] : niceTicks(ymin, ymax, 4);
    const xTicks = niceTicks(xmin, xmax, Math.max(3, Math.round((R - L) / 70)));
    const grid = yTicks.map(value => `<line x1="${L}" x2="${R}" y1="${sy(value).toFixed(1)}" y2="${sy(value).toFixed(1)}"/><text x="${L - 8}" y="${(sy(value) + 4).toFixed(1)}" text-anchor="end">${plotNumber(value)}</text>`).join("") +
      xTicks.map(value => `<text x="${sx(value).toFixed(1)}" y="${B + 20}" text-anchor="middle">${plotNumber(value)}</text>`).join("");
    const maxBuckets = Math.max(120, Math.round(R - L));
    const activeRange = zoomed ? {min: xmin, max: xmax} : null;
    const renderedLines = scatter ? [] : prepared.lines.map(line => ({
      line,
      points: decimatePolylinePoints(line.points, maxBuckets, activeRange)
    }));
    const lines = scatter ? series.flatMap(line => line.points.map(([x, y]) => `<circle class="series-fill-0" cx="${sx(x).toFixed(1)}" cy="${sy(y).toFixed(1)}" r="5" aria-label="${escape(line.label)}"><title>${escape(line.label)} · ${plotNumber(x)}, ${plotNumber(y)}</title></circle>`)).join("") :
      renderedLines.map(({line, points}) => `<polyline ${series.length > 1 ? `class="series-${line.slot}"` : ""} points="${points.map(([x, y]) => `${sx(x).toFixed(1)},${sy(y + line.offset).toFixed(1)}`).join(" ")}"/>`).join("");
    const labels = stack && series.length > 1 ? prepared.lines.map(line => `<text class="series-label" x="${R - 4}" y="${(sy(line.low + line.offset) - 6).toFixed(1)}" text-anchor="end">${escape(line.label)}</text>`).join("") : "";
    const notes = [background && t("扣背底"), normalize && t("已归一化"), stack && t("堆叠偏移")].filter(Boolean);
    const yTitle = notes.length ? yLabel + (language === "en" ? ` (${notes.join(", ")})` : `（${notes.join("，")}）`) : yLabel;
    const isRecordsContainer = container === $("records-pattern-plot");
    const multiple = series.length > 1, interactive = container === $("workspace-preview") || isRecordsContainer;
    const shortcutsId = isRecordsContainer ? "records-plot-shortcuts" : "plot-shortcuts";
    const clipId = `plot-clip-${++plotClipSeq}`;
    const keyboard = interactive ? `tabindex="0" aria-describedby="${shortcutsId}"` : "";
    const brush = interactive && !scatter ? `<rect class="plot-brush" x="${L}" y="${T}" width="0" height="${B - T}" hidden/>` : "";
    const hover = interactive ? `<g class="plot-hover" hidden><line class="plot-cursor" y1="${T}" y2="${B}"/>${prepared.lines.map(line => `<circle class="plot-dot ${multiple ? `series-fill-${line.slot}` : ""}" r="4"/>`).join("")}</g>` : "";
    const html = `<svg class="csv-plot${interactive && !scatter ? " is-zoomable" : ""}" viewBox="0 0 ${VW} ${VH}" ${keyboard} role="img" aria-label="${escape(t("曲线预览"))}"><title>${escape(t("曲线预览"))}</title><defs><clipPath id="${clipId}"><rect x="${L}" y="${T}" width="${R - L}" height="${B - T}"/></clipPath></defs><g class="plot-axis">${grid}<line class="plot-baseline" x1="${L}" x2="${R}" y1="${B}" y2="${B}"/><text x="${L}" y="16">${escape(yTitle)}</text><text x="${(L + R) / 2}" y="310" text-anchor="middle">${escape(xLabel)}</text></g><g clip-path="url(#${clipId})">${lines}</g>${labels}${brush}${hover}</svg>` +
      (interactive ? `<div class="plot-tooltip" hidden></div><span class="sr-only" id="${shortcutsId}">${escape(t("在图上横向拖动可放大区间，双击重置。使用左右方向键逐点查看，按住 Shift 每次移动 10 点，按 Esc 隐藏读数。"))}</span>` : "");
    return {html, state: {prepared, renderedLines, sx, sy, L, R, T, B, VW, VH, xmin, xmax, ymin, ymax, dataXmin, dataXmax, zoomed, stack, xTicks, yTicks, xLabel, yTitle, bragg, multiple, processed: background || normalize, activePointIndex: -1, readout: null}};
  }

  function drawPlotHover(svg, x, pointIndex = null) {
    const state = activePlot, panel = svg.parentElement;
    const hover = svg.querySelector(".plot-hover"), dots = hover.querySelectorAll(".plot-dot");
    const tip = panel.querySelector(".plot-tooltip");
    const rows = state.prepared.lines.map((line, index) => {
      const tol = (line.maxX - line.minX) * 0.005;
      const outside = x < line.minX - tol || x > line.maxX + tol;
      const dot = dots[index];
      if (outside) { dot.toggleAttribute("hidden", true); return {line}; }
      const at = index === 0 && pointIndex !== null ? pointIndex : nearestIndex(line.points, x, line.order);
      const [px, py] = line.points[at];
      const viewTol = (state.xmax - state.xmin) * 0.005;
      const outOfView = state.zoomed && (px < state.xmin - viewTol || px > state.xmax + viewTol);
      dot.toggleAttribute("hidden", outOfView);
      if (index === 0) state.activePointIndex = at;
      if (!outOfView) {
        dot.setAttribute("cx", state.sx(px).toFixed(1));
        dot.setAttribute("cy", Math.max(state.T, Math.min(state.B, state.sy(py + line.offset))).toFixed(1));
      }
      return {line, x: px, value: py, y: line.raw[at]?.[1] ?? py};
    });
    const first = rows[0];
    const cursorX = first.x !== undefined && rows.every(row => row.x === undefined || row.x === first.x) ? first.x : x;
    const cursor = hover.querySelector(".plot-cursor"), cx = Math.max(state.L, Math.min(state.R, state.sx(cursorX)));
    cursor.setAttribute("x1", cx.toFixed(1)); cursor.setAttribute("x2", cx.toFixed(1));
    hover.removeAttribute("hidden");
    const spacing = px => state.bragg && plotWavelength && px > 0 && px < 180
      ? ` · d = ${(Number(plotWavelength) / (2 * Math.sin(px * Math.PI / 360))).toFixed(4)} Å` : "";
    tip.innerHTML = `<strong>${escape(state.xLabel)} ${plotNumber(cursorX)}${state.multiple ? "" : spacing(first.x)}</strong>` + rows.slice().reverse().map(({line, x, y, value}) => {
      const name = state.multiple ? `<i class="series-swatch series-bg-${line.slot}"></i>${escape(line.label)}` : "";
      if (x === undefined) return `<span>${name}<b>—</b><small>${escape(t("超出范围"))}</small></span>`;
      const position = state.multiple ? `<small>x = ${plotNumber(x)}${spacing(x)}</small>` : "";
      return `<span>${name}${position}<b>${plotNumber(state.processed ? value : y)}</b>${state.processed ? `<small>${t("原始")} ${plotNumber(y)}</small>` : ""}</span>`;
    }).join("");
    state.readout = {x, pointIndex};
    tip.hidden = false;
    const rect = svg.getBoundingClientRect(), panelRect = panel.getBoundingClientRect();
    const left = rect.left - panelRect.left + cx * rect.width / state.VW;
    const rawY = first.value === undefined ? state.T : Math.max(state.T, Math.min(state.B, state.sy(first.value + first.line.offset)));
    const top = rect.top - panelRect.top + rawY * rect.height / state.VH;
    const tipW = tip.offsetWidth || 0, tipH = tip.offsetHeight || 0;
    const desiredLeft = left + 14 + tipW > panelRect.width - 4 && left - tipW - 14 >= 4
      ? left - tipW - 14
      : Math.max(4, Math.min(left + 14, panelRect.width - tipW - 4));
    const desiredTop = top - tipH - 10 < 4 && top + 14 + tipH <= panelRect.height - 4
      ? top + 14
      : Math.max(4, top - tipH - 10);
    tooltipStyle?.setProperty("left", `${desiredLeft}px`);
    tooltipStyle?.setProperty("top", `${desiredTop}px`);
  }

  function hidePlotHover() {
    if (activePlot) activePlot.readout = null;
    $("workspace-preview").querySelector(".plot-hover")?.setAttribute("hidden", "");
    const tip = $("workspace-preview").querySelector(".plot-tooltip");
    if (tip) tip.hidden = true;
  }

  function showPlotHover(event) {
    const svg = event.target.closest?.(".csv-plot"), state = activePlot;
    if (!svg || !state) return;
    const rect = svg.getBoundingClientRect();
    const vx = (event.clientX - rect.left) / rect.width * state.VW;
    if (!rect.width || vx < state.L || vx > state.R) return hidePlotHover();
    drawPlotHover(svg, state.xmin + (vx - state.L) / (state.R - state.L) * (state.xmax - state.xmin));
  }

  function activePlotExportSpec() {
    if (!activePlot || !previewFile) return null;
    const group = currentWorkspaceGroup();
    const title = activePlot.multiple
      ? `${group?.number || previewFile.sample || ""} · ${t("叠加对比")}`
      : `${previewFile.sample || group?.number || ""} · ${previewFile.name}`;
    const subtitle = activePlot.zoomed
      ? t("显示区间 {min}–{max}", {min: plotNumber(activePlot.xmin), max: plotNumber(activePlot.xmax)})
      : "";
    const svgText = buildStandalonePlotSvg(activePlot, {title, subtitle});
    if (!svgText) return null;
    const stem = activePlot.multiple
      ? sanitizeExportFilename(`${group?.number || previewFile.sample || "spectrum"}_overlay`)
      : sanitizeExportFilename(`${previewFile.sample ? previewFile.sample + "_" : ""}${previewFile.name.replace(/\.[^.]+$/, "")}`);
    return {svgText, stem};
  }

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    const timer = setTimeout(() => URL.revokeObjectURL(url), 60000);
    timer?.unref?.();
  }

  function exportPlotSvg() {
    const spec = activePlotExportSpec();
    if (!spec) return;
    triggerBlobDownload(new Blob([spec.svgText], {type: "image/svg+xml;charset=utf-8"}), `${spec.stem}.svg`);
    toast(t("已导出 SVG 谱图。"));
  }

  function exportPlotPng() {
    const spec = activePlotExportSpec();
    if (!spec) return;
    const wMatch = spec.svgText.match(/\bwidth="(\d+(?:\.\d+)?)"/);
    const hMatch = spec.svgText.match(/\bheight="(\d+(?:\.\d+)?)"/);
    const baseW = Math.max(1, Math.round(Number(wMatch?.[1] || activePlot?.VW || 780)));
    const baseH = Math.max(1, Math.round(Number(hMatch?.[1] || activePlot?.VH || 320)));
    const scale = Math.min(2, 4096 / Math.max(baseW, baseH));
    const fail = () => toast(t("导出 PNG 失败，请改用 SVG 导出。"));
    try {
      const bytes = new TextEncoder().encode(spec.svgText);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const dataUrl = `data:image/svg+xml;base64,${btoa(binary)}`;
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(baseW * scale));
          canvas.height = Math.max(1, Math.round(baseH * scale));
          const ctx = canvas.getContext("2d");
          if (!ctx) return fail();
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(blob => {
            if (!blob) return fail();
            triggerBlobDownload(blob, `${spec.stem}.png`);
            toast(t("已导出 PNG 谱图。"));
          }, "image/png");
        } catch { fail(); }
      };
      img.onerror = fail;
      img.src = dataUrl;
    } catch { fail(); }
  }

  function wavelengthControl(bragg) {
    if (!bragg) return "";
    const choices = [["", t("不换算 d")], ["1.54056", "Cu Kα (1.5406 Å)"], ["1.78897", "Co Kα (1.7890 Å)"],
      ["0.71073", "Mo Kα (0.7107 Å)"], ["1.54184", "Cu Kα avg (1.5418 Å)"], ["0.55941", "Ag Kα (0.5594 Å)"]];
    return `<label class="preview-wavelength"><span>${escape(t("波长"))}</span><select id="plot-wavelength">${choices.map(([value, label]) => `<option value="${value}" ${value === plotWavelength ? "selected" : ""}>${escape(label)}</option>`).join("")}</select></label>`;
  }

  function previewMetadata(state, options) {
    if (!state) return "";
    const zoomPill = state.zoomed ? `<span class="preview-zoom-pill">${escape(t("显示区间 {min}–{max}", {min: plotNumber(state.xmin), max: plotNumber(state.xmax)}))}</span>` : "";
    const rows = state.prepared.lines.map((line, index) => {
      const {data, fromFile, label, xLabel, yLabel, minX, maxX} = line;
      const col = (Number.isInteger(data.background_column) ? data.columns?.[data.background_column] : data.background_column) || "bkg";
      const background = fromFile ? t("背底：文件内置 ({col})", {col}) : t(options.background ? "背底：SNIP 自动估计" : "未扣背底");
      const scale = t(options.normalize ? "已归一化" : options.background ? "未归一化" : "原始强度");
      const count = data.points.length;
      const details = [
        t("X {x} · Y {y}", {x: data.labels?.[0] || xLabel, y: data.labels?.[1] || yLabel}),
        t("数据点 {count}", {count}), t("横轴范围 {min}–{max}", {min: plotNumber(minX), max: plotNumber(maxX)}),
        background, scale
      ];
      const warning = data.multi_segment ? `<p class="preview-warning">${escape(t("注意：文件中间存在备注或分段行，当前仅绘制第 1 段数据（{count} 点），完整内容请切换数值表或下载查看。", {count}))}</p>` : "";
      return `<div class="preview-meta-row">${state.multiple ? `<strong>${escape(label)}</strong>` : ""}${details.map(detail => `<span>${escape(detail)}</span>`).join("")}${index === 0 ? zoomPill : ""}${warning}</div>`;
    }).join("");
    return `<div class="preview-meta-strip">${rows}</div>`;
  }

  function mountZoomableMedia(area, media, naturalWidthFn) {
    const wrap = document.createElement("div");
    wrap.className = "image-preview-wrap";
    const bar = document.createElement("div");
    bar.className = "image-preview-toolbar";
    bar.innerHTML = `<button type="button" data-image-zoom="fit" aria-pressed="true">${escape(t("适应窗口"))}</button><button type="button" data-image-zoom="1" aria-pressed="false">${escape(t("原始大小"))}</button><button type="button" data-image-zoom="out" aria-label="${escape(t("缩小"))}">−</button><span class="zoom-readout">${escape(t("适应窗口"))}</span><button type="button" data-image-zoom="in" aria-label="${escape(t("放大"))}">+</button>`;
    const stage = document.createElement("div");
    stage.className = "image-preview-stage";
    stage.append(media);
    wrap.append(bar, stage);
    const readout = bar.querySelector(".zoom-readout");
    const fitBtn = bar.querySelector('[data-image-zoom="fit"]');
    const oneBtn = bar.querySelector('[data-image-zoom="1"]');
    const applyZoom = next => {
      imageZoom = next;
      const nw = naturalWidthFn() || 800;
      fitBtn?.setAttribute("aria-pressed", String(!imageZoom));
      oneBtn?.setAttribute("aria-pressed", String(imageZoom === 1));
      if (!imageZoom) {
        stage.classList.remove("is-zoomed");
        readout.textContent = t("适应窗口");
      } else {
        stage.classList.add("is-zoomed");
        imageStageStyle?.setProperty("--image-preview-width", `${Math.round(nw * imageZoom)}px`);
        readout.textContent = `${Math.round(imageZoom * 100)}%`;
      }
    };
    bar.addEventListener("click", event => {
      const action = event.target.closest("[data-image-zoom]")?.dataset.imageZoom;
      if (!action) return;
      if (action === "fit") applyZoom(0);
      else if (action === "1") applyZoom(1);
      else if (action === "in") applyZoom(Math.min(8, Number(((imageZoom || 1) * 1.25).toFixed(2))));
      else if (action === "out") applyZoom(Math.max(0.25, Number(((imageZoom || 1) / 1.25).toFixed(2))));
    });
    stage.addEventListener("wheel", event => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const base = imageZoom || 1;
      applyZoom(Math.min(8, Math.max(0.25, Number((event.deltaY < 0 ? base * 1.15 : base / 1.15).toFixed(2)))));
    }, {passive: false});
    imageZoom = 0;
    area.replaceChildren(wrap);
  }

  async function renderPreview(file) {
    if (!workspaceView) return;
    const version = ++previewVersion, area = $("workspace-preview");
    if (previewModeFile !== (file?.id || "")) { if (previewMode === "table") previewMode = "plot"; previewModeFile = file?.id || ""; }
    if (plotZoomFile !== (file?.id || "")) { plotZoomRange = null; plotZoomFile = file?.id || ""; }
    plotBrush = null;
    activePlot = null; previewFile = file;
    plotWidth = area.clientWidth || plotWidth;
    area.innerHTML = "";
    if (!file) { area.textContent = t("尚未关联数据文件。"); return; }
    const url = `api/files/${encodeURIComponent(file.id)}/preview`;
    if (/\.pdf$/i.test(file.name)) {
      const frame = document.createElement("iframe");
      frame.className = "pdf-preview";
      frame.src = url;
      frame.title = `${file.name} · ${t("PDF 文档预览")}`;
      area.append(frame);
      return;
    }
    if (/\.(png|jpe?g|gif|webp)$/i.test(file.name)) {
      const img = document.createElement("img");
      img.alt = file.name; img.src = url;
      img.addEventListener("error", () => { if (version === previewVersion) area.textContent = t("图片无法预览，请下载查看。"); });
      mountZoomableMedia(area, img, () => img.naturalWidth);
      return;
    }
    if (/\.tiff?$/i.test(file.name)) {
      area.textContent = t("正在解码 TIFF 图像…");
      try {
        const response = await fetch(url, {cache: "no-store", headers: {"X-Catalog-Local": "1"}});
        if (!response.ok) {
          if (response.status === 401) showSessionExpired();
          const body = await response.json().catch(() => ({}));
          const error = new Error(body.error || "TIFF 图像无法解码，请下载后用专业软件查看。");
          error.fromServer = true;
          throw error;
        }
        const buffer = await response.arrayBuffer();
        if (version !== previewVersion || !workspaceView) return;
        const decoded = decodeTiff(buffer);
        const canvas = document.createElement("canvas");
        canvas.className = "tiff-canvas";
        canvas.width = decoded.width;
        canvas.height = decoded.height;
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", file.name);
        const ctx = canvas.getContext?.("2d");
        if (ctx) {
          const imgData = typeof ctx.createImageData === "function" ? ctx.createImageData(decoded.width, decoded.height) : new ImageData(decoded.width, decoded.height);
          imgData.data.set(decoded.rgba);
          ctx.putImageData(imgData, 0, 0);
        }
        mountZoomableMedia(area, canvas, () => decoded.width);
      } catch (error) {
        if (version === previewVersion) {
          area.textContent = error?.fromServer
            ? I18n.translateError(error.message || "TIFF 图像无法解码，请下载后用专业软件查看。", language)
            : t("TIFF 图像无法解码，请下载后用专业软件查看。");
        }
      }
      return;
    }
    if (!TEXT_SPECTRUM_RE.test(file.name)) {
      area.innerHTML = `<svg class="empty-icon" aria-hidden="true"><use href="#i-chart"/></svg><strong>${escape(file.name)}</strong><p>${t("此格式暂不支持预览，请下载后用相应软件打开。")}</p>`;
      return;
    }
    area.textContent = t("正在读取预览…");
    try {
      const savedAxes = previewAxes.get(file.id) || null;
      const data = await previewData(file.id, savedAxes);
      if (version !== previewVersion || !workspaceView) return;
      const numericCols = Array.isArray(data.numeric_columns) ? data.numeric_columns : [];
      const columns = Array.isArray(data.columns) ? data.columns : [];
      const curX = numericCols.includes(data.x_column) ? data.x_column : (numericCols[0] ?? (Number.isInteger(data.x_column) ? data.x_column : 0));
      const curY = (numericCols.includes(data.y_column) && data.y_column !== curX) ? data.y_column : (numericCols.find(idx => idx !== curX) ?? numericCols[1] ?? (Number.isInteger(data.y_column) ? data.y_column : 1));
      const axisPicker = numericCols.length > 2 || (numericCols.length >= 2 && (!data.points.length || savedAxes))
        ? `<div class="preview-axes"><label><span>${escape(t("横轴"))}</span><select data-preview-axis="x">${numericCols.map(idx => `<option value="${idx}" ${idx === curX ? "selected" : ""}>${escape(columns[idx] || String(idx + 1))}</option>`).join("")}</select></label><label><span>${escape(t("纵轴"))}</span><select data-preview-axis="y">${numericCols.map(idx => `<option value="${idx}" ${idx === curY ? "selected" : ""}>${escape(columns[idx] || String(idx + 1))}</option>`).join("")}</select></label></div>` : "";
      const table = `<div class="preview-table-scroll"><table class="preview-table"><caption>${t("文本数据预览")}</caption><tbody>${data.rows.map(row => `<tr>${row.map(cell => `<td>${escape(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>${data.truncated ? `<p class="field-help">${t("表格最多显示 51 行、20 列；完整内容请下载。")}</p>` : ""}`;
      if (!data.points.length) { area.innerHTML = `${axisPicker ? `<div class="overlay-controls">${axisPicker}</div>` : ""}<p>${t("未找到可绘图的前两列数值，显示表格预览。")}</p>${table}`; return; }
      const canOverlay = workspaceCsvFiles.length >= 2;
      if (previewMode === "overlay" && !canOverlay) previewMode = "plot";
      const isXrd = file.kind === "XRD" || axisName(data.labels?.[0], "x") === "2θ (°)";
      const aligned = item => Boolean(item?.background?.length && item.background.length === item.points.length);
      // Background method: "none" | "file" (bkg column stored in the CSV) | "snip" (automatic estimate).
      // Default for XRD is the file's bkg column when available; "file" falls back to SNIP for curves without one.
      const resolve = hasFile => {
        let method = plotPrefs.method ?? (isXrd ? "file" : "none");
        if (method === "file" && !hasFile) method = "snip";
        return {method, background: method !== "none", normalize: plotPrefs.normalize ?? (isXrd || previewMode === "overlay"), window: plotPrefs.window};
      };
      const processed = (options, id, item, axisTag = "") => {
        const fromFile = options.method === "file" && aligned(item);
        const key = `${id}|${axisTag}|${options.method}|${options.normalize}|${fromFile ? "file" : options.window}`;
        if (!processedCache.has(key)) {
          processedCache.set(key, processSeries(item.points, {...options, backgroundValues: fromFile ? item.background : null}));
          if (processedCache.size > 32) processedCache.delete(processedCache.keys().next().value);
        }
        return processedCache.get(key);
      };
      const curve = (item, value, options, {slot, tag, label}) => ({
        id: item.id, slot, label, data: value, raw: value.points, points: processed(options, item.id, value, tag),
        xLabel: axisName(value.labels?.[0], "x"), yLabel: axisName(value.labels?.[1], "y"),
        bragg: hasBraggAngle(item, value), fromFile: options.method === "file" && aligned(value)
      });
      const controls = (options, hasFile, needsWindow, unit) => `<div class="preview-switch plot-method" role="group" aria-label="${t("去背景方法")}"><span class="switch-label">${t("背底")}</span>${[["none", "不扣除"], ["file", "文件 bkg 列"], ["snip", "SNIP 自动估计"]].map(([value, label]) => `<button data-plot-method="${value}" aria-pressed="${options.method === value}" ${value === "file" && !hasFile ? `disabled title="${escape(t("没有可用的 bkg 列"))}"` : ""}>${t(label)}</button>`).join("")}</div><label class="plot-window" ${options.background && needsWindow ? "" : "hidden"}><span>${t("窗口")}</span><select data-plot-window>${[0.5, 1, 2, 4].map(value => `<option value="${value}" ${value === options.window ? "selected" : ""}>±${value}${unit}</option>`).join("")}</select></label><label class="overlay-normalize"><input type="checkbox" data-plot-normalize ${options.normalize ? "checked" : ""}>${t("归一化")}</label>`;
      const helpFor = (options, fileCount, total, unit) => {
        const tail = options.normalize ? t("再按最大值归一化到 1。") : "";
        const keep = t("仅用于预览，原始文件不变；悬停可看原始强度。");
        if (options.method === "file" && fileCount === total) return t("已直接减去文件中的 bkg 列（精修拟合背底）。") + tail + keep;
        if (options.method === "file" && fileCount > 0) return t("{file} 条曲线减去文件中的 bkg 列；{auto} 条没有 bkg 列，用 SNIP 自动估计（窗口 ±{window}{unit}）。", {file: fileCount, auto: total - fileCount, window: options.window, unit}) + tail + keep;
        if (options.background) return t(options.normalize ? "背底由 SNIP 算法自动估计（窗口 ±{window}{unit}）并扣除，再按最大值归一化到 1。比窗口更宽的起伏（如非晶包）会被当作背底，窗口应略大于最宽的衍射峰。仅用于预览，原始文件不变；悬停可看原始强度。" : "背底由 SNIP 算法自动估计（窗口 ±{window}{unit}）并扣除。比窗口更宽的起伏（如非晶包）会被当作背底，窗口应略大于最宽的衍射峰。仅用于预览，原始文件不变；悬停可看原始强度。", {window: options.window, unit});
        return options.normalize ? t("每条曲线按自身最小值–最大值缩放到 0–1；悬停可看原始值。") : t("原始数值，未平滑、未归一化。");
      };
      const plotActions = state => state
        ? `<div class="plot-actions">${state.zoomed ? `<button type="button" class="plot-action-btn is-active" data-plot-reset-zoom>${escape(t("重置区间"))}</button>` : ""}<button type="button" class="plot-action-btn" data-plot-export-svg title="${escape(t("导出 SVG"))}"><svg class="icon" aria-hidden="true"><use href="#i-download"/></svg><span>${escape(t("导出 SVG"))}</span></button><button type="button" class="plot-action-btn" data-plot-export-png title="${escape(t("导出 PNG"))}"><svg class="icon" aria-hidden="true"><use href="#i-image"/></svg><span>${escape(t("导出 PNG"))}</span></button></div>`
        : "";
      let plot = "", headerActions = "";
      if (previewMode === "overlay") {
        syncOverlaySelection(file);
        const chosen = workspaceCsvFiles.filter(item => overlaySlots.has(item.id));
        const loaded = await Promise.all(chosen.map(item => previewData(item.id, previewAxes.get(item.id) || null).catch(() => null)));
        if (version !== previewVersion || !workspaceView) return;
        const hasFile = loaded.some(aligned);
        const options = resolve(hasFile);
        const samples = chosen.map(item => item.sample);
        const series = chosen.flatMap((item, index) => {
          const value = loaded[index];
          if (!value?.points?.length) return [];
          const ax = previewAxes.get(item.id);
          const tag = ax ? `${ax.x},${ax.y}` : "";
          const label = samples.filter(sample => sample === item.sample).length > 1 ? `${item.sample} · ${item.name}` : item.sample;
          return [curve(item, value, options, {slot: overlaySlots.get(item.id), tag, label})];
        });
        const skipped = chosen.length - series.length;
        const axes = [...new Set(series.map(line => line.xLabel))], xLabel = axes.join(" / ");
        const bragg = axes.length === 1 && series.every(line => line.bragg);
        const unit = series.length && series.every(line => line.bragg) ? "°" : "";
        const warning = axes.length > 1 ? `<p class="preview-warning">${escape(t("注意：叠图曲线的横轴列名不一致（{axes}），请核对单位。", {axes: xLabel}))}</p>` : "";
        const rendered = series.length ? plotSvg(series, {stack: overlayLayout === "stack", ...options, xLabel, yLabel: series[0].yLabel, bragg, xRange: plotZoomRange}) : {html: `<p>${t("请至少勾选一条曲线。")}</p>`, state: null};
        if (rendered.state && !rendered.state.zoomed && plotZoomRange) plotZoomRange = null;
        activePlot = rendered.state;
        headerActions = plotActions(rendered.state);
        const full = overlaySlots.size >= OVERLAY_MAX;
        const legend = workspaceCsvFiles.map(item => {
          const on = overlaySlots.has(item.id);
          return `<label class="overlay-item ${on ? "on" : ""}" title="${escape(item.name)}"><input type="checkbox" data-overlay-file="${escape(item.id)}" ${on ? "checked" : ""} ${!on && full ? "disabled" : ""}>${on ? `<i class="series-swatch series-bg-${overlaySlots.get(item.id)}"></i>` : `<i class="series-swatch empty"></i>`}<span>${escape(item.sample)}</span><small>${escape(item.name)}</small></label>`;
        }).join("");
        plot = `<div class="overlay-controls"><div class="preview-switch" role="group" aria-label="${t("排列方式")}"><button data-overlay-layout="stack" aria-pressed="${overlayLayout === "stack"}">${t("堆叠")}</button><button data-overlay-layout="overlay" aria-pressed="${overlayLayout === "overlay"}">${t("重叠")}</button></div>${controls(options, hasFile, series.some(item => !item.fromFile), unit)}${wavelengthControl(bragg)}</div>${warning}${previewMetadata(rendered.state, options)}${rendered.html}<fieldset class="overlay-legend"><legend>${t("曲线（{count} / 最多 {max} 条）", {count: overlaySlots.size, max: OVERLAY_MAX})}</legend>${legend}</fieldset><p class="field-help">${escape(helpFor(options, series.filter(item => item.fromFile).length, series.length, unit))}${skipped ? " " + escape(t("{count} 个文件无法绘图，已跳过。", {count: skipped})) : ""} ${escape(t("拖动横轴可放大区间，双击或点“重置区间”恢复全范围。"))}</p>`;
      } else if (previewMode === "plot") {
        const hasFile = aligned(data), options = resolve(hasFile);
        const line = curve(file, data, options, {slot: 0, tag: savedAxes ? `${curX},${curY}` : "", label: file.sample});
        const {xLabel, yLabel, fromFile, bragg} = line;
        const unit = bragg ? "°" : "";
        const rendered = plotSvg([line], {...options, xLabel, yLabel, bragg, xRange: plotZoomRange});
        if (rendered.state && !rendered.state.zoomed && plotZoomRange) plotZoomRange = null;
        activePlot = rendered.state;
        headerActions = plotActions(rendered.state);
        plot = `<div class="overlay-controls">${axisPicker}${controls(options, hasFile, !fromFile, unit)}${wavelengthControl(bragg)}</div>${previewMetadata(rendered.state, options)}${rendered.html}<p class="field-help">${escape(options.background || options.normalize ? helpFor(options, fromFile ? 1 : 0, 1, unit) : t("原始数值预览；未平滑、未归一化。"))} ${escape(t("拖动横轴可放大区间，双击或点“重置区间”恢复全范围。"))}</p>`;
      }
      const modes = [["plot", "曲线图"], ...(canOverlay ? [["overlay", "叠加对比"]] : []), ["table", "数值表"]];
      area.innerHTML = `<div class="preview-header-row"><div class="preview-switch" role="group" aria-label="${t("数据预览")}">${modes.map(([mode, label]) => `<button data-preview-mode="${mode}" aria-controls="preview-${mode === "table" ? "table" : "plot"}" aria-pressed="${previewMode === mode}">${t(label)}</button>`).join("")}</div>${headerActions}</div><div id="preview-plot" class="preview-panel" ${previewMode === "table" ? "hidden" : ""}>${plot}</div><div id="preview-table" class="preview-panel" ${previewMode !== "table" ? "hidden" : ""}>${table}</div>`;
    } catch (error) { if (version === previewVersion) area.textContent = I18n.translateError(error.message, language); }
  }

  function groupCell(group, field, summary) {
    return builtinEnabled(group.projectId, field) ? summary(field) : `<span class="muted">—</span>`;
  }

  function sampleRow(record, dataset = false) {
    // Chips follow the project's fields: switched-off built-ins are left out, custom labels used, key fields appended.
    const pid = record.project_id, shortLabels = {precursor: "前驱体", temperature: "温度", duration: "时间", materials: "溶剂 / 配体"};
    const conditions = [["precursor", record.precursor], ["temperature", record.temperature === null ? "" : `${record.temperature} °C`],
      ["duration", record.duration === null ? "" : `${record.duration} min`], ["materials", materialSummary(record)]]
      .filter(([field]) => builtinEnabled(pid, field)).map(([field, value]) => [builtinCustomLabel(pid, field, language) || t(shortLabels[field]), value]);
    for (const info of keyFieldsOf(pid)) conditions.push([info.label, keyFieldText(keyFieldValue(record, info))]);
    const files = record.files.slice(0, 2).map(file => `<a class="inline-file" href="api/files/${encodeURIComponent(file.id)}" download title="${escape(file.name)}"><span class="data-tag">${kindText(file.kind)}</span><span>${escape(file.name)}</span><svg class="icon" aria-hidden="true"><use href="#i-download"/></svg></a>`).join("");
    return `<tr class="${dataset ? "dataset-row" : "sample-row"} ${selected.has(record.id) ? "selected" : ""}">
      <td class="check-cell"><input type="checkbox" data-select="${escape(record.id)}" aria-label="${escape(t("选择 {sample}", {sample: recordLabel(record, "sample_id")}))}" ${selected.has(record.id) ? "checked" : ""}></td>
      <td><button class="sample-link" data-open="${escape(record.id)}" title="${escape(record.sample_id)}">${escape(recordLabel(record, "sample_id"))}</button><span class="subline">${dataset ? t("资料集") + " · " : ""}${escape(recordLabel(record, "series") || t("未分类"))}${record.experiment_date ? " · " + escape(record.experiment_date) : ""}</span></td>
      ${dataset ? `<td class="col-precursor">${display(record.precursor)}</td><td class="numeric col-temperature">${display(record.temperature)}</td><td class="numeric col-duration">${display(record.duration)}</td>
      <td class="col-materials">${display(materialSummary(record))}</td>
      <td class="file-types">${record.files.length ? fileTags(record.files) : `<span class="muted">${t("未关联")}</span>`}</td>` :
      `<td class="sample-conditions">${conditions.filter(([, value]) => value !== "" && value != null).map(([label, value]) => `<span><small>${escape(label)}</small>${escape(value)}</span>`).join("") || `<span class="muted">${t("尚未记录")}</span>`}${resultSummary(record).confirmation ? `<div class="sample-result-line" title="${escape(resultSummary(record).conclusion)}">${escape([...resultSummary(record).phases, ...resultSummary(record).morphologies].join(" / ") || t("结果摘要"))} · ${escape(resultConfirmation(record, language))}</div>` : ""}</td>
      <td class="sample-files">${files || `<span class="muted">${t("未关联")}</span>`}${record.files.length > 2 ? `<button class="more-files" data-open="${escape(record.id)}">${t("查看全部 {count} 个文件", {count: record.files.length})}</button>` : ""}${record.files.length ? `<button type="button" class="quiet row-pattern-btn" data-open-pattern-sample="${escape(record.id)}" title="${escape(t("查看数据图"))}" aria-label="${escape(t("查看数据图") + " · " + recordLabel(record, "sample_id"))}"><svg class="icon" aria-hidden="true"><use href="#i-peaks"/></svg><span>${escape(t("看图"))}</span></button>` : ""}</td>`}
      <td>${statusTag(record.status)}</td><td><button class="open-record" data-open="${escape(record.id)}" aria-label="${escape(t("查看 {sample}", {sample: recordLabel(record, "sample_id")}))}"><svg class="icon" aria-hidden="true"><use href="#i-chevron"/></svg></button></td></tr>`;
  }

  async function mapWithConcurrency(items, limit, fn) {
    const results = new Array(items.length);
    let cursor = 0;
    const workers = Array.from({length: Math.min(Math.max(1, limit), items.length)}, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await fn(items[index], index);
      }
    });
    await Promise.all(workers);
    return results;
  }

  function recordConditionChips(record) {
    const pid = record.project_id;
    const parts = [];
    if (builtinEnabled(pid, "precursor")) {
      const val = conditionValue(record, "precursor");
      if (val) parts.push(val);
    }
    if (builtinEnabled(pid, "temperature") && record.temperature !== null && record.temperature !== undefined) {
      parts.push(`${record.temperature} °C`);
    }
    if (builtinEnabled(pid, "duration") && record.duration !== null && record.duration !== undefined) {
      parts.push(`${record.duration} min`);
    }
    if (builtinEnabled(pid, "materials")) {
      const mat = materialSummary(record);
      if (mat) parts.push(mat);
    }
    const phases = resultSummary(record).phases;
    if (phases.length) parts.push(phases.join(" / "));
    return parts.join(" · ");
  }

  function recordsPatternCandidatePool() {
    const useSelected = recordsPatternScope === "selected" && selected.size > 0;
    const pool = useSelected ? visible.filter(record => selected.has(record.id)) : visible;
    return pool.filter(record => Array.isArray(record.files) && record.files.length > 0);
  }

  function pickRecordsPatternKind(pool) {
    const kindSampleSets = new Map();
    for (const record of pool) {
      for (const file of record.files) {
        if (!kindSampleSets.has(file.kind)) kindSampleSets.set(file.kind, new Set());
        kindSampleSets.get(file.kind).add(record.id);
      }
    }
    const availableKinds = [...kindSampleSets.keys()];
    if (!availableKinds.length) return {kind: "", kindSampleSets};
    const filterKind = $("filter-kind")?.value || "";
    if (filterKind && filterKind !== "none" && kindSampleSets.has(filterKind)) {
      recordsPatternKind = filterKind;
      return {kind: filterKind, kindSampleSets};
    }
    if (recordsPatternKind && kindSampleSets.has(recordsPatternKind)) {
      return {kind: recordsPatternKind, kindSampleSets};
    }
    const hasTextSpectrum = k => pool.some(r => r.files.some(f => f.kind === k && TEXT_SPECTRUM_RE.test(f.name)));
    const hasImageFile = k => pool.some(r => r.files.some(f => f.kind === k && /\.(png|jpe?g|gif|webp|tiff?)$/i.test(f.name)));
    const chosen = (kindSampleSets.has("XRD") ? "XRD" : "")
      || availableKinds.find(hasTextSpectrum)
      || availableKinds.find(hasImageFile)
      || availableKinds[0];
    recordsPatternKind = chosen;
    return {kind: chosen, kindSampleSets};
  }

  function chosenFileForRecord(record, kind, preferText = false) {
    const files = (record.files || []).filter(file => !kind || file.kind === kind);
    if (!files.length) return null;
    const choiceKey = `${record.id}|${kind}`;
    const savedId = recordsPatternFileChoice.get(choiceKey);
    if (savedId) {
      const found = files.find(file => file.id === savedId);
      if (found && (!preferText || TEXT_SPECTRUM_RE.test(found.name))) return found;
    }
    if (preferText) {
      const textFile = files.find(file => TEXT_SPECTRUM_RE.test(file.name));
      if (textFile) return textFile;
    }
    return files.find(file => PREVIEWABLE_RE.test(file.name)) || files[0];
  }

  function assignRecordsOverlaySlot(fileId) {
    if (recordsPatternSlots.has(fileId)) return recordsPatternSlots.get(fileId);
    if (recordsPatternSlots.size >= RECORDS_OVERLAY_MAX) return -1;
    const used = new Set(recordsPatternSlots.values());
    let slot = 0;
    while (used.has(slot)) slot++;
    recordsPatternSlots.set(fileId, slot);
    return slot;
  }

  function toggleRecordsOverlayFile(fileId, checked) {
    if (!checked) {
      recordsPatternSlots.delete(fileId);
      recordsPatternPinned.delete(fileId);
      return;
    }
    if (recordsPatternSlots.has(fileId)) {
      recordsPatternPinned.add(fileId);
      return;
    }
    if (recordsPatternSlots.size >= RECORDS_OVERLAY_MAX) {
      toast(t("最多同时叠加 {max} 条曲线", {max: RECORDS_OVERLAY_MAX}));
      return;
    }
    assignRecordsOverlaySlot(fileId);
    recordsPatternPinned.add(fileId);
  }

  function drawRecordsPlotHover(svg, x, pointIndex = null) {
    const state = recordsActivePlot, panel = $("records-pattern-plot");
    if (!svg || !state || !panel) return;
    const hover = svg.querySelector(".plot-hover"), dots = hover?.querySelectorAll(".plot-dot") || [];
    const tip = panel.querySelector(".plot-tooltip");
    if (!hover || !tip) return;
    const rows = state.prepared.lines.map((line, index) => {
      const tol = (line.maxX - line.minX) * 0.005;
      const outside = x < line.minX - tol || x > line.maxX + tol;
      const dot = dots[index];
      if (outside) { dot?.toggleAttribute("hidden", true); return {line}; }
      const at = index === 0 && pointIndex !== null ? pointIndex : nearestIndex(line.points, x, line.order);
      const [px, py] = line.points[at];
      const viewTol = (state.xmax - state.xmin) * 0.005;
      const outOfView = state.zoomed && (px < state.xmin - viewTol || px > state.xmax + viewTol);
      dot?.toggleAttribute("hidden", outOfView);
      if (index === 0) state.activePointIndex = at;
      if (!outOfView && dot) {
        dot.setAttribute("cx", state.sx(px).toFixed(1));
        dot.setAttribute("cy", Math.max(state.T, Math.min(state.B, state.sy(py + line.offset))).toFixed(1));
      }
      return {line, x: px, value: py, y: line.raw[at]?.[1] ?? py};
    });
    const first = rows[0];
    const cursorX = first.x !== undefined && rows.every(row => row.x === undefined || row.x === first.x) ? first.x : x;
    const cursor = hover.querySelector(".plot-cursor"), cx = Math.max(state.L, Math.min(state.R, state.sx(cursorX)));
    cursor.setAttribute("x1", cx.toFixed(1)); cursor.setAttribute("x2", cx.toFixed(1));
    hover.removeAttribute("hidden");
    const spacing = px => state.bragg && recordsPatternWavelength && px > 0 && px < 180
      ? ` · d = ${(Number(recordsPatternWavelength) / (2 * Math.sin(px * Math.PI / 360))).toFixed(4)} Å` : "";
    tip.innerHTML = `<strong>${escape(state.xLabel)} ${plotNumber(cursorX)}${state.multiple ? "" : spacing(first.x)}</strong>` + rows.slice().reverse().map(({line, x, y, value}) => {
      const name = state.multiple ? `<i class="series-swatch series-bg-${line.slot}"></i>${escape(line.label)}` : "";
      if (x === undefined) return `<span>${name}<b>—</b><small>${escape(t("超出范围"))}</small></span>`;
      const position = state.multiple ? `<small>x = ${plotNumber(x)}${spacing(x)}</small>` : "";
      return `<span>${name}${position}<b>${plotNumber(state.processed ? value : y)}</b>${state.processed ? `<small>${t("原始")} ${plotNumber(y)}</small>` : ""}</span>`;
    }).join("");
    state.readout = {x, pointIndex};
    tip.hidden = false;
    const rect = svg.getBoundingClientRect(), panelRect = panel.getBoundingClientRect();
    const left = rect.left - panelRect.left + cx * rect.width / state.VW;
    const rawY = first.value === undefined ? state.T : Math.max(state.T, Math.min(state.B, state.sy(first.value + first.line.offset)));
    const top = rect.top - panelRect.top + rawY * rect.height / state.VH;
    const tipW = tip.offsetWidth || 0, tipH = tip.offsetHeight || 0;
    const desiredLeft = left + 14 + tipW > panelRect.width - 4 && left - tipW - 14 >= 4
      ? left - tipW - 14
      : Math.max(4, Math.min(left + 14, panelRect.width - tipW - 4));
    const desiredTop = top - tipH - 10 < 4 && top + 14 + tipH <= panelRect.height - 4
      ? top + 14
      : Math.max(4, top - tipH - 10);
    recordsTooltipStyle?.setProperty("left", `${desiredLeft}px`);
    recordsTooltipStyle?.setProperty("top", `${desiredTop}px`);
  }

  function hideRecordsPlotHover() {
    if (recordsActivePlot) recordsActivePlot.readout = null;
    $("records-pattern-plot")?.querySelector(".plot-hover")?.setAttribute("hidden", "");
    const tip = $("records-pattern-plot")?.querySelector(".plot-tooltip");
    if (tip) tip.hidden = true;
  }

  function showRecordsPlotHover(event) {
    const svg = event.target.closest?.(".csv-plot"), state = recordsActivePlot;
    if (!svg || !state) return;
    const rect = svg.getBoundingClientRect();
    const vx = (event.clientX - rect.left) / rect.width * state.VW;
    if (!rect.width || vx < state.L || vx > state.R) return hideRecordsPlotHover();
    drawRecordsPlotHover(svg, state.xmin + (vx - state.L) / (state.R - state.L) * (state.xmax - state.xmin));
  }

  function recordsPlotExportSpec() {
    if (!recordsActivePlot) return null;
    const kindLabel = recordsPatternKind ? I18n.dataKind(recordsPatternKind, language) : t("数据预览");
    const title = `${kindLabel} · ${t("叠加对比")}`;
    const subtitle = recordsActivePlot.zoomed
      ? t("显示区间 {min}–{max}", {min: plotNumber(recordsActivePlot.xmin), max: plotNumber(recordsActivePlot.xmax)})
      : "";
    const svgText = buildStandalonePlotSvg(recordsActivePlot, {title, subtitle});
    if (!svgText) return null;
    const stem = sanitizeExportFilename(`${recordsPatternKind || "spectrum"}_filtered_overlay`);
    return {svgText, stem};
  }

  function exportRecordsPlotSvg() {
    const spec = recordsPlotExportSpec();
    if (!spec) return;
    triggerBlobDownload(new Blob([spec.svgText], {type: "image/svg+xml;charset=utf-8"}), `${spec.stem}.svg`);
    toast(t("已导出 SVG 谱图。"));
  }

  function exportRecordsPlotPng() {
    const spec = recordsPlotExportSpec();
    if (!spec) return;
    const wMatch = spec.svgText.match(/\bwidth="(\d+(?:\.\d+)?)"/);
    const hMatch = spec.svgText.match(/\bheight="(\d+(?:\.\d+)?)"/);
    const baseW = Math.max(1, Math.round(Number(wMatch?.[1] || recordsActivePlot?.VW || 780)));
    const baseH = Math.max(1, Math.round(Number(hMatch?.[1] || recordsActivePlot?.VH || 320)));
    const scale = Math.min(2, 4096 / Math.max(baseW, baseH));
    const fail = () => toast(t("导出 PNG 失败，请改用 SVG 导出。"));
    try {
      const bytes = new TextEncoder().encode(spec.svgText);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const dataUrl = `data:image/svg+xml;base64,${btoa(binary)}`;
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(baseW * scale));
          canvas.height = Math.max(1, Math.round(baseH * scale));
          const ctx = canvas.getContext("2d");
          if (!ctx) return fail();
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(blob => {
            if (!blob) return fail();
            triggerBlobDownload(blob, `${spec.stem}.png`);
            toast(t("已导出 PNG 谱图。"));
          }, "image/png");
        } catch { fail(); }
      };
      img.onerror = fail;
      img.src = dataUrl;
    } catch { fail(); }
  }

  function miniSpectrumSvg(data, slot = 0) {
    const points = processSeries(data.points, {normalize: true});
    if (!points.length) return `<span class="muted">${escape(t("无法预览此文件"))}</span>`;
    let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    for (const [x, y] of points) {
      if (x < xmin) xmin = x;
      if (x > xmax) xmax = x;
      if (y < ymin) ymin = y;
      if (y > ymax) ymax = y;
    }
    const W = 280, H = 136, L = 12, R = W - 12, T = 10, B = H - 22;
    const dx = xmax - xmin || 1, dy = ymax - ymin || 1;
    const decimated = decimatePolylinePoints(points, 240);
    const poly = decimated.map(([x, y]) => {
      const px = L + (xmin === xmax ? 0.5 : (x - xmin) / dx) * (R - L);
      const py = B - (ymin === ymax ? 0.5 : (y - ymin) / dy) * (B - T);
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    }).join(" ");
    return `<svg class="csv-plot pattern-mini-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escape(t("曲线预览"))}"><g class="plot-axis"><line class="plot-baseline" x1="${L}" x2="${R}" y1="${B}" y2="${B}"/><text x="${L}" y="${H - 6}" text-anchor="start">${escape(plotNumber(xmin))}</text><text x="${R}" y="${H - 6}" text-anchor="end">${escape(plotNumber(xmax))}</text></g><polyline class="series-${slot % 12}" points="${poly}"/></svg>`;
  }

  async function renderRecordsPatterns({showPanel = true} = {}) {
    const toggleBtn = $("toggle-records-patterns");
    const countBadge = $("records-pattern-count");
    const panel = $("records-pattern-panel");
    if (!toggleBtn || !panel) return;
    const withFilesAll = visible.filter(record => Array.isArray(record.files) && record.files.length > 0);
    toggleBtn.disabled = withFilesAll.length === 0;
    const toggleLabel = toggleBtn.querySelector("span");
    if (toggleLabel) toggleLabel.textContent = t(recordsPatternsOpen ? "收起数据图" : "查看数据图");
    toggleBtn.setAttribute("aria-expanded", String(Boolean(recordsPatternsOpen && showPanel)));
    if (countBadge) countBadge.textContent = withFilesAll.length ? String(withFilesAll.length) : "";

    if (!recordsPatternsOpen || !showPanel) {
      panel.hidden = true;
      recordsPatternVersion++;
      recordsActivePlot = null;
      return;
    }

    panel.hidden = false;
    const version = ++recordsPatternVersion;

    const scopeWrap = $("records-pattern-scope");
    if (selected.size > 0) {
      scopeWrap.hidden = false;
    } else {
      scopeWrap.hidden = true;
      recordsPatternScope = "filtered";
    }
    for (const btn of scopeWrap.querySelectorAll("[data-pattern-scope]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.patternScope === recordsPatternScope));
    }

    const pool = recordsPatternCandidatePool();
    $("records-pattern-summary").textContent = t("共 {count} 条含数据样品", {count: pool.length});

    const {kind, kindSampleSets} = pickRecordsPatternKind(pool);
    const kindsBar = $("records-pattern-kinds");
    kindsBar.innerHTML = [...kindSampleSets.entries()].map(([k, set]) => {
      const pressed = k === kind;
      return `<button type="button" data-pattern-kind="${escape(k)}" aria-pressed="${pressed}"><span>${escape(I18n.dataKind(k, language))}</span><b>${set.size}</b></button>`;
    }).join("");

    const emptyEl = $("records-pattern-empty");
    const overlayWrap = $("records-pattern-overlay-wrap");
    const gridWrap = $("records-pattern-grid-wrap");
    const noticesEl = $("records-pattern-notices");
    noticesEl.innerHTML = "";

    if (!pool.length || !kind) {
      overlayWrap.hidden = true;
      gridWrap.hidden = true;
      emptyEl.hidden = false;
      emptyEl.textContent = t("当前筛选结果中没有可预览的数据文件。");
      recordsActivePlot = null;
      return;
    }

    const kindRecords = pool.filter(record => record.files.some(file => file.kind === kind));
    const spectrumRecords = kindRecords.filter(record => record.files.some(file => file.kind === kind && TEXT_SPECTRUM_RE.test(file.name)));
    const hasSpectra = spectrumRecords.length > 0;
    let autoSwitchedToGrid = false;
    if (!hasSpectra && recordsPatternMode === "overlay") {
      recordsPatternMode = "grid";
      autoSwitchedToGrid = true;
    }

    for (const btn of $("records-pattern-mode").querySelectorAll("[data-pattern-mode]")) {
      const modeVal = btn.dataset.patternMode;
      btn.disabled = modeVal === "overlay" && !hasSpectra;
      btn.setAttribute("aria-pressed", String(modeVal === recordsPatternMode));
    }

    if (autoSwitchedToGrid) {
      noticesEl.innerHTML = `<p class="preview-warning">${escape(t("当前筛选的 {kind} 中没有可绘图的文本谱图，已切换为卡片网格。", {kind: I18n.dataKind(kind, language)}))}</p>`;
    }

    emptyEl.hidden = true;

    if (recordsPatternMode === "overlay") {
      overlayWrap.hidden = false;
      gridWrap.hidden = true;

      const availableFileIds = new Set();
      const recordFileEntries = spectrumRecords.map(record => {
        const textFiles = record.files.filter(file => file.kind === kind && TEXT_SPECTRUM_RE.test(file.name));
        const chosen = chosenFileForRecord(record, kind, true) || textFiles[0];
        for (const f of textFiles) availableFileIds.add(f.id);
        return {record, textFiles, chosen};
      });

      for (const fileId of [...recordsPatternSlots.keys()]) {
        if (!availableFileIds.has(fileId)) {
          recordsPatternSlots.delete(fileId);
          recordsPatternPinned.delete(fileId);
        }
      }

      if (recordsPatternFocusRecordId) {
        const focused = recordFileEntries.find(item => item.record.id === recordsPatternFocusRecordId);
        if (focused?.chosen) {
          if (!recordsPatternSlots.has(focused.chosen.id) && recordsPatternSlots.size >= RECORDS_OVERLAY_MAX) {
            const evict = [...recordsPatternSlots.keys()].find(id => !recordsPatternPinned.has(id)) || [...recordsPatternSlots.keys()][0];
            if (evict) recordsPatternSlots.delete(evict);
          }
          assignRecordsOverlaySlot(focused.chosen.id);
          recordsPatternPinned.add(focused.chosen.id);
          const idx = recordFileEntries.indexOf(focused);
          if (idx >= 0) recordsPatternBatch = Math.floor(idx / RECORDS_OVERLAY_MAX);
        }
        recordsPatternFocusRecordId = "";
      }

      const totalBatches = Math.max(1, Math.ceil(recordFileEntries.length / RECORDS_OVERLAY_MAX));
      if (recordsPatternBatch >= totalBatches) recordsPatternBatch = totalBatches - 1;
      if (recordsPatternBatch < 0) recordsPatternBatch = 0;
      const batchStart = recordsPatternBatch * RECORDS_OVERLAY_MAX;
      const batchItems = recordFileEntries.slice(batchStart, batchStart + RECORDS_OVERLAY_MAX);

      if (recordsPatternSlots.size === 0) {
        for (const item of batchItems.slice(0, 6)) {
          if (item.chosen) assignRecordsOverlaySlot(item.chosen.id);
        }
      }

      const samplesBox = $("records-pattern-samples");
      const batchNav = totalBatches > 1
        ? `<span class="pattern-batch-nav"><button type="button" class="quiet" data-pattern-batch="-1" ${recordsPatternBatch === 0 ? "disabled" : ""}>${escape(t("上一批"))}</button><span>${escape(t("第 {page} / {total} 页", {page: recordsPatternBatch + 1, total: totalBatches}))}</span><button type="button" class="quiet" data-pattern-batch="1" ${recordsPatternBatch + 1 >= totalBatches ? "disabled" : ""}>${escape(t("下一批"))}</button></span>`
        : "";
      samplesBox.innerHTML = batchItems.map(({record, textFiles, chosen}) => {
        const slot = recordsPatternSlots.get(chosen.id);
        const active = slot !== undefined;
        const swatch = active ? `<i class="series-swatch series-bg-${slot}"></i>` : `<i class="series-swatch empty"></i>`;
        const fileSelect = textFiles.length > 1
          ? `<select data-pattern-record-file="${escape(record.id)}" aria-label="${escape(recordLabel(record, "sample_id"))}">${textFiles.map(f => `<option value="${escape(f.id)}" ${f.id === chosen.id ? "selected" : ""}>${escape(f.name)}</option>`).join("")}</select>`
          : "";
        return `<label class="pattern-sample-chip ${active ? "is-active" : ""}" title="${escape(recordLabel(record, "sample_id") + " · " + chosen.name)}"><input type="checkbox" data-pattern-overlay-file="${escape(chosen.id)}" ${active ? "checked" : ""}>${swatch}<span>${escape(recordLabel(record, "sample_id"))}</span>${fileSelect}</label>`;
      }).join("") + batchNav;

      const selectedEntries = [];
      for (const entry of recordFileEntries) {
        if (entry.chosen && recordsPatternSlots.has(entry.chosen.id)) {
          selectedEntries.push({...entry, slot: recordsPatternSlots.get(entry.chosen.id)});
        }
      }
      selectedEntries.sort((a, b) => a.slot - b.slot);

      const plotBox = $("records-pattern-plot");
      const controlsBox = $("records-pattern-controls");
      const legendBox = $("records-pattern-legend");

      if (!selectedEntries.length) {
        controlsBox.innerHTML = "";
        plotBox.innerHTML = `<p class="records-pattern-empty">${escape(t("请至少勾选一条曲线。"))}</p>`;
        legendBox.innerHTML = "";
        recordsActivePlot = null;
        return;
      }

      plotBox.innerHTML = `<p class="records-pattern-empty">${escape(t("正在加载数据图…"))}</p>`;

      const loaded = await mapWithConcurrency(selectedEntries, 4, async entry => {
        const data = await previewData(entry.chosen.id).catch(() => null);
        return {entry, data};
      });
      if (version !== recordsPatternVersion || !recordsPatternsOpen) return;

      const isXrdKind = kind === "XRD";
      const aligned = item => Boolean(item?.background?.length && item.background.length === item.points.length);
      const hasFileBkg = loaded.some(({data}) => aligned(data));
      let method = recordsPatternPrefs.method ?? (isXrdKind ? "file" : "none");
      if (method === "file" && !hasFileBkg) method = "snip";
      const options = {
        method,
        background: method !== "none",
        normalize: recordsPatternPrefs.normalize,
        window: recordsPatternPrefs.window,
      };

      const series = [];
      const activeLegendEntries = [];
      for (const {entry, data} of loaded) {
        if (!data?.points?.length) continue;
        const fromFile = options.method === "file" && aligned(data);
        const pts = processSeries(data.points, {...options, backgroundValues: fromFile ? data.background : null});
        const label = recordLabel(entry.record, "sample_id");
        series.push({
          id: entry.chosen.id,
          slot: entry.slot,
          label,
          data,
          raw: data.points,
          points: pts,
          xLabel: axisName(data.labels?.[0], "x"),
          yLabel: axisName(data.labels?.[1], "y"),
          bragg: hasBraggAngle(entry.chosen, data),
          fromFile,
        });
        activeLegendEntries.push(entry);
      }

      const axes = [...new Set(series.map(line => line.xLabel))];
      const xLabel = axes.join(" / ");
      const bragg = axes.length === 1 && series.every(line => line.bragg);
      const unit = series.length && series.every(line => line.bragg) ? "°" : "";

      if (axes.length > 1) {
        noticesEl.innerHTML += `<p class="preview-warning">${escape(t("注意：叠图曲线的横轴列名不一致（{axes}），请核对单位。", {axes: xLabel}))}</p>`;
      }

      const rendered = series.length
        ? plotSvg(series, {
            stack: recordsPatternLayout === "stack",
            ...options,
            xLabel,
            yLabel: series[0].yLabel,
            bragg,
            container: plotBox,
            xRange: recordsPatternZoomRange,
          })
        : {html: `<p class="records-pattern-empty">${escape(t("无法预览此文件"))}</p>`, state: null};

      if (rendered.state && !rendered.state.zoomed && recordsPatternZoomRange) recordsPatternZoomRange = null;
      recordsActivePlot = rendered.state;

      const wavelengthChoices = [["", t("不换算 d")], ["1.54056", "Cu Kα (1.5406 Å)"], ["1.78897", "Co Kα (1.7890 Å)"],
        ["0.71073", "Mo Kα (0.7107 Å)"], ["1.54184", "Cu Kα avg (1.5418 Å)"], ["0.55941", "Ag Kα (0.5594 Å)"]];
      const wavelengthHtml = bragg
        ? `<label class="preview-wavelength"><span>${escape(t("波长"))}</span><select id="records-pattern-wavelength">${wavelengthChoices.map(([val, lbl]) => `<option value="${val}" ${val === recordsPatternWavelength ? "selected" : ""}>${escape(lbl)}</option>`).join("")}</select></label>`
        : "";
      const needsWindow = series.some(item => !item.fromFile);
      const exportBtns = rendered.state
        ? `<div class="plot-actions">${rendered.state.zoomed ? `<button type="button" class="plot-action-btn is-active" data-records-reset-zoom>${escape(t("重置区间"))}</button>` : ""}<button type="button" class="plot-action-btn" data-records-export-svg title="${escape(t("导出 SVG"))}"><svg class="icon" aria-hidden="true"><use href="#i-download"/></svg><span>${escape(t("导出 SVG"))}</span></button><button type="button" class="plot-action-btn" data-records-export-png title="${escape(t("导出 PNG"))}"><svg class="icon" aria-hidden="true"><use href="#i-image"/></svg><span>${escape(t("导出 PNG"))}</span></button></div>`
        : "";
      controlsBox.innerHTML = `<div class="preview-switch" role="group" aria-label="${escape(t("排列方式"))}"><button type="button" data-records-layout="stack" aria-pressed="${recordsPatternLayout === "stack"}">${escape(t("堆叠"))}</button><button type="button" data-records-layout="overlay" aria-pressed="${recordsPatternLayout === "overlay"}">${escape(t("重叠"))}</button></div>`
        + `<div class="preview-switch plot-method" role="group" aria-label="${escape(t("去背景方法"))}"><span class="switch-label">${escape(t("背底"))}</span>${[["none", "不扣除"], ["file", "文件 bkg 列"], ["snip", "SNIP 自动估计"]].map(([val, lbl]) => `<button type="button" data-records-method="${val}" aria-pressed="${options.method === val}" ${val === "file" && !hasFileBkg ? `disabled title="${escape(t("没有可用的 bkg 列"))}"` : ""}>${escape(t(lbl))}</button>`).join("")}</div>`
        + `<label class="plot-window" ${options.background && needsWindow ? "" : "hidden"}><span>${escape(t("窗口"))}</span><select data-records-window>${[0.5, 1, 2, 4].map(val => `<option value="${val}" ${val === options.window ? "selected" : ""}>±${val}${unit}</option>`).join("")}</select></label>`
        + `<label class="overlay-normalize"><input type="checkbox" data-records-normalize ${options.normalize ? "checked" : ""}>${escape(t("归一化"))}</label>`
        + wavelengthHtml
        + exportBtns;

      plotBox.innerHTML = rendered.html;
      legendBox.innerHTML = activeLegendEntries.map(entry => {
        const cond = recordConditionChips(entry.record);
        const groupKey = groupRecords([entry.record])[0]?.key || "";
        return `<div class="pattern-legend-item"><i class="series-swatch series-bg-${entry.slot}"></i><div><strong><button type="button" class="sample-link" data-open="${escape(entry.record.id)}">${escape(recordLabel(entry.record, "sample_id"))}</button></strong><small title="${escape(cond)}">${escape(cond || entry.chosen.name)}</small><small>${escape(entry.chosen.name)}</small></div><button type="button" class="quiet" data-pattern-workspace="${escape(groupKey)}" data-pattern-sample="${escape(entry.record.id)}" data-pattern-file="${escape(entry.chosen.id)}" title="${escape(t("切换至工作台查看"))}">${escape(t("工作台"))}</button></div>`;
      }).join("");
      return;
    }

    // Grid mode
    overlayWrap.hidden = true;
    gridWrap.hidden = false;
    recordsActivePlot = null;

    const totalPages = Math.max(1, Math.ceil(kindRecords.length / RECORDS_GRID_PAGE_SIZE));
    if (recordsPatternGridPage >= totalPages) recordsPatternGridPage = totalPages - 1;
    if (recordsPatternGridPage < 0) recordsPatternGridPage = 0;
    const pageStart = recordsPatternGridPage * RECORDS_GRID_PAGE_SIZE;
    const pageRecords = kindRecords.slice(pageStart, pageStart + RECORDS_GRID_PAGE_SIZE);

    const gridBox = $("records-pattern-grid");
    const pagerBox = $("records-pattern-pager");
    if (totalPages > 1) {
      pagerBox.hidden = false;
      pagerBox.innerHTML = `<span>${escape(t("第 {page} / {total} 页", {page: recordsPatternGridPage + 1, total: totalPages}))}</span><div><button type="button" class="quiet" data-pattern-grid-page="-1" ${recordsPatternGridPage === 0 ? "disabled" : ""}>${escape(t("上一页"))}</button><button type="button" class="quiet" data-pattern-grid-page="1" ${recordsPatternGridPage + 1 >= totalPages ? "disabled" : ""}>${escape(t("下一页"))}</button></div>`;
    } else {
      pagerBox.hidden = true;
      pagerBox.innerHTML = "";
    }

    const cardItems = pageRecords.map((record, idx) => {
      const files = record.files.filter(file => file.kind === kind);
      const chosen = chosenFileForRecord(record, kind, false) || files[0];
      const isText = chosen && TEXT_SPECTRUM_RE.test(chosen.name);
      const isImage = chosen && /\.(png|jpe?g|gif|webp)$/i.test(chosen.name);
      const isTiff = chosen && /\.tiff?$/i.test(chosen.name);
      const inOverlay = chosen && recordsPatternSlots.has(chosen.id);
      const cond = recordConditionChips(record);
      const groupKey = groupRecords([record])[0]?.key || "";
      const fileSelect = files.length > 1
        ? `<select data-pattern-record-file="${escape(record.id)}" aria-label="${escape(recordLabel(record, "sample_id"))}">${files.map(f => `<option value="${escape(f.id)}" ${f.id === chosen.id ? "selected" : ""}>${escape(f.name)}</option>`).join("")}</select>`
        : "";
      const previewHtml = isText
        ? `<span class="muted">${escape(t("正在加载数据图…"))}</span>`
        : isImage
          ? `<img class="pattern-card-img" loading="lazy" src="api/files/${encodeURIComponent(chosen.id)}/preview" alt="${escape(recordLabel(record, "sample_id") + " · " + chosen.name)}">`
          : isTiff
            ? `<canvas class="pattern-card-canvas" data-tiff-file="${escape(chosen.id)}"></canvas>`
            : `<a class="inline-file" href="api/files/${encodeURIComponent(chosen.id)}" download>${escape(chosen.name)}</a>`;
      const overlayBtn = isText
        ? `<button type="button" class="quiet ${inOverlay ? "is-active" : ""}" data-pattern-toggle-overlay="${escape(chosen.id)}">${escape(t(inOverlay ? "已加入叠图" : "加入叠图"))}</button>`
        : "";
      return {
        record,
        chosen,
        isText,
        isTiff,
        slot: idx,
        html: `<article class="pattern-card" data-pattern-card="${escape(record.id)}"><div class="pattern-card-head"><div class="pattern-card-title"><strong><button type="button" class="sample-link" data-open="${escape(record.id)}">${escape(recordLabel(record, "sample_id"))}</button></strong><small title="${escape(chosen.name)}">${escape(chosen.name)}</small></div>${fileSelect}</div>${cond ? `<div class="pattern-card-meta">${escape(cond)}</div>` : ""}<div class="pattern-card-preview" data-card-preview="${escape(chosen.id)}">${previewHtml}</div><div class="pattern-card-actions">${overlayBtn}<button type="button" class="quiet" data-pattern-workspace="${escape(groupKey)}" data-pattern-sample="${escape(record.id)}" data-pattern-file="${escape(chosen.id)}">${escape(t("切换至工作台查看"))}</button></div></article>`,
      };
    });

    gridBox.innerHTML = cardItems.map(item => item.html).join("");

    const asyncTasks = cardItems.filter(item => item.isText || item.isTiff);
    await mapWithConcurrency(asyncTasks, 4, async item => {
      if (version !== recordsPatternVersion || !recordsPatternsOpen || recordsPatternMode !== "grid") return;
      const box = [...gridBox.querySelectorAll("[data-card-preview]")].find(el => el.dataset.cardPreview === item.chosen.id);
      if (!box) return;
      if (item.isText) {
        const data = await previewData(item.chosen.id).catch(() => null);
        if (version !== recordsPatternVersion || !recordsPatternsOpen) return;
        box.innerHTML = data?.points?.length ? miniSpectrumSvg(data, item.slot) : `<span class="muted">${escape(t("无法预览此文件"))}</span>`;
      } else if (item.isTiff) {
        try {
          const res = await fetch(`api/files/${encodeURIComponent(item.chosen.id)}/preview`, {cache: "no-store", headers: {"X-Catalog-Local": "1"}});
          if (!res.ok) throw new Error("fetch failed");
          const buf = await res.arrayBuffer();
          if (version !== recordsPatternVersion || !recordsPatternsOpen) return;
          const decoded = decodeTiff(buf);
          const canvas = box.querySelector("canvas");
          if (canvas && decoded?.width && decoded?.height && decoded?.rgba) {
            canvas.width = decoded.width;
            canvas.height = decoded.height;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              const imgData = typeof ctx.createImageData === "function" ? ctx.createImageData(decoded.width, decoded.height) : new ImageData(decoded.width, decoded.height);
              imgData.data.set(decoded.rgba);
              ctx.putImageData(imgData, 0, 0);
            }
          }
        } catch {
          if (version === recordsPatternVersion && box) box.innerHTML = `<span class="muted">${escape(t("无法预览此文件"))}</span>`;
        }
      }
    });
  }

  async function load({conditional = false} = {}) {
    const version = ++loadVersion;
    const result = await api("api/experiments?compact=1", conditional && lastExperimentsEtag ? {etag: lastExperimentsEtag} : {});
    if (version !== loadVersion) return;
    if (result?.notModified) return;
    if (result._etag) lastExperimentsEtag = result._etag;
    const templateVersions = result.template_versions || {};
    records = (result.experiments || []).map(record => {
      if (!record.template && record.lab_data?.template_revision && !isDatasetRecord(record)) {
        const tpl = templateVersions[record.project_id]?.[String(record.lab_data.template_revision)];
        if (tpl) return {...record, template: tpl};
      }
      return record;
    });
    projects = result.projects;
    kinds = result.kinds;
    templates = result.templates || {};
    conditionOptions = result.condition_options || {};
    I18n.extend(result.translations || {});
    invalidateSearchCache();
    configureCatalog(result.conventions);
    configureProjects(result.project_settings);
    if (result.backup && !backupTimer) { backupStatus = result.backup; renderBackupBadge(); }
    if (Number.isInteger(result.trash_count)) { trashCount = result.trash_count; renderTrashCount(); }
    categoryCounts = result.category_counts && typeof result.category_counts === "object" ? result.category_counts : null;
    const onboarding = result.onboarding;
    // undefined = an older server without the field; then the demo is recognised by its fixed id.
    demoProjectId = Object.hasOwn(result, "demo_project_id") ? result.demo_project_id : undefined;
    if (projectId && !projects.some(project => project.id === projectId)) projectId = projects[0]?.id || "";
    if (!hasSavedProject && projectId === "default" && !records.some(record => (record.project_id || "default") === "default")) {
      const populated = projects.find(project => project.id !== demoProjectId && records.some(record => (record.project_id || "default") === project.id));
      if (populated) projectId = populated.id;
    }
    loaded = true;
    loadError = null;
    renderCatalogOptions();
    renderConditionOptions();
    if (!routeApplied) { applyRoute(); routeApplied = true; routeReplace = true; }
    render();
    if (onboarding && onboarding.empty && !onboarding.done && !onboardingShown && !document.querySelector("dialog[open]")) openOnboarding();
  }

  function renderConditionOptions() {
    const series = editorSeriesValue();
    const scoped = records.filter(record => !projectId || (record.project_id || "default") === projectId);
    for (const [field, label] of [["series", ""], ["precursor", "全部前驱体"], ["solvent", "全部溶剂 / 配体"]]) {
      const values = [...new Set(scoped.flatMap(record => field === "series" ? [record.series] : builtinEnabled(record.project_id, field) ? conditionMembers(record, field) : []).filter(Boolean))].sort((a, b) => compareConditionValues(a, b, language === "en" ? "en" : "zh-CN", field === "solvent" ? "solvent" : "precursor"));
      const options = values.map(value => `<option value="${escape(value)}">${escape(field === "series" ? recordLabel({series: value}, "series") : value)}</option>`).join("");
      if (field === "series") $("series-options").innerHTML = values.map(value => `<option value="${escape(recordLabel({series: value}, "series"))}" data-value="${escape(value)}"></option>`).join("");
      else if (field === "solvent") renderSolventChoices();
      else renderPrecursorChoices();
      const select = $(`filter-${field}`);
      if (select) {
        const current = select.value;
        select.innerHTML = `<option value="" data-i18n="${label}">${t(label)}</option>` + options;
        select.value = values.includes(current) ? current : "";
      }
    }
    setEditorSeries(series);
    renderNumericChoices();
    renderResultOptions(scoped);
  }

  function renderResultOptions(scoped) {
    for (const [field, id, label] of [["phases", "phase", "全部物相"], ["morphologies", "morphology", "全部形貌"]]) {
      const values = [...new Set(scoped.flatMap(record => resultSummary(record)[field]))].sort((a, b) => a.localeCompare(b, language === "en" ? "en" : "zh-CN", {numeric: true}));
      const select = $(`filter-${id}`), current = select.value;
      select.innerHTML = `<option value="">${t(label)}</option>` + values.map(value => `<option value="${escape(value)}">${escape(value)}</option>`).join("");
      select.value = values.includes(current) ? current : "";
      $(`result-${id}-options`).innerHTML = [...new Set([...records.flatMap(record => resultSummary(record)[field]), ...resultDraft[field]])].map(value => `<option value="${escape(value)}"></option>`).join("");
    }
    renderResultTags();
  }

  function renderResultTags() {
    renderPhaseChoices("result-phases", $("editor-project").value, resultDraft.phases);
    $("result-morphologies").innerHTML = resultDraft.morphologies.map(value => `<span class="result-chip"><span>${escape(value)}</span><button type="button" data-remove-result data-result-value="${escape(value)}" aria-label="${escape(t("移除结果标签 {name}", {name: value}))}">×</button></span>`).join("");
  }

  function renderPhaseChoices(id, project, selected, busy = false) {
    const container = $(id);
    const focused = container.contains(document.activeElement) ? document.activeElement.dataset.phaseChoice : undefined;
    const configured = projectEntry(project)?.settings?.phase_presets;
    const presets = Array.isArray(configured) && configured.length ? configured : PHASE_PRESETS.get(project) || [];
    const recorded = records.filter(record => record.project_id === project && !record.archived && !isDatasetRecord(record))
      .flatMap(record => resultSummary(record).phases);
    const suggestions = [...new Set([...presets, ...[...new Set(recorded)].filter(value => !presets.includes(value)).slice(0, 8)])];
    const phases = [...new Set([...suggestions, ...selected])];
    container.innerHTML = phases.map(phase => `<button type="button" class="phase-choice" data-phase-choice="${escape(phase)}" aria-pressed="${selected.includes(phase)}"${busy ? ' aria-disabled="true"' : ""}>${escape(phase)}</button>`).join("");
    if (focused !== undefined) {
      const next = [...container.children].find(button => button.dataset.phaseChoice === focused);
      (next || $(id === "preview-phases" ? "preview-edit-result" : "result-phase-input")).focus({preventScroll: true});
    }
  }

  function previewPhaseSample() {
    if (workspaceView && !$("workspace-detail").hidden && workspaceFile) {
      return workspaceRecords().find(record => record.files.some(file => file.id === workspaceFile));
    }
  }

  function renderPreviewPhases() {
    const record = previewPhaseSample(), picker = $("preview-phase-picker");
    picker.hidden = !record;
    if (!record) return;
    picker.setAttribute("aria-busy", String(previewPhaseSaving));
    $("preview-phase-label").textContent = t("物相 · {sample}", {sample: recordLabel(record, "sample_id")});
    renderPhaseChoices("preview-phases", record.project_id, resultSummary(record).phases, previewPhaseSaving);
    $("preview-phase-help").hidden = !$("preview-phases").children.length;
    $("preview-edit-result").disabled = previewPhaseSaving;
    const message = previewPhaseError?.id === record.id ? previewPhaseError.message : "";
    $("preview-phase-error").hidden = !message;
    $("preview-phase-error").textContent = I18n.translateError(message, language);
  }

  $("preview-edit-result").addEventListener("click", () => {
    const record = previewPhaseSample();
    if (record && !previewPhaseSaving) editResult(record.id);
  });

  $("preview-phases").addEventListener("click", async event => {
    const button = event.target.closest("[data-phase-choice]"), record = previewPhaseSample();
    if (!button || !record || previewPhaseSaving) return;
    const phase = button.dataset.phaseChoice, result = resultSummary(record);
    const phases = result.phases.includes(phase) ? result.phases.filter(value => value !== phase) : [...result.phases, phase];
    if (phases.length > 20) {
      previewPhaseError = {id: record.id, message: "最多选择 20 个物相。"};
      renderPreviewPhases();
      return;
    }
    const changes = {phases: phases.length ? {mode: "set", value: phases} : {mode: "clear"}};
    if (!phases.length && !result.morphologies.length && !result.conclusion) {
      changes.confirmation = {mode: "set", value: result.evidence_ids.length ? "pending" : ""};
    }
    previewPhaseSaving = true;
    previewPhaseError = null;
    renderPreviewPhases();
    try {
      let saved;
      try {
        const payload = {records: [{id: record.id, revision: record.revision}], changes, preview: false};
        const response = await api("api/experiments/bulk", {method: "POST", body: JSON.stringify(payload)});
        saved = response.records?.find(item => item.id === record.id);
        if (!saved) throw new Error("暂未确认物相是否保存，请核对当前物相。");
      } catch (error) {
        if (error.status && error.status < 500) throw error;
        // Check for a committed write when its response was lost.
        const latest = await api("api/experiments").catch(() => null);
        const candidate = latest?.experiments?.find(item => item.id === record.id);
        if (candidate?.revision !== record.revision + 1 ||
            JSON.stringify(resultSummary(candidate).phases) !== JSON.stringify(phases)) {
          throw new Error("暂未确认物相是否保存，请核对当前物相。");
        }
        saved = candidate;
      }
      const current = records.find(item => item.id === saved.id);
      if (current && saved.revision >= current.revision) {
        loadVersion++;
        records = [saved, ...records.filter(item => item.id !== saved.id)];
        renderResultOptions(records.filter(item => !projectId || item.project_id === projectId));
        render({keepWorkspaceControls: true});
      }
      toast(t("已保存 {sample} 的物相。", {sample: recordLabel(saved, "sample_id")}));
    } catch (error) {
      const message = error.status === 409 ? "样品已更新，请核对当前物相后重试。" : error.message;
      previewPhaseError = {id: record.id, message};
      if (error.status === 409) await load().catch(() => {});
      if (previewPhaseSample()?.id !== record.id) toast(I18n.translateError(message, language));
    } finally {
      previewPhaseSaving = false;
      renderPreviewPhases();
    }
  });

  function syncResultConfirmation() {
    const confirmation = $("result-confirmation");
    const hasResult = resultDraft.phases.length || resultDraft.morphologies.length || $("result-conclusion").value.trim() || $("result-evidence-options").querySelector(":checked");
    if (hasResult && !confirmation.value) {
      confirmation.value = "pending";
      resultAutoPending = true;
    } else if (!hasResult && resultAutoPending) {
      if (confirmation.value === "pending") confirmation.value = "";
      resultAutoPending = false;
    }
  }

  function addResultTag(field, choice) {
    const input = $(field === "phases" ? "result-phase-input" : "result-morphology-input"), value = choice ?? input.value.trim();
    if (!value) { input.focus(); return false; }
    if (value.length > 80 || /[\x00-\x1f]/.test(value) || (!resultDraft[field].includes(value) && resultDraft[field].length >= 20)) {
      showError("result-error", "物相和形貌各最多 20 项，每项最多 80 个字符；证据附件最多 100 个。");
      return false;
    }
    if (!resultDraft[field].includes(value)) resultDraft[field].push(value);
    if (choice === undefined) input.value = "";
    $("result-error").hidden = true;
    renderResultTags();
    syncResultConfirmation();
    dirty = true;
    if (choice === undefined) input.focus();
    return true;
  }

  function setResultEditor(record) {
    const result = resultSummary(record || {});
    resultDraft = {phases: result.phases.slice(), morphologies: result.morphologies.slice()};
    resultAutoPending = false;
    $("result-confirmation").value = result.confirmation;
    $("result-conclusion").value = result.conclusion;
    $("result-phase-input").value = "";
    $("result-morphology-input").value = "";
    $("result-error").hidden = true;
    $("result-evidence-options").innerHTML = (record?.files || []).map(file => `<label class="result-evidence-option"><input type="checkbox" data-result-evidence="${escape(file.id)}" ${result.evidence_ids.includes(file.id) ? "checked" : ""}><span class="data-tag">${kindText(file.kind)}</span><span>${escape(file.name)}</span></label>`).join("") || `<p class="field-help" data-i18n="本样品尚无附件，请保存后上传。">${t("本样品尚无附件，请保存后上传。")}</p>`;
    renderResultOptions(records.filter(item => !projectId || item.project_id === projectId));
  }

  function resultHtml(record) {
    const result = resultSummary(record);
    const outcome = OUTCOME_LABELS[record.lab_data?.outcome];
    const rows = (outcome ? `<div><dt>${text("表征结果状态")}</dt><dd>${text(outcome)}</dd></div>` : "") + templateValuesHtml(record, "result");
    const metrics = rows ? `<dl class="result-grid">${rows}</dl>` : "";
    if (!result.confirmation) return metrics || `<p class="field-help">${text("尚未记录结果。")}</p>`;
    const tags = values => values.length ? values.map(value => `<span class="result-chip">${escape(value)}</span>`).join("") : display("");
    const evidence = record.files.filter(file => result.evidence_ids.includes(file.id));
    return metrics + `<dl class="result-grid"><div><dt>${text("物相")}</dt><dd>${tags(result.phases)}</dd></div><div><dt>${text("形貌")}</dt><dd>${tags(result.morphologies)}</dd></div><div><dt>${text("结果确认")}</dt><dd><span class="status ${result.confirmation === "confirmed" ? "result-confirmed" : "pending"}">${escape(resultConfirmation(record, language))}</span></dd></div></dl>${result.conclusion ? `<p class="notes result-conclusion">${escape(result.conclusion)}</p>` : ""}<div class="result-evidence-links"><span class="field-help">${text("关联表征证据")}</span>${evidence.map(file => record.archived ? `<a class="button" href="api/files/${encodeURIComponent(file.id)}" download>${escape(file.name)}</a>` : `<button type="button" class="result-evidence-link" data-result-file="${escape(file.id)}" data-result-record="${escape(record.id)}"><span class="data-tag">${kindText(file.kind)}</span><span>${escape(file.name)}</span></button>`).join("") || `<span class="muted">${text("未关联证据")}</span>`}</div>`;
  }

  function templateValuesHtml(record, section) {
    return storedFields(record, section).filter(field => field.value !== undefined).map(field =>
      `<div><dt>${escape(fieldCaption(field))}</dt><dd>${display(shownValue(field.value))}</dd></div>`).join("");
  }

  function lineageHtml(record) {
    const chain = [];
    for (let row = record; row && !chain.includes(row); row = records.find(item => item.id === row.lab_data?.parent_id)) chain.push(row);
    const children = records.filter(item => item.lab_data?.parent_id === record.id);
    if (chain.length === 1 && !record.lab_data?.treatment && !children.length) return "";
    const link = row => `<button type="button" class="quiet" data-lineage-record="${escape(row.id)}">${escape(row.sample_id)}${row.archived ? " · " + t("已归档") : ""}</button>`;
    return `<section class="lab-lineage"><h3>${text("样品来源与处理")}</h3>
      <ol>${chain.reverse().map(row => `<li>${row.id === record.id ? `<strong>${escape(row.sample_id)}</strong>` : link(row)}${row.lab_data?.treatment ? " · " + escape(row.lab_data.treatment) : ""}</li>`).join("")}</ol>
      ${children.length ? `<div class="lab-actions">${text("派生样品")}${children.map(link).join("")}</div>` : ""}</section>`;
  }

  document.addEventListener("click", event => {
    const link = event.target.closest("[data-lineage-record]");
    if (link && !uploading) openDetail(link.dataset.lineageRecord);
  });

  form.addEventListener("click", event => {
    if (saving) return;
    const add = event.target.closest("[data-add-result]");
    if (add) return void addResultTag(add.dataset.addResult);
    const choice = event.target.closest("[data-phase-choice]");
    if (choice && !resultDraft.phases.includes(choice.dataset.phaseChoice)) return void addResultTag("phases", choice.dataset.phaseChoice);
    const remove = choice || event.target.closest("[data-remove-result]");
    if (!remove) return;
    const field = choice ? "phases" : "morphologies";
    const value = choice ? choice.dataset.phaseChoice : remove.dataset.resultValue;
    resultDraft[field] = resultDraft[field].filter(tag => tag !== value);
    $("result-error").hidden = true;
    renderResultTags();
    syncResultConfirmation();
    dirty = true;
    if (!choice) $("result-morphology-input").focus();
  });
  for (const [id, field] of [["result-phase-input", "phases"], ["result-morphology-input", "morphologies"]]) {
    $(id).addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); if (!saving) addResultTag(field); }
    });
  }
  $("result-conclusion").addEventListener("input", syncResultConfirmation);
  $("result-evidence-options").addEventListener("change", syncResultConfirmation);
  $("result-confirmation").addEventListener("change", () => { resultAutoPending = false; syncResultConfirmation(); });

  function editorSeriesValue() {
    const input = form.elements.namedItem("series");
    // Keep the stored name separate from its translated, editable display.
    if (input.value === input.dataset.label) return input.dataset.value;
    const option = [...$("series-options").options].find(option => option.value === input.value);
    return option?.dataset.value ?? input.value;
  }

  function setEditorSeries(value) {
    const input = form.elements.namedItem("series");
    input.dataset.value = value;
    input.dataset.label = recordLabel({series: value}, "series");
    input.value = input.dataset.label;
  }

  function conditionValues(field) {
    const numeric = field === "temperature" || field === "duration";
    const normalize = value => numeric ? String(Number(value)) : field === "precursor" ? canonicalPrecursor(value) : field === "solvent" ? canonicalSolvent(value) : value;
    const extraSources = field === "solvent" ? (conditionOptions.ligand || []) : field === "precursor" ? records.flatMap(recordPrecursors) : [];
    return [...new Set([...(conditionOptions[field] || []), ...extraSources].filter(value => value !== "" && value !== null && value !== undefined).map(normalize))].sort((a, b) => numeric ? Number(a) - Number(b) : compareConditionValues(a, b, language === "en" ? "en" : "zh-CN", field === "solvent" ? "solvent" : "precursor"));
  }

  function renderNumericChoices() {
    for (const [field, label, unit] of [["temperature", "常用温度", "°C"], ["duration", "常用时间", "min"]]) {
      const input = $(`editor-${field}`), select = $(`${field}-presets`), chips = $(`${field}-quick-chips`);
      const all = conditionValues(field);
      const current = input.value === "" ? "" : String(Number(input.value));
      select.innerHTML = `<option value="">${t(label)}</option>` + all.map(value => `<option value="${value}">${value} ${unit}</option>`).join("");
      select.value = current;
      $(`delete-${field}-option`).disabled = saving || materialSaving || presetSaving || !select.value;
      if (chips) {
        let quick = all;
        if (all.length > 8) {
          const freq = new Map();
          for (const rec of records) {
            if (!rec.archived && rec[field] !== null && rec[field] !== undefined) {
              const key = String(Number(rec[field]));
              freq.set(key, (freq.get(key) || 0) + 1);
            }
          }
          quick = [...all].sort((a, b) => (freq.get(b) || 0) - (freq.get(a) || 0) || Number(a) - Number(b)).slice(0, 8).sort((a, b) => Number(a) - Number(b));
        }
        chips.innerHTML = quick.map(value => `<button type="button" class="numeric-chip ${current === value ? "active" : ""}" data-quick-numeric="${field}" data-value="${escape(value)}" ${saving || materialSaving || presetSaving ? "disabled" : ""}>${escape(value)} ${unit}</button>`).join("");
        chips.hidden = !quick.length;
      }
    }
  }

  function syncConditionActions() {
    const busy = saving || materialSaving || presetSaving;
    for (const control of form.querySelectorAll("[data-delete-solvent], #save-temperature-option, #save-duration-option, #add-solvent, #save-solvent, #add-precursor, #save-precursor, #editor-share-conditions")) control.disabled = busy;
    $("save-record").disabled = busy;
    renderNumericChoices();
  }

  async function deleteConditionOption(field, name) {
    if (!name || saving || materialSaving || presetSaving) return;
    const errorId = field === "solvent" ? "solvent-error" : `${field}-error`;
    presetSaving = true;
    $(errorId).hidden = true;
    syncConditionActions();
    try {
      await api("api/condition-options", {method: "DELETE", body: JSON.stringify({field, name})});
      loadVersion++;
      for (const key of field === "solvent" ? ["solvent", "ligand"] : [field]) conditionOptions[key] = (conditionOptions[key] || []).filter(value => (key === "temperature" || key === "duration" ? String(Number(value)) : value) !== name);
      if (field === "solvent") renderSolventChoices();
      toast(t("已从常用选项删除，已有实验记录保持不变。"));
    } catch (error) { showError(errorId, error.message); }
    finally { presetSaving = false; syncConditionActions(); }
  }

  for (const field of ["temperature", "duration"]) {
    $(`delete-${field}-option`).addEventListener("click", () => deleteConditionOption(field, $(`${field}-presets`).value));
    $(`${field}-presets`).addEventListener("change", event => {
      $(`delete-${field}-option`).disabled = !event.target.value;
      if (event.target.value === "") return;
      $(`editor-${field}`).value = event.target.value;
      $(`editor-${field}`).dispatchEvent(new Event("input", {bubbles: true}));
    });
    $(`editor-${field}`).addEventListener("input", renderNumericChoices);
    $(`save-${field}-option`).addEventListener("click", async () => {
      if (presetSaving || saving || materialSaving) return;
      const input = $(`editor-${field}`), name = input.value;
      if (name === "" || !input.checkValidity()) return showError(`${field}-error`, "请先填写有效的温度或时间，再添加为常用。");
      presetSaving = true;
      $(`${field}-error`).hidden = true;
      syncConditionActions();
      try {
        if (!conditionValues(field).includes(String(Number(name)))) {
          try { await api("api/condition-options", {method: "POST", body: JSON.stringify({field, name})}); }
          catch (error) { if (error.message !== "该名称已存在，请直接选择或使用其他名称。") throw error; }
          (conditionOptions[field] ||= []).push(String(Number(name)));
          loadVersion++;
        }
        renderNumericChoices();
        toast(t("常用条件已保存，下次可直接选择。"));
      } catch (error) { showError(`${field}-error`, error.message); }
      finally {
        presetSaving = false;
        syncConditionActions();
      }
    });
  }

  function selectedSolvents() {
    return [...$("editor-solvents").querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value);
  }

  function selectedPrecursors() {
    return [...$("editor-precursors").querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value);
  }

  function syncPickerLayout(field) {
    const precursor = field === "precursor";
    const box = $(precursor ? "editor-precursors" : "editor-solvents");
    const countBadge = $(`${field}-selected-count`);
    const filterInput = $(`${field}-filter`);
    const toggleBtn = $(`${field}-toggle-more`);
    const emptyHint = $(`${field}-empty-match`);
    if (!box) return;
    const selTray = box.querySelector("[data-selected-tray]");
    const candTray = box.querySelector("[data-candidate-tray]");
    const chosenCount = (precursor ? selectedPrecursors() : selectedSolvents()).length;
    if (countBadge) {
      countBadge.textContent = chosenCount ? t("已选 {count} 项", {count: chosenCount}) : t("未选择");
      countBadge.classList.toggle("is-active", chosenCount > 0);
    }
    if (!selTray || !candTray) {
      if (filterInput) filterInput.hidden = true;
      if (toggleBtn) toggleBtn.hidden = true;
      if (emptyHint) emptyHint.hidden = true;
      if (!precursor && $("toggle-manage-solvents")) $("toggle-manage-solvents").hidden = true;
      return;
    }
    selTray.hidden = !selTray.children.length;
    for (const row of selTray.children) row.classList.remove("is-filtered-out", "is-extra-choice");
    const query = (filterInput?.value || "").trim().toLocaleLowerCase();
    const candRows = [...candTray.children];
    const totalCount = selTray.children.length + candRows.length;
    if (filterInput) filterInput.hidden = totalCount <= 6 && !query;
    for (const row of candRows) {
      const hay = row.dataset.search || row.textContent.toLocaleLowerCase();
      row.classList.toggle("is-filtered-out", Boolean(query) && !hay.includes(query));
    }
    const matching = candRows.filter(row => !row.classList.contains("is-filtered-out"));
    const expanded = precursor ? precursorExpanded : solventExpanded;
    const forceOpen = Boolean(query) || (!precursor && managingSolvents);
    if (!forceOpen && matching.length > CHOICE_COLLAPSE_LIMIT) {
      matching.forEach((row, idx) => row.classList.toggle("is-extra-choice", !expanded && idx >= CHOICE_COLLAPSE_LIMIT));
      if (toggleBtn) {
        toggleBtn.hidden = false;
        toggleBtn.textContent = expanded ? t("收起部分选项") : t("展开其余 {count} 项", {count: matching.length - CHOICE_COLLAPSE_LIMIT});
      }
    } else {
      for (const row of candRows) row.classList.remove("is-extra-choice");
      if (toggleBtn) toggleBtn.hidden = true;
    }
    if (emptyHint) emptyHint.hidden = !(query && !matching.length);
    candTray.hidden = !matching.length;
    if (!precursor && $("toggle-manage-solvents")) {
      const hasDeletable = Boolean(box.querySelector("[data-delete-solvent]"));
      if (!hasDeletable) managingSolvents = false;
      $("toggle-manage-solvents").hidden = !hasDeletable;
      $("toggle-manage-solvents").setAttribute("aria-pressed", String(managingSolvents));
      $("toggle-manage-solvents").textContent = t(managingSolvents ? "完成管理" : "管理常用");
      $("solvent-fieldset")?.classList.toggle("is-managing", managingSolvents);
    }
  }

  function insertOrdered(tray, row) {
    const order = Number(row.dataset.order ?? 0);
    const next = [...tray.children].find(child => Number(child.dataset.order ?? 0) > order);
    if (next) tray.insertBefore(row, next);
    else tray.append(row);
  }

  function renderPrecursorChoices(chosen = selectedPrecursors()) {
    const aliases = new Set(chosen.map(canonicalPrecursor));
    const candidates = conditionValues("precursor").filter(value => !aliases.has(value));
    const all = [...chosen, ...candidates];
    const orderOf = new Map(all.map((value, idx) => [value, idx]));
    const makeOption = (value, isChecked) => {
      const label = canonicalPrecursor(value);
      return `<div class="material-option" data-order="${orderOf.get(value)}" data-search="${escape((value + " " + label).toLocaleLowerCase())}"><label><input type="checkbox" value="${escape(value)}" ${isChecked ? "checked" : ""}><span>${escape(label)}</span></label></div>`;
    };
    if (!chosen.length && !candidates.length) {
      $("editor-precursors").innerHTML = `<span class="muted">${t("尚未记录")}</span>`;
    } else {
      $("editor-precursors").innerHTML = `<div class="choices-selected" data-selected-tray>${chosen.map(value => makeOption(value, true)).join("")}</div><div class="choices-candidates" data-candidate-tray>${candidates.map(value => makeOption(value, false)).join("")}</div>`;
    }
    $("editor-precursor").value = chosen.join(" + ");
    syncPickerLayout("precursor");
  }
  $("editor-precursors").addEventListener("change", event => {
    const target = event.target;
    const isCheckbox = target.type === "checkbox";
    const row = isCheckbox ? target.closest(".material-option") : null;
    const hadFocus = isCheckbox && document.activeElement === target;
    if (isCheckbox) {
      const selTray = $("editor-precursors").querySelector("[data-selected-tray]");
      const candTray = $("editor-precursors").querySelector("[data-candidate-tray]");
      if (row && selTray && candTray) insertOrdered(target.checked ? selTray : candTray, row);
    }
    $("editor-precursor").value = selectedPrecursors().join(" + ");
    syncPickerLayout("precursor");
    if (hadFocus && row && !row.hidden && !row.classList.contains("is-filtered-out") && !row.classList.contains("is-extra-choice")) {
      target.focus({preventScroll: true});
    }
  });

  function materialAmountDraft() {
    return [...$("editor-solvents").querySelectorAll(".material-option")].map(row => ({name: row.querySelector('input[type="checkbox"]').value, amount: row.querySelector('input[type="number"]').value, unit: row.querySelector("select").value}));
  }

  function renderSolventChoices(chosen = selectedSolvents(), amounts = materialAmountDraft()) {
    const common = conditionValues("solvent");
    const rawPresets = new Set([...(conditionOptions.solvent || []), ...(conditionOptions.ligand || [])]);
    const chosenByCanon = new Map();
    for (const value of chosen) chosenByCanon.set(canonicalSolvent(value), value);
    const all = [];
    const seen = new Set();
    for (const value of common) {
      const canon = canonicalSolvent(value);
      const itemValue = chosenByCanon.get(canon) ?? value;
      if (!seen.has(itemValue)) { seen.add(itemValue); all.push(itemValue); }
    }
    for (const value of chosen) {
      if (!seen.has(value)) { seen.add(value); all.push(value); }
    }
    const orderOf = new Map(all.map((value, idx) => [value, idx]));
    const makeRow = value => {
      const selected = chosen.includes(value);
      const canon = canonicalSolvent(value);
      const item = amounts.find(entry => entry.name === value) ?? amounts.find(entry => canonicalSolvent(entry.name) === canon);
      const searchText = [value, canon, ...solventSearchTerms(value)].join(" ").toLocaleLowerCase();
      const presetName = rawPresets.has(value) ? value : rawPresets.has(canon) ? canon : "";
      const unitOptions = ["mL", "mmol", "g"].map(unit => `<option value="${unit}" ${item?.unit === unit ? "selected" : ""}>${unit}</option>`).join("");
      return `<div class="material-option" data-order="${orderOf.get(value)}" data-search="${escape(searchText)}"><label><input type="checkbox" value="${escape(value)}" ${selected ? "checked" : ""}><span>${escape(canon)}</span></label><div class="material-amount" ${selected ? "" : "hidden"}><input type="number" min="0" step="any" value="${escape(item?.amount ?? "")}" placeholder="${t("添加量")}" aria-label="${escape(t("{name} 添加量", {name: canon}))}" ${selected ? "" : "disabled"}><select aria-label="${escape(t("{name} 单位", {name: canon}))}" ${selected ? "" : "disabled"}>${unitOptions}</select></div>${presetName ? `<button type="button" class="remove-preset" data-delete-solvent="${escape(presetName)}" title="${escape(t("从常用删除 {name}", {name: presetName}))}" aria-label="${escape(t("从常用删除 {name}", {name: presetName}))}" ${saving || materialSaving || presetSaving ? "disabled" : ""}>×</button>` : ""}</div>`;
    };
    if (!all.length) {
      $("editor-solvents").innerHTML = `<span class="muted">${t("尚未记录")}</span>`;
    } else {
      $("editor-solvents").innerHTML = `<div class="choices-selected choices-selected-solvents" data-selected-tray>${all.filter(v => chosen.includes(v)).map(makeRow).join("")}</div><div class="choices-candidates" data-candidate-tray>${all.filter(v => !chosen.includes(v)).map(makeRow).join("")}</div>`;
    }
    $("editor-solvent").value = chosen.join(" + ");
    syncPickerLayout("solvent");
  }
  $("editor-solvents").addEventListener("change", event => {
    const target = event.target;
    const isCheckbox = target.type === "checkbox";
    const row = isCheckbox ? target.closest(".material-option") : null;
    const hadFocus = isCheckbox && document.activeElement === target;
    if (isCheckbox && row) {
      const area = row.querySelector(".material-amount");
      area.hidden = !target.checked;
      for (const input of area.querySelectorAll("input,select")) input.disabled = !target.checked;
      const selTray = $("editor-solvents").querySelector("[data-selected-tray]");
      const candTray = $("editor-solvents").querySelector("[data-candidate-tray]");
      if (selTray && candTray) insertOrdered(target.checked ? selTray : candTray, row);
    }
    $("editor-solvent").value = selectedSolvents().join(" + ");
    syncPickerLayout("solvent");
    if (hadFocus && row && !row.hidden && !row.classList.contains("is-filtered-out") && !row.classList.contains("is-extra-choice")) {
      target.focus({preventScroll: true});
    }
  });
  for (const field of ["precursor", "solvent"]) {
    $(`${field}-filter`)?.addEventListener("input", () => syncPickerLayout(field));
    $(`${field}-filter`)?.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
    });
    $(`${field}-toggle-more`)?.addEventListener("click", () => {
      if (field === "precursor") precursorExpanded = !precursorExpanded;
      else solventExpanded = !solventExpanded;
      syncPickerLayout(field);
    });
  }
  $("toggle-manage-solvents")?.addEventListener("click", () => {
    managingSolvents = !managingSolvents;
    syncPickerLayout("solvent");
  });
  form.addEventListener("click", event => {
    const quick = event.target.closest("[data-quick-numeric]");
    if (quick && !saving && !materialSaving && !presetSaving) {
      const field = quick.dataset.quickNumeric, input = $(`editor-${field}`);
      input.value = quick.dataset.value;
      input.dispatchEvent(new Event("input", {bubbles: true}));
      return;
    }
    const jump = event.target.closest("[data-editor-jump]");
    if (jump) {
      for (const btn of $("editor-nav")?.querySelectorAll("[data-editor-jump]") || []) {
        btn.setAttribute("aria-current", btn === jump ? "true" : "false");
      }
      $(jump.dataset.editorJump)?.scrollIntoView({behavior: "smooth", block: "start"});
    }
  });
  let editorSpyRaf = 0;
  function syncEditorNavSpy() {
    editorSpyRaf = 0;
    const dlg = $("editor"), nav = $("editor-nav");
    if (!dlg?.open || !nav) return;
    const body = dlg.querySelector(".dialog-body");
    const buttons = [...nav.querySelectorAll("[data-editor-jump]")];
    if (!body || !buttons.length) return;
    const bodyRect = body.getBoundingClientRect();
    const navH = nav.getBoundingClientRect().height || 0;
    const anchor = bodyRect.top + navH + 28;
    let activeId = buttons[0].dataset.editorJump;
    for (const btn of buttons) {
      const sec = $(btn.dataset.editorJump);
      if (!sec || sec.hidden) continue;
      if (sec.getBoundingClientRect().top <= anchor) activeId = btn.dataset.editorJump;
    }
    for (const btn of buttons) {
      btn.setAttribute("aria-current", btn.dataset.editorJump === activeId ? "true" : "false");
    }
  }
  $("editor")?.querySelector(".dialog-body")?.addEventListener("scroll", () => {
    if (!editorSpyRaf) editorSpyRaf = requestAnimationFrame(syncEditorNavSpy);
  }, {passive: true});
  $("editor-solvents").addEventListener("click", event => {
    const button = event.target.closest("[data-delete-solvent]");
    if (button) deleteConditionOption("solvent", button.dataset.deleteSolvent);
  });
  let materialSaving = false;
  for (const field of ["precursor", "solvent"]) {
    const precursor = field === "precursor";
    const selected = precursor ? selectedPrecursors : selectedSolvents;
    const renderChoices = precursor ? renderPrecursorChoices : renderSolventChoices;
    const add = $(`add-${field}`), save = $(`save-${field}`), cancel = $(`cancel-${field}`);
    const input = $(`new-${field}-name`), panel = $(`new-${field}-panel`), errorId = `${field}-error`;
    const closePanel = () => {
      panel.hidden = true;
      add.setAttribute("aria-expanded", "false");
      add.focus();
    };
    add.addEventListener("click", () => {
      panel.hidden = false;
      add.setAttribute("aria-expanded", "true");
      $(errorId).hidden = true;
      input.focus();
    });
    cancel.addEventListener("click", closePanel);
    input.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); save.click(); }
    });
    save.addEventListener("click", async () => {
      if (materialSaving || presetSaving || saving) return;
      const name = input.value.trim();
      if (!name || name.length > 250 || /[\u0000-\u001f]/.test(name)) return showError(errorId, "条件选项不能为空，最多 250 个字符，不能包含控制字符。");
      const canonicalize = precursor ? canonicalPrecursor : canonicalSolvent;
      const key = canonicalize(name);
      const existing = selected().find(value => canonicalize(value) === key) ?? conditionValues(field).find(value => canonicalize(value) === key);
      const choice = existing ?? name;
      if (selected().length >= 20 && !selected().includes(choice)) return showError(errorId, precursor
        ? "请选择最多 20 项前驱体，每个名称最多 250 个字符。"
        : "请选择最多 20 项溶剂 / 配体，每个名称最多 250 个字符。");
      materialSaving = true;
      syncConditionActions();
      $(errorId).hidden = true;
      panel.setAttribute("aria-busy", "true");
      input.disabled = cancel.disabled = true;
      save.textContent = t("正在保存…");
      try {
        if (!existing) {
          try {
            await api("api/condition-options", {method: "POST", body: JSON.stringify({field, name})});
          } catch (error) {
            if (error.message !== "该名称已存在，请直接选择或使用其他名称。") {
              if (error.status && error.status < 500) throw error;
              const controller = new AbortController();
              const check = setTimeout(() => controller.abort(), 3000);
              const latest = await api("api/condition-options", {signal: controller.signal}).catch(() => null);
              clearTimeout(check);
              if (!latest?.condition_options?.[field]?.includes(name)) throw error;
            }
          }
          conditionOptions[field] = [...new Set([...(conditionOptions[field] || []), name])];
          loadVersion++;
        }
        const filterInput = $(`${field}-filter`);
        if (filterInput) filterInput.value = "";
        renderChoices([...new Set([...selected(), choice])]);
        individualConditions.add(precursor ? "precursors" : "materials");
        dirty = true;
        input.value = "";
        closePanel();
      } catch (error) {
        showError(errorId, error.message);
      } finally {
        materialSaving = false;
        panel.setAttribute("aria-busy", "false");
        input.disabled = cancel.disabled = false;
        save.textContent = t("添加并选择");
        syncConditionActions();
        (panel.hidden ? add : input).focus();
      }
    });
  }

  function renderCatalogOptions() {
    const projectOptions = projects.map(project => `<option value="${escape(project.id)}">${escape(projectLabel(project.id))}</option>`).join("");
    const editorProject = $("editor-project").value;
    $("project-select").innerHTML = `<option value="">${t("全部项目")}</option>` + projectOptions;
    $("project-select").value = projectId;
    $("editor-project").innerHTML = projectOptions;
    $("editor-project").value = editorProject || projectId || projects[0]?.id || "default";
    const kindOptions = kinds.map(kind => `<option value="${escape(kind)}">${escape(I18n.dataKind(kind, language))}</option>`).join("");
    for (const id of ["filter-kind", "upload-kind", "workspace-upload-kind"]) {
      const select = $(id);
      if (!select) continue;
      const value = select.value;
      select.innerHTML = (id === "filter-kind" ? `<option value="">${t("全部类型")}</option>` : "") + kindOptions +
        (id === "filter-kind" ? `<option value="none">${t("未关联文件")}</option>` : "");
      select.value = kinds.includes(value) || (id === "filter-kind" && value === "none") ? value : id === "filter-kind" ? "" : kinds[0];
    }
    if ($("catalog-dialog").open) renderCatalogDialog();
  }

  function selectProject(value) {
    if (projectId !== value) {
      workspaceKey = ""; workspaceSample = ""; workspaceFile = ""; chartCondition = null; keyFilterState.clear(); keyFilterSignature = "";
    }
    hasSavedProject = true;
    projectId = value;
    $("project-select").value = value;
    try { localStorage.setItem("catalog-project", value); } catch {}
    selected.clear();
    renderConditionOptions();
    render();
  }

  function renderCatalogDialog() {
    const isProject = catalogType === "projects";
    const isCategory = catalogType === "categories";
    $("catalog-title").textContent = t(isProject ? "新建项目" : "数据类别");
    $("catalog-help").textContent = t(isProject ? "每个项目分别管理实验编号、样品和数据。" : "类别用于标记附件，所有项目均可选择。");
    $("catalog-name-label").textContent = t(isProject ? "项目名称" : "类别名称");
    $("catalog-name").maxLength = 80;
    $("catalog-name").placeholder = t(isProject ? "例如 电催化 / 纳米材料" : "例如 Raman / UV-Vis");
    $("catalog-items").classList.toggle("category-manager", isCategory);
    $("catalog-items").innerHTML = isProject ? projects.map(project => `<button type="button" data-catalog-value="${escape(project.id)}">${escape(projectLabel(project.id))}</button>`).join("") :
      kinds.map(kind => `<div class="category-row"><button type="button" data-catalog-value="${escape(kind)}">${kindText(kind)}</button><small>${t("{count} 个附件", {count: categoryCount(kind)})}</small><button type="button" class="quiet danger" data-delete-category="${escape(kind)}" aria-label="${escape(t("删除 {kind}", {kind: I18n.dataKind(kind, language)}))}" ${kinds.length === 1 ? "disabled" : ""}>${t("删除")}</button></div>`).join("");
    $("category-delete-panel").hidden = !deletingCategory || !isCategory;
    if (deletingCategory && isCategory) {
      const count = categoryCount(deletingCategory), value = $("category-replacement").value;
      $("category-delete-title").textContent = t("删除 {kind}", {kind: I18n.dataKind(deletingCategory, language)});
      const trashed = categoryTrashed(deletingCategory);
      $("category-delete-help").textContent = (count ? t("该类别在所有项目（含归档）中共有 {count} 个附件。选择接收类别后删除，文件保留。", {count}) : t("该类别没有附件，删除后将从筛选和上传选项中移除。"))
        + (trashed ? " " + t("其中 {count} 个在回收站，也会改为接收类别。", {count: trashed}) : "");
      $("category-replacement-label").hidden = !count;
      $("category-replacement").innerHTML = `<option value="">${t("请选择接收类别")}</option>` + kinds.filter(kind => kind !== deletingCategory).map(kind => `<option value="${escape(kind)}">${escape(I18n.dataKind(kind, language))}</option>`).join("");
      $("category-replacement").value = value !== deletingCategory && kinds.includes(value) ? value : "";
    }
    if (catalogSaving) for (const control of $("catalog-form").querySelectorAll("button,input,select")) control.disabled = true;
  }

  // Server counts cover every project, archived records and the trash; the local fallback only sees active files.
  function categoryTrashed(kind) {
    return Number(categoryCounts?.[kind]?.trashed) || 0;
  }
  function categoryCount(kind) {
    const counted = categoryCounts?.[kind];
    if (counted) return (Number(counted.active) || 0) + (Number(counted.trashed) || 0);
    return records.reduce((sum, record) => sum + record.files.filter(file => file.kind === kind).length, 0);
  }

  function openCatalog(type, target) {
    catalogType = type;
    catalogTarget = target;
    deletingCategory = "";
    $("catalog-name").value = "";
    $("catalog-error").hidden = true;
    renderCatalogDialog();
    showModalDialog($("catalog-dialog"));
    $("catalog-name").focus();
  }

  function chooseCatalogItem(value) {
    $(catalogTarget).value = value;
    if (catalogTarget === "project-select") selectProject(value);
    if (catalogTarget === "editor-project") changeEditorProject();
    if (catalogTarget.startsWith("editor-")) dirty = true;
    if (catalogTarget === "upload-kind") detailUploadKindTouched = true;
    if (catalogTarget === "workspace-upload-kind") workspaceUploadKindTouched = true;
    if (catalogTarget === "filter-kind") {
      if (workspaceView) workspaceKind = value;
      else dashboardTab = "records";
      render();
    }
    $("catalog-dialog").close();
    $(catalogTarget).focus();
  }

  $("catalog-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (catalogSaving) return;
    catalogSaving = true;
    $("save-catalog").disabled = true;
    $("catalog-error").hidden = true;
    renderCatalogDialog();
    try {
      const payload = {name: $("catalog-name").value};
      const result = await api(`api/${catalogType}`, {method: "POST", body: JSON.stringify(payload)});
      if (result.project) projects.push(result.project); else kinds.push(result.kind);
      renderCatalogOptions();
      chooseCatalogItem(result.project?.id || result.kind);
      toast(t(result.project ? "项目已添加。" : "数据类别已添加。"));
    } catch (error) { showError("catalog-error", error.message); }
    finally {
      catalogSaving = false;
      for (const control of $("catalog-form").querySelectorAll("button,input,select")) control.disabled = false;
      renderCatalogDialog();
    }
  });
  $("catalog-items").addEventListener("click", event => {
    if (catalogSaving) return;
    const remove = event.target.closest("[data-delete-category]");
    if (remove) {
      deletingCategory = remove.dataset.deleteCategory;
      $("category-replacement").value = "";
      $("catalog-error").hidden = true;
      renderCatalogDialog();
      (categoryCount(deletingCategory) ? $("category-replacement") : $("confirm-delete-category")).focus();
      const chosen = deletingCategory;
      load().then(() => { if (deletingCategory === chosen && $("catalog-dialog").open) renderCatalogDialog(); }).catch(() => {});
      return;
    }
    const button = event.target.closest("[data-catalog-value]");
    if (button && !catalogSaving) chooseCatalogItem(button.dataset.catalogValue);
  });
  $("cancel-delete-category").addEventListener("click", () => { deletingCategory = ""; renderCatalogDialog(); });
  $("confirm-delete-category").addEventListener("click", async () => {
    if (catalogSaving || !deletingCategory) return;
    const replacement = $("category-replacement").value;
    if (categoryCount(deletingCategory) && !replacement) return showError("catalog-error", "请选择其他类别接收附件。");
    catalogSaving = true;
    $("catalog-error").hidden = true;
    renderCatalogDialog();
    try {
      await api("api/categories", {method: "DELETE", body: JSON.stringify({name: deletingCategory, replacement})});
      deletingCategory = "";
      await load();
      if ($("detail").open) $("detail-content").querySelector(".files-list").innerHTML = (record => fileListHtml(record.files, !record.archived))(records.find(record => record.id === detailId));
      toast(t("类别已删除，附件文件完整保留。"));
    } catch (error) { showError("catalog-error", error.message); }
    finally {
      catalogSaving = false;
      for (const control of $("catalog-form").querySelectorAll("button,input,select")) control.disabled = false;
      renderCatalogDialog();
      if (!deletingCategory) $("catalog-name").focus();
    }
  });
  for (const id of ["close-catalog", "cancel-catalog"]) $(id).addEventListener("click", () => { if (!catalogSaving) $("catalog-dialog").close(); });
  $("catalog-dialog").addEventListener("cancel", event => { if (catalogSaving) event.preventDefault(); });
  $("project-select").addEventListener("change", event => selectProject(event.target.value));
  $("add-project").addEventListener("click", () => openCatalog("projects", "project-select"));
  $("editor-add-project").addEventListener("click", () => openCatalog("projects", "editor-project"));
  $("manage-categories").addEventListener("click", () => openCatalog("categories", "filter-kind"));

  function showError(id, message) {
    const target = $(id);
    target.dataset.error = message;
    target.textContent = I18n.translateError(message, language);
    target.hidden = false;
    target.scrollIntoView({block: "nearest"});
  }

  function addCondition(condition = {name: "", value: "", unit: ""}) {
    const row = document.createElement("div");
    row.className = "extra-row";
    row.innerHTML = `<input data-key="name" required maxlength="250" data-i18n-aria-label="自定义条件名称" data-i18n-placeholder="条件名称" value="${escape(condition.name)}"><input data-key="value" maxlength="250" data-i18n-aria-label="自定义条件值" data-i18n-placeholder="数值或内容" value="${escape(condition.value)}"><input data-key="unit" maxlength="250" data-i18n-aria-label="自定义条件单位" data-i18n-placeholder="单位" value="${escape(condition.unit)}"><button type="button" data-i18n-aria-label="移除此条件">×</button>`;
    I18n.apply(row, language);
    row.querySelector("button").addEventListener("click", () => { row.remove(); dirty = true; });
    $("extra-conditions").append(row);
  }

  function editorTemplateFields(values = {}) {
    const createField = field => {
      const value = values[field.key];
      const key = `data-template-value="${escape(field.key)}"`;
      const label = escape(fieldCaption(field)) + (field.required ? " *" : "");
      const input = field.type === "multi" || field.type === "single" ?
        `<select ${key} ${field.type === "multi" ? 'multiple size="4"' : ""}>${field.type === "single" ? `<option value="" data-i18n="尚未记录">${t("尚未记录")}</option>` : ""}${field.options.map(option => `<option ${(Array.isArray(value) ? value.includes(option) : value === option) ? "selected" : ""}>${escape(option)}</option>`).join("")}</select>` :
        `<input ${key} ${field.type === "number" ? 'type="number" step="any"' : 'maxlength="250"'} value="${escape(value)}">`;
      return `<label><span>${label}</span>${input}</label>`;
    };
    $("editor-template-info").textContent = editorTemplate ? `${editorTemplate.name} · v${editorTemplate.revision}` : "";
    for (const [section, id] of [["condition", "editor-template-conditions"], ["result", "editor-template-results"]]) {
      $(id).innerHTML = (editorTemplate?.fields || []).filter(field => field.section === section).map(createField).join("");
      I18n.apply($(id), language);
    }
    $("editor-template-section").hidden = !$("editor-template-conditions").children.length;
  }

  function editorParents(parentId = "") {
    const options = records.filter(row => row.project_id === editorLabProject && row.id !== editId && !isDatasetRecord(row))
      .sort((a, b) => compareExperimentNo(a.sample_id, b.sample_id));
    $("editor-parent").innerHTML = `<option value="" data-i18n="无来源样品">${t("无来源样品")}</option>` + options.map(row =>
      `<option value="${escape(row.id)}">${escape(row.sample_id)}${row.archived ? " · " + t("已归档") : ""}</option>`).join("");
    $("editor-parent").value = parentId;
  }

  function resetLabEditor(record, duplicate) {
    editorDataset = Boolean(record && !duplicate && isDatasetRecord(record));
    editorCopyFrom = duplicate && record?.template ? record.id : "";
    editorLabProject = $("editor-project").value;
    editorTemplate = editorDataset ? null : (record?.template || (!editId ? templates[editorLabProject] || null : null));
    $("editor-use-template-row").hidden = editorDataset || !editId || Boolean(record?.template) || !templates[editorLabProject];
    $("editor-use-template").checked = false;
    const details = record?.lab_data || {};
    const values = {...details.values};
    if (duplicate) for (const field of editorTemplate?.fields || []) if (field.section === "result") delete values[field.key];
    $("editor-lineage").hidden = editorDataset;
    editorTemplateFields(values);
    editorParents(duplicate ? "" : details.parent_id || "");
    $("editor-treatment").value = duplicate ? "" : details.treatment || "";
    $("editor-outcome").value = duplicate ? "" : details.outcome || "";
  }

  function applyEditorFields() {
    const project = $("editor-project").value || projectId || projects[0]?.id || "default";
    for (const element of $("editor").querySelectorAll("[data-i18n]")) {
      const mapping = FIELD_TEXT_KEYS[element.dataset.i18n];
      if (!mapping) continue;
      const custom = builtinCustomLabel(project, mapping[0], language);
      element.textContent = custom ? t(mapping[1], {label: custom}) : t(element.dataset.i18n);
    }
    const wrappers = {precursor: $("editor-precursors")?.closest("fieldset"), temperature: document.querySelector('label[for="editor-temperature"]')?.parentElement,
      duration: document.querySelector('label[for="editor-duration"]')?.parentElement, materials: $("editor-solvents")?.closest("fieldset")};
    for (const [field, element] of Object.entries(wrappers)) if (element) element.hidden = !builtinEnabled(project, field);
    const anyCondition = ["precursor", "temperature", "duration", "materials"].some(field => builtinEnabled(project, field));
    if ($("editor-sec-conditions")) $("editor-sec-conditions").hidden = !anyCondition;
    if ($("editor-nav")) {
      const condBtn = $("editor-nav").querySelector('[data-editor-jump="editor-sec-conditions"]');
      if (condBtn) condBtn.hidden = !anyCondition;
    }
  }

  function changeEditorProject() {
    if ($("editor-project").value === editorLabProject) return;
    const current = records.find(item => item.id === editId);
    if (current?.lab_data?.template_revision) {
      $("editor-project").value = editorLabProject;
      showError("form-error", "使用项目模板的样品不能移到其他项目。");
      return;
    }
    if (($("editor-parent").value || [...form.querySelectorAll("[data-template-value]")].some(input => input.value)) &&
        !confirm(t("切换项目会清空当前模板值和来源样品。继续吗？"))) {
      $("editor-project").value = editorLabProject;
      return;
    }
    editorLabProject = $("editor-project").value;
    applyEditorFields();
    editorCopyFrom = "";
    editorTemplate = editorDataset || editId ? null : templates[editorLabProject] || null;
    $("editor-use-template").checked = false;
    $("editor-use-template-row").hidden = editorDataset || !editId || !templates[editorLabProject];
    editorTemplateFields();
    editorParents();
    renderResultTags();
    updateSharedDraft();
  }
  $("editor-project").addEventListener("change", changeEditorProject);
  $("editor-use-template").addEventListener("change", () => {
    if (!$("editor-use-template").checked && [...form.querySelectorAll("[data-template-value]")].some(input => input.value) &&
        !confirm(t("切换模板会清空当前模板值。继续吗？"))) {
      $("editor-use-template").checked = true;
      return;
    }
    editorTemplate = $("editor-use-template").checked ? templates[editorLabProject] : null;
    editorTemplateFields();
  });

  function readLabEditor() {
    const values = {};
    for (const input of form.querySelectorAll("[data-template-value]")) {
      const value = input.multiple ? [...input.selectedOptions].map(option => option.value) : input.value.trim();
      if (value.length) values[input.dataset.templateValue] = input.type === "number" ? Number(value) : value;
    }
    return compactLabData({template_revision: editorTemplate?.revision || 0, values,
      parent_id: $("editor-parent").value, treatment: $("editor-treatment").value.trim(), outcome: $("editor-outcome").value});
  }

  function sharedConditionsUrl(project, number) {
    return "api/experiment-defaults?" + new URLSearchParams({project_id: project, experiment_no: number});
  }

  function editorSharedUrl() {
    const project = $("editor-project").value, sample = form.elements.namedItem("sample_id").value.trim();
    const number = form.elements.namedItem("experiment_no").value.trim() || inferredExperimentNo(sample);
    return project && number && !editorDataset && !records.find(row => row.id === editId)?.archived
      ? sharedConditionsUrl(project, canonicalExperimentNo(number, project).toLowerCase()) : "";
  }

  function prefillSharedConditions(defaults = {}) {
    if (!individualConditions.has("precursors")) renderPrecursorChoices(defaults.precursors || []);
    if (!individualConditions.has("temperature")) $("editor-temperature").value = defaults.temperature ?? "";
    if (!individualConditions.has("materials")) renderSolventChoices(defaults.materials?.solvents || [], defaults.materials?.material_amounts || []);
    renderNumericChoices();
    return (!individualConditions.has("precursors") && Boolean(defaults.precursors?.length)) ||
      (!individualConditions.has("temperature") && defaults.temperature != null) ||
      (!individualConditions.has("materials") && Boolean(defaults.materials?.solvents.length));
  }

  function renderSharedDraft() {
    const hint = $("editor-inherited-conditions");
    hint.hidden = !editorShared?.hint;
    hint.textContent = editorShared?.hint ? t(editorShared.hint) : "";
    $("editor-shared-conditions").hidden = !editorShared?.info?.token;
    if (!saving) $("save-record").textContent = t($("editor-share-conditions").checked ? "保存并更新共用条件" : "保存实验");
  }

  function updateSharedDraft() {
    const url = editorSharedUrl();
    if (editorShared?.url !== url) {
      if (editorShared?.info && !editId) prefillSharedConditions();
      editorShared = {url};
      $("editor-share-conditions").checked = false;
      renderSharedDraft();
    }
    if (!url) return null;
    const state = editorShared;
    if (!state.request) {
      state.request = api(url).then(result => {
        if (!form.isConnected || state !== editorShared || url !== editorSharedUrl() || !$("editor").open) {
          state.request = null;
          return null;
        }
        if (!result.conditions) return null;
        state.info = result;
        state.hint = !editId && prefillSharedConditions(result.conditions) ? "已预填本实验的共用条件，可以单独修改。" : "";
        renderSharedDraft();
        return result;
      }, () => {
        state.request = null;
        if (form.isConnected && state === editorShared && url === editorSharedUrl() && $("editor").open) {
          state.hint = "暂时无法读取本实验的共用条件。";
          renderSharedDraft();
        }
        return null;
      });
    }
    return state.request;
  }

  $("editor-share-conditions").addEventListener("change", renderSharedDraft);

  function edit(record = null, duplicate = false, experimentNo = "", targetProject = projectId || projects[0]?.id || "default") {
    if ($("detail").open) $("detail").close();
    form.reset();
    precursorExpanded = false;
    solventExpanded = false;
    managingSolvents = false;
    for (const field of ["precursor", "solvent"]) {
      $(`new-${field}-panel`).hidden = true;
      $(`new-${field}-name`).value = "";
      if ($(`${field}-filter`)) $(`${field}-filter`).value = "";
      $(`${field}-error`).hidden = true;
      $(`add-${field}`).setAttribute("aria-expanded", "false");
    }
    $("editor-project").value = record?.project_id || targetProject;
    editId = record && !duplicate ? record.id : null;
    editRevision = record && !duplicate ? record.revision : null;
    editorShared = null;
    individualConditions.clear();
    if (duplicate) for (const field of ["precursors", "temperature", "materials"]) individualConditions.add(field);
    editorTitle = duplicate ? "复制条件，新建实验" : editId ? "编辑实验" : experimentNo ? "添加样品" : "新建实验";
    $("editor-title").textContent = t(editorTitle);
    $("extra-conditions").innerHTML = "";
    $("form-error").hidden = true;
    for (const field of ["temperature", "duration"]) $(`${field}-error`).hidden = true;
    if (record) {
      for (const key of ["sample_id", "experiment_no", "series", "experiment_date", "status", "temperature", "duration", "solvent", "notes"]) {
        const input = form.elements.namedItem(key), value = record[key] ?? "";
        // Stored spellings (aliases of a configured name) must stay selectable, or saving would silently clear them.
        if (input.tagName === "SELECT" && value !== "" && ![...input.options].some(option => option.value === value)) input.add(new Option(value, value));
        input.value = value;
      }
      record.extra_conditions.forEach(addCondition);
      if (duplicate) {
        for (const key of ["sample_id", "experiment_no", "experiment_date", "notes"]) form.elements.namedItem(key).value = "";
        form.elements.namedItem("status").value = "待补全";
      }
    }
    setEditorSeries(record?.series || "");
    renderPrecursorChoices(record ? recordPrecursors(record) : []);
    renderSolventChoices(record ? recordSolvents(record) : [], record?.material_amounts || []);
    renderNumericChoices();
    setResultEditor(record && !duplicate ? record : null);
    resetLabEditor(record, duplicate);
    if (experimentNo) form.elements.namedItem("experiment_no").value = experimentNo;
    syncEditorNotes(true);
    dirty = false;
    applyEditorFields();
    for (const [idx, btn] of [...($("editor-nav")?.querySelectorAll("[data-editor-jump]") || [])].entries()) {
      btn.setAttribute("aria-current", idx === 0 ? "true" : "false");
    }
    showModalDialog($("editor"));
    updateSharedDraft();
    form.elements.namedItem("sample_id").focus();
  }

  function closeEditor() {
    if (saving || materialSaving || presetSaving) return;
    if (!dirty || confirm(t("这条实验还有未保存的修改，确定放弃修改吗？"))) {
      dirty = false;
      $("editor").close();
    }
  }

  function syncEditorNotes(reset = false) {
    const original = form.elements.namedItem("notes").value;
    const translated = I18n.notesText(original, language);
    const preview = translated !== original;
    $("editor-notes-preview").textContent = translated;
    $("editor-notes-preview").hidden = !preview;
    $("editor-notes-help").hidden = !preview;
    $("editor-notes-original").querySelector("summary").hidden = !preview;
    if (!preview || reset) $("editor-notes-original").open = !preview;
  }

  function trackConditionDraft(event) {
    const input = event.target;
    if (input.matches("#editor-temperature")) individualConditions.add("temperature");
    else if (input.closest("#editor-precursors")) individualConditions.add("precursors");
    else if (input.closest("#editor-solvents") && input.matches("input,select")) individualConditions.add("materials");
  }
  form.addEventListener("input", event => {
    if (event.target.matches(".choice-filter-input")) return;
    dirty = true;
    trackConditionDraft(event);
    if (event.target === form.elements.namedItem("notes")) syncEditorNotes();
  });
  form.addEventListener("change", event => {
    if (event.target.matches(".choice-filter-input")) return;
    dirty = true;
    trackConditionDraft(event);
    if (event.target.matches("[name=sample_id],[name=experiment_no]")) updateSharedDraft();
  });

  async function persistRecord(payload) {
    try {
      const result = await api(editId ? `api/experiments/${encodeURIComponent(editId)}` : "api/experiments", {method: editId ? "PUT" : "POST", body: JSON.stringify(payload)});
      if (result.record) {
        if (result.condition_options) conditionOptions = result.condition_options;
        return result;
      }
      throw new Error("保存已提交，但未取得确认记录。请保留当前内容。");
    } catch (error) {
      // A response can be lost after commit; confirm identical content without retrying the write.
      if (payload.shared_token && error.status && error.status < 500) throw error;
      try {
        const latest = await api("api/experiments");
        if (latest.templates) templates = latest.templates;
        const record = latest.experiments.find(row => editId ? row.id === editId : row.project_id === payload.project_id && row.sample_id.toLowerCase() === payload.sample_id.trim().toLowerCase());
        if (record && recordMatchesPayload(record, payload)) {
          if (payload.shared_token) {
            const group = await api(sharedConditionsUrl(record.project_id, record.experiment_no));
            if (group.last_save !== `${payload.shared_token}:${record.id}`) throw error;
          }
          if (latest.condition_options) conditionOptions = latest.condition_options;
          return {record, records: payload.shared_token ? latest.experiments : [record]};
        }
      } catch {}
      throw error;
    }
  }
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (saving || materialSaving || presetSaving) return;
    if (editorShared?.url !== editorSharedUrl()) updateSharedDraft();
    const payload = Object.fromEntries(new FormData(form));
    const date = document.createElement("input");
    date.type = "date";
    date.value = payload.experiment_date;
    if (date.value !== payload.experiment_date || (payload.experiment_date && !/^\d{4}-\d{2}-\d{2}$/.test(payload.experiment_date))) return showError("form-error", "实验日期格式应为 YYYY-MM-DD。");
    payload.series = editorSeriesValue();
    payload.precursors = selectedPrecursors();
    if (payload.precursors.length > 20) return showError("precursor-error", "请选择最多 20 项前驱体，每个名称最多 250 个字符。");
    payload.solvents = selectedSolvents();
    payload.material_amounts = materialAmountDraft().filter(item => payload.solvents.includes(item.name) && item.amount !== "").map(item => ({...item, amount: Number(item.amount)}));
    payload.ligand = "";
    for (const key of ["temperature", "duration"]) payload[key] = payload[key] === "" ? null : Number(payload[key]);
    payload.extra_conditions = [...$("extra-conditions").children].map(row => Object.fromEntries([...row.querySelectorAll("input")].map(input => [input.dataset.key, input.value])));
    for (const [field, id] of [["phases", "result-phase-input"], ["morphologies", "result-morphology-input"]]) {
      if ($(id).value.trim() && !addResultTag(field)) return;
    }
    syncResultConfirmation();
    payload.result_summary = {phases: resultDraft.phases.slice(), morphologies: resultDraft.morphologies.slice(), confirmation: $("result-confirmation").value,
      conclusion: $("result-conclusion").value, evidence_ids: [...$("result-evidence-options").querySelectorAll(":checked")].map(input => input.dataset.resultEvidence)};
    payload.lab_data = readLabEditor();
    if (!editId && !editorDataset && !payload.lab_data.template_revision) payload.lab_data.template_revision = 0;
    if (editorCopyFrom) payload.copy_from = editorCopyFrom;
    if (editId) payload.revision = editRevision;
    const currentGroup = editorShared?.url === editorSharedUrl() ? editorShared.info : null;
    if ($("editor-share-conditions").checked) {
      if (!currentGroup?.token) {
        updateSharedDraft();
        return showError("form-error", "请先读取本实验的共用条件。");
      }
      payload.shared_token = currentGroup.token;
    } else if (!editId && !currentGroup && !editorDataset) {
      // Save can be pressed before the default lookup returns. The server inherits omitted fields.
      if (!individualConditions.has("precursors") && !payload.precursors.length) {
        delete payload.precursor;
        delete payload.precursors;
      }
      if (!individualConditions.has("temperature") && payload.temperature === null) delete payload.temperature;
      if (!individualConditions.has("materials") && !payload.solvents.length) {
        for (const field of ["solvent", "solvents", "ligand", "material_amounts"]) delete payload[field];
      }
    }
    saving = true;
    $("language-switch").disabled = true;
    syncConditionActions();
    $("save-record").textContent = t("正在保存…");
    $("form-error").hidden = true;
    try {
      const result = await persistRecord(payload), saved = result.record;
      editId = saved.id;
      editRevision = saved.revision;
      loadVersion++;
      const updated = new Map((result.records || [saved]).map(record => [record.id, record]));
      records = [...updated.values(), ...records.filter(record => !updated.has(record.id))];
      dirty = false;
      renderConditionOptions();
      selectProject(payload.project_id);
      if (workspaceView) {
        workspaceKey = groupRecords(records).find(group => group.records.some(record => record.id === saved.id))?.key || "";
        workspaceSample = saved.id;
        render();
      }
      $("editor").close();
      openDetail(saved.id);
      toast(t(payload.shared_token ? "本实验的共用条件已保存。" : "实验已保存到本机。"));
    } catch (error) {
      showError("form-error", error.message);
      if (payload.shared_token && error.status === 409) {
        editorShared.request = null;
        editorShared.info = null;
        renderSharedDraft();
        updateSharedDraft();
      }
    } finally {
      saving = false;
      $("language-switch").disabled = false;
      syncConditionActions();
      renderSharedDraft();
    }
  });

  function syncBulkControls() {
    for (const control of $("bulk-form").querySelectorAll("button,input,select,textarea")) control.disabled = bulkBusy;
    for (const {field} of bulkActive) {
      const mode = $(`bulk-${field}-mode`).value, active = mode === "set" || mode === "append";
      $(`bulk-${field}-control`).hidden = !active;
      $(`bulk-${field}`).disabled = bulkBusy || !active;
    }
    $("preview-bulk").disabled = bulkBusy || !bulkActive.some(({field}) => $(`bulk-${field}-mode`).value);
    $("confirm-bulk").disabled = bulkBusy || !bulkPlan || !bulkPreview?.updated;
  }

  function bulkValue(field, value, unit) {
    if (typeof unit === "string" && typeof value === "number") return unit ? `${value} ${unit}` : `${value} (${t("无单位")})`;
    if (field === "confirmation") return t(({pending: "待确认", confirmed: "已确认"})[value] || "尚未记录结果");
    if (field === "status") return t(value);
    return Array.isArray(value) ? value.join(" / ") || "—" : value === null || value === "" ? "—" : String(value);
  }

  function bulkChangeLabel(field) {
    const keyed = bulkActive.find(entry => entry.key && keyFieldId(entry.key) === String(field).toLowerCase());
    if (keyed) return keyed.caption;
    if (String(field).startsWith("key:")) return String(field).split(":").slice(2).join(":");
    const item = bulkActive.find(entry => entry.field === field) || bulkFields.find(entry => entry.field === field);
    return item ? item.caption || t(item.label) : field;
  }

  // Review items name a built-in (translated) or a key field ("key:{section}:{label}", shown by its label).
  function workflowFieldLabel(field) {
    if (String(field).startsWith("key:")) return findKeyField(reviewItem?.project_id || projectId, String(field).toLowerCase())?.label || String(field).split(":").slice(2).join(":");
    return t(workflowFields[field] || field);
  }

  function renderBulkReview() {
    $("bulk-subtitle").textContent = t("已选择 {count} 条样品；保存前将逐条预览。", {count: bulkTargets.length});
    if (!bulkPreview) return;
    $("bulk-review-summary").textContent = t("将修改 {changed} / {total} 条样品；相同值不重复保存。", {changed: bulkPreview.updated, total: bulkTargets.length});
    $("bulk-review").innerHTML = bulkPreview.rows.map(row => `<section class="bulk-sample"><h3>${escape(row.sample_id)}<small>${escape(projectLabel(row.project_id))} · ${escape(row.experiment_no)}</small></h3>${row.changes.length ? `<table class="bulk-change-table"><thead><tr><th>${t("字段")}</th><th>${t("修改前")}</th><th>${t("修改后")}</th></tr></thead><tbody>${row.changes.map(change => `<tr><th scope="row">${escape(bulkChangeLabel(change.field))}</th><td>${escape(bulkValue(change.field, change.before, change.unit))}</td><td>${escape(bulkValue(change.field, change.after, change.unit))}</td></tr>`).join("")}</tbody></table>` : `<p class="field-help">${t("无变更")}</p>`}</section>`).join("");
  }

  function openBulkEditor() {
    const chosen = records.filter(record => selected.has(record.id));
    if (archived || !chosen.length || chosen.length > 500 || chosen.some(record => record.archived || isDatasetRecord(record))) return;
    bulkTargets = chosen.map(({id, revision}) => ({id, revision}));
    const chosenProjects = [...new Set(chosen.map(record => record.project_id))];
    const single = chosenProjects.length === 1 ? chosenProjects[0] : "";
    bulkActive = [...bulkFields.filter(item => !BUILTIN_OF[item.field] || chosenProjects.every(project => builtinEnabled(project, item.field)))
      .map(item => BUILTIN_OF[item.field] && single && builtinCustomLabel(single, item.field, language) ? {...item, caption: builtinCaption(single, item.field, language)} : item),
      ...(single ? keyFieldsOf(single).map((info, index) => ({field: `key${index}`, key: info, caption: info.label + (info.unit ? ` (${info.unit})` : ""),
        label: info.label, type: info.type === "multi" ? "list" : info.type === "single" ? "choice" : info.type, options: info.options || []})) : [])];
    bulkPlan = null; bulkPreview = null; bulkDirty = false;
    $("bulk-error").hidden = true;
    $("bulk-fields").innerHTML = bulkActive.map(({field, label, type, caption, key, options}) => {
      const choices = type === "status" ? ["待补全", "已记录", "待表征", "已完成"] : type === "confirmation" ? ["pending", "confirmed"] : type === "choice" ? options : [];
      const heading = caption ? `<label for="bulk-${field}">${escape(caption)}</label>` : `<label for="bulk-${field}" data-i18n="${escape(label)}">${escape(t(label))}</label>`;
      const clearable = !["status", "confirmation"].includes(type);
      const value = type === "choice" ? `<select id="bulk-${field}">${choices.map(value => `<option value="${escape(value)}">${escape(value)}</option>`).join("")}</select>`
        : choices.length ? `<select id="bulk-${field}">${choices.map(value => `<option value="${value}" data-i18n="${field === "confirmation" ? value === "pending" ? "待确认" : "已确认" : value}">${escape(bulkValue(field, value))}</option>`).join("")}</select>` : type === "list" || type === "textarea" ? `<textarea id="bulk-${field}" rows="${type === "list" ? 2 : 3}" ${type === "textarea" ? 'maxlength="2000"' : ""}></textarea>` : `<input id="bulk-${field}" type="${type}" ${type === "number" ? key ? 'step="any"' : `step="any" min="${field === "temperature" ? -273.15 : 0}" max="${field === "temperature" ? 2500 : 100000}"` : 'maxlength="250"'} list="bulk-${field}-options">`;
      const suggestions = key ? options : field === "precursors" ? conditionValues("precursor") : field === "solvents" ? conditionValues("solvent") : ["phases", "morphologies"].includes(field) ? [...new Set(records.flatMap(record => resultSummary(record)[field]))] : [];
      const datalist = ["temperature", "duration"].includes(field) ? `<datalist id="bulk-${field}-options">${conditionValues(field).map(value => `<option value="${escape(value)}"></option>`).join("")}</datalist>` : "";
      return `<section class="bulk-field"><div class="bulk-field-heading">${heading}<select id="bulk-${field}-mode" data-bulk-mode="${field}" aria-label="${escape(t("{field} 操作", {field: caption || t(label)}))}"><option value="" data-i18n="不修改">${t("不修改")}</option><option value="set" data-i18n="${type === "list" ? "替换" : "设为"}">${t(type === "list" ? "替换" : "设为")}</option>${type === "list" ? `<option value="append" data-i18n="追加">${t("追加")}</option>` : ""}${clearable ? `<option value="clear" data-i18n="清空">${t("清空")}</option>` : ""}</select></div><div id="bulk-${field}-control" hidden>${value}${datalist}${type === "list" ? `<p class="field-help" data-i18n="每行一个值，或点击已有值添加。">${t("每行一个值，或点击已有值添加。")}</p><div class="bulk-suggestions">${suggestions.map(value => `<button type="button" class="quiet" data-bulk-suggest="${field}" data-value="${escape(value)}">${escape(value)}</button>`).join("")}</div>` : ""}</div></section>`;
    }).join("");
    showBulkStep(false);
    renderBulkReview();
    showModalDialog($("bulk-editor"));
  }

  function showBulkStep(review) {
    $("bulk-edit-step").hidden = review;
    $("bulk-review-step").hidden = !review;
    $("back-bulk").hidden = !review;
    $("preview-bulk").hidden = review;
    $("confirm-bulk").hidden = !review;
    syncBulkControls();
    $("bulk-editor").querySelector(".dialog-body").scrollTop = 0;
  }

  function closeBulkEditor() {
    if (bulkBusy || (bulkDirty && !confirm(t("批量编辑尚未保存，确定放弃吗？")))) return;
    bulkDirty = false;
    $("bulk-editor").close();
    $("bulk-edit").focus();
  }
  $("bulk-edit").addEventListener("click", openBulkEditor);
  for (const id of ["close-bulk", "cancel-bulk"]) $(id).addEventListener("click", closeBulkEditor);
  $("bulk-editor").addEventListener("cancel", event => { event.preventDefault(); closeBulkEditor(); });
  $("bulk-fields").addEventListener("input", () => { bulkDirty = true; bulkPlan = null; syncBulkControls(); });
  $("bulk-fields").addEventListener("change", () => { bulkDirty = true; bulkPlan = null; syncBulkControls(); });
  $("bulk-fields").addEventListener("click", event => {
    const button = event.target.closest("[data-bulk-suggest]");
    if (!button || bulkBusy) return;
    const input = $(`bulk-${button.dataset.bulkSuggest}`);
    input.value = [...new Set([...input.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean), button.dataset.value])].join("\n");
    bulkDirty = true; bulkPlan = null;
  });
  $("back-bulk").addEventListener("click", () => { if (!bulkBusy) { bulkPlan = null; $("bulk-error").hidden = true; showBulkStep(false); } });
  $("bulk-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (bulkBusy || !$("bulk-review-step").hidden) return;
    $("bulk-error").hidden = true;
    try {
      const changes = {}, keyChanges = [];
      for (const {field, type, key} of bulkActive) {
        const mode = $(`bulk-${field}-mode`).value;
        if (!mode) continue;
        let value = $(`bulk-${field}`).value.trim();
        if (mode !== "clear" && !value) throw new Error("请填写所选字段的新值；需要清空时请选择“清空”。");
        if (type === "number" && mode !== "clear") {
          value = Number(value);
          if (!Number.isFinite(value)) throw new Error(key ? "请填写有效的数值。" : "请填写有效的温度或时间。");
        }
        if (type === "list") value = [...new Set(value.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
        if (key) {
          // Multi-choice key fields replace or append; the others set or clear.
          const keyMode = type === "list" && mode === "set" ? "replace" : mode;
          const change = mode === "clear" ? {section: key.section, label: key.label, mode} : {section: key.section, label: key.label, mode: keyMode, value};
          if (type === "number" && mode !== "clear") change.unit = key.unit || "";
          keyChanges.push(change);
          continue;
        }
        changes[field] = mode === "clear" ? {mode} : {mode, value};
      }
      if (keyChanges.length) changes.key_fields = keyChanges;
      if (!Object.keys(changes).length) throw new Error("请至少选择一个可批量修改的字段。");
      bulkBusy = true; syncBulkControls();
      const plan = {records: bulkTargets, changes, preview: true};
      bulkKeyInfos = new Map(bulkActive.filter(item => item.key).map(item => [keyFieldId(item.key), item.key]));
      const preview = await api("api/experiments/bulk", {method: "POST", body: JSON.stringify(plan)});
      bulkPlan = plan; bulkPreview = preview;
      renderBulkReview(); showBulkStep(true);
    } catch (error) { showError("bulk-error", error.message); }
    finally { bulkBusy = false; syncBulkControls(); }
  });
  $("confirm-bulk").addEventListener("click", async () => {
    if (bulkBusy || !bulkPlan || !bulkPreview?.updated) return;
    bulkBusy = true; syncBulkControls(); $("bulk-error").hidden = true;
    try {
      let response;
      try {
        response = await api("api/experiments/bulk", {method: "POST", body: JSON.stringify({...bulkPlan, preview: false})});
      } catch (error) {
        if (error.status && error.status < 500) throw error;
        // A lost response can follow a commit; read back without repeating the batch write.
        try {
          const latest = await api("api/experiments");
          const confirmed = bulkPreview.rows.every(row => {
            const record = latest.experiments.find(record => record.id === row.id);
            return record && record.revision === row.revision + (row.changes.length ? 1 : 0) && row.changes.every(change => {
              const keyInfo = String(change.field).startsWith("key:") ? bulkKeyInfos.get(String(change.field).toLowerCase()) || findKeyField(record.project_id, String(change.field).toLowerCase()) : null;
              const keyResult = keyInfo ? keyFieldValue(record, keyInfo) : null;
              const value = keyInfo ? (keyResult.present ? keyResult.value : null) : change.field === "solvents" ? materialSummary(record) : Object.hasOwn(resultSummary(record), change.field) ? resultSummary(record)[change.field] : record[change.field];
              return JSON.stringify(value) === JSON.stringify(change.after);
            });
          });
          if (confirmed) response = {records: latest.experiments.filter(record => bulkTargets.some(item => item.id === record.id)), condition_options: latest.condition_options};
        } catch {}
        if (!response) throw new Error("未能确认批量保存结果。请保留当前内容，关闭后刷新核对，勿重复提交。");
      }
      const replacements = new Map(response.records.map(record => [record.id, record]));
      loadVersion++;
      records = records.map(record => replacements.get(record.id) || record);
      if (response.condition_options) conditionOptions = response.condition_options;
      const count = bulkPreview.updated;
      bulkDirty = false;
      $("bulk-editor").close();
      renderConditionOptions(); render();
      toast(t("已批量更新 {count} 条样品。", {count}));
    } catch (error) {
      if (error.status === 409 || !error.status) bulkPlan = null;
      showError("bulk-error", error.message);
    } finally { bulkBusy = false; syncBulkControls(); }
  });

  const detailPendingFiles = () => detailQueueOwner === detailId ? detailQueuedFiles : [];
  const workspacePendingFiles = () => workspaceQueueOwner === currentSingleWorkspaceSample()?.id ? workspaceQueuedFiles : [];
  const workspaceDefaultUploadKind = () => kinds.includes(workspaceKind) ? workspaceKind : kinds[0] || "";

  function updateFileLabel() {
    const files = detailPendingFiles();
    if ($("file-selection")) $("file-selection").textContent = files.length ? t("已选择 {count} 个文件", {count: files.length}) : t("未选择文件");
  }

  function updateWorkspaceFileLabel() {
    const files = workspacePendingFiles();
    const target = currentSingleWorkspaceSample();
    $("workspace-file-selection").textContent = target
      ? t(files.length ? "已选择 {count} 个文件（目标样品：{sample}）" : "目标样品：{sample} · 未选择文件", {count: files.length, sample: target.sample_id})
      : t("未选择文件");
  }

  function clearDetailUploadQueue() {
    detailQueuedFiles = [];
    detailQueueOwner = "";
    detailUploadKindTouched = false;
    if ($("upload-files")) $("upload-files").value = "";
    if ($("upload-error")) $("upload-error").hidden = true;
    updateFileLabel();
  }

  function clearWorkspaceUploadQueue() {
    workspaceQueuedFiles = [];
    workspaceQueueOwner = "";
    workspaceUploadKindTouched = false;
    $("workspace-upload-files").value = "";
    $("workspace-upload-error").hidden = true;
    updateWorkspaceFileLabel();
  }

  function inferredUploadKind(files, fallback) {
    const matches = new Set(files.map(file => inferCategoryFromFilename(file.name, kinds)).filter(Boolean));
    return matches.size === 1 ? matches.values().next().value : fallback;
  }

  function queueDetailFiles(files) {
    detailQueuedFiles = files;
    detailQueueOwner = files.length ? detailId : "";
    $("upload-files").value = "";
    $("upload-error").hidden = true;
    if (!detailUploadKindTouched) $("upload-kind").value = inferredUploadKind(files, kinds[0] || "");
    updateFileLabel();
  }

  function queueWorkspaceFiles(files) {
    workspaceQueuedFiles = files;
    workspaceQueueOwner = files.length ? currentSingleWorkspaceSample()?.id || "" : "";
    $("workspace-upload-files").value = "";
    $("workspace-upload-error").hidden = true;
    if (!workspaceUploadKindTouched) $("workspace-upload-kind").value = inferredUploadKind(files, workspaceDefaultUploadKind());
    updateWorkspaceFileLabel();
  }

  function bindDropZone(element, onDropFiles, canAccept = () => true) {
    if (!element) return;
    let depth = 0;
    element.addEventListener("dragenter", event => {
      if (!event.dataTransfer || !canAccept()) return;
      event.preventDefault();
      depth++;
      element.classList.add("is-dragover");
    });
    element.addEventListener("dragover", event => {
      if (!event.dataTransfer || !canAccept()) return;
      event.preventDefault();
      if ("dropEffect" in event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      element.classList.add("is-dragover");
    });
    element.addEventListener("dragleave", () => {
      depth = Math.max(0, depth - 1);
      if (!depth) element.classList.remove("is-dragover");
    });
    element.addEventListener("drop", event => {
      depth = 0;
      element.classList.remove("is-dragover");
      if (!event.dataTransfer || !canAccept()) return;
      event.preventDefault();
      const files = [...(event.dataTransfer.files || [])];
      if (files.length) onDropFiles(files);
    });
  }

  function workflowValue(field, value) {
    if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return t("尚未记录");
    if (field === "project_id") return projectLabel(value);
    if (field === "status") return t(value);
    if (field === "archived") return t(value ? "已归档" : "未归档");
    if (field === "extra_conditions") return value.map(item => `${item.name}: ${item.value}${item.unit ? " " + item.unit : ""}`).join("\n");
    if (field === "result_summary") return [value.phases?.join(", "), value.morphologies?.join(", "), value.conclusion, value.confirmation ? t(value.confirmation === "confirmed" ? "已确认" : "待确认") : ""].filter(Boolean).join("\n") || t("尚未记录");
    if (Array.isArray(value)) return value.map(item => typeof item === "object" ? JSON.stringify(item) : item).join("\n");
    return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
  }

  function changeTable(changes) {
    const valueCell = (field, value) => {
      const text = workflowValue(field, value), content = `<pre class="workflow-value">${escape(text)}</pre>`;
      return text.length > 500 ? `<details><summary>${escape(text.slice(0, 120))}… · ${t("查看全文")}</summary>${content}</details>` : content;
    };
    return changes.length ? `<table class="workflow-table workflow-changes"><thead><tr><th>${t("字段")}</th><th>${t("修改前")}</th><th>${t("修改后")}</th></tr></thead><tbody>${changes.map(change => `<tr><th scope="row">${escape(t(workflowFields[change.field] || change.field))}</th><td>${valueCell(change.field, change.before)}</td><td>${valueCell(change.field, change.after)}</td></tr>`).join("")}</tbody></table>` : `<p class="field-help">${t("无变更")}</p>`;
  }

  function workflowRows(rows) {
    return rows.map(row => `<section class="workflow-row"><h3>${escape(row.sample_id)}<small>${escape(projectLabel(row.project_id))}${row.reverted_by ? " · " + t("已撤销") : ""}</small></h3>${changeTable(row.changes)}</section>`).join("");
  }

  function workflowControls(busy) {
    workflowBusy = busy;
    for (const dialog of [$("history-dialog"), $("review-dialog")]) for (const control of dialog.querySelectorAll("button,input,textarea,select")) control.disabled = busy;
    if (reviewItem) $("review-value").disabled = busy || $("review-value-label").hidden;
  }

  function renderHistory() {
    $("history-more").hidden = Boolean(historyDetail) || !historyMore;
    $("preview-undo").hidden = !historyDetail || Boolean(undoPreview) || ["create", "undo"].includes(historyDetail?.action) || isImportBatch(historyDetail) || !historyDetail.rows.some(row => !row.reverted_by && (!historyRecord || row.id === historyRecord));
    $("confirm-undo").hidden = !undoPreview;
    $("undo-scope-label").hidden = !historyDetail || !historyRecord || Boolean(undoPreview) || $("preview-undo").hidden;
    $("history-back").textContent = t(historyDetail ? undoPreview ? "返回修改" : "返回历史" : "关闭");
    if (historyDetail) {
      $("history-subtitle").textContent = `${t(historyDetail.action === "import" && historyDetail.source === "import" ? "导入台账" : historyActions[historyDetail.action] || historyDetail.action)} · ${new Date(historyDetail.created_at).toLocaleString(language === "en" ? "en-US" : "zh-CN")}`;
      const rows = undoPreview ? undoPreview.rows : historyDetail.rows.filter(row => !historyRecord || $("undo-scope").value === "batch" || row.id === historyRecord);
      const note = historyDetail.action === "shared" ? `<p class="field-help">${t("撤销只恢复样品字段。要调整共用值，请在样品编辑器中重新设置。")}</p>` : "";
      $("history-content").innerHTML = note + (undoPreview ? `<p class="form-hint">${t("确认后恢复下列字段。后续修改有冲突时整批撤销取消。")}</p>` : "") + workflowRows(rows);
    } else {
      $("history-subtitle").textContent = historyRecord ? records.find(record => record.id === historyRecord)?.sample_id || "" : projectId ? projectLabel(projectId) : t("全部项目");
      $("history-content").innerHTML = historyBatches.length ? `<table class="workflow-table"><thead><tr><th>${t("时间")}</th><th>${t("操作")}</th><th>${t("样品数")}</th><th>${t("操作")}</th></tr></thead><tbody>${historyBatches.map(batch => `<tr><td>${escape(new Date(batch.created_at).toLocaleString(language === "en" ? "en-US" : "zh-CN"))}</td><td>${escape(t(batch.action === "import" && batch.source === "import" ? "导入台账" : historyActions[batch.action] || batch.action))}${!batch.remaining ? " · " + t("已撤销") : ""}</td><td>${batch.count}</td><td><button data-history-batch="${escape(batch.id)}">${t("查看变更")}</button>${isImportBatch(batch) ? ` <button data-archive-import="${escape(batch.id)}">${t("撤回这次导入（归档）")}</button>` : ""}</td></tr>`).join("")}</tbody></table>` : `<p class="empty">${t("尚无修改历史。")}</p>`;
      $("history-content").insertAdjacentHTML("beforeend", fileEventsHtml(historyFileEvents));
    }
  }

  const archiveSummary = result => t("已归档 {archived} 条导入的样品，保留 {kept} 条已修改的样品。", {archived: result.archived, kept: result.kept})
    + (result.already_archived ? " " + t("另有 {count} 条此前已归档。", {count: result.already_archived}) : "");
  const isImportBatch = batch => batch?.action === "import" && batch?.source === "import";
  async function archiveImportBatch(id) {
    if (!confirm(t("把这次导入的样品全部归档？导入后被修改过的样品会保留。归档的样品可以恢复。"))) return;
    workflowControls(true); $("history-error").hidden = true;
    try {
      const result = await api(`api/import/batches/${encodeURIComponent(id)}/archive`, {method: "POST", body: JSON.stringify({lang: language})});
      await load();
      await loadHistory();
      toast(archiveSummary(result));
    } catch (error) { showError("history-error", error.message); }
    finally { workflowControls(false); }
  }

  const fileEventActions = {upload: "添加附件", rename: "重命名附件", recategorize: "更改附件类别", move: "移动附件",
    delete: "移到回收站", restore: "从回收站恢复", purge: "永久删除附件"};
  function fileEventDetail(event) {
    const before = event.before || {}, after = event.after || {};
    const sample = id => recordLabel(records.find(record => record.id === id) || {sample_id: id}, "sample_id");
    if (event.action === "rename") return `${before.name} → ${after.name}`;
    if (event.action === "recategorize") return `${after.name || before.name} · ${I18n.dataKind(before.kind, language)} → ${I18n.dataKind(after.kind, language)}`;
    if (event.action === "move") return `${after.name || before.name} · ${sample(before.record_id)} → ${sample(after.record_id)}`;
    return (after.name || before.name || "") + ((after.kind || before.kind) ? ` · ${I18n.dataKind(after.kind || before.kind, language)}` : "");
  }
  function fileEventsHtml(events) {
    if (!events.length) return "";
    const locale = language === "en" ? "en-US" : "zh-CN";
    return `<h3 class="history-files-heading">${t("附件操作")}</h3><p class="field-help">${t("附件操作只作记录，不在撤销范围内；移到回收站的附件可在回收站中恢复。")}</p>
      <table class="workflow-table"><thead><tr><th>${t("时间")}</th><th>${t("样品")}</th><th>${t("操作")}</th><th>${t("内容")}</th></tr></thead><tbody>${events.map(event => `<tr><td>${escape(new Date(event.created_at).toLocaleString(locale))}</td><td>${escape(event.sample_id || "")}</td><td>${escape(t(fileEventActions[event.action] || event.action))}</td><td>${escape(fileEventDetail(event))}</td></tr>`).join("")}</tbody></table>`;
  }

  async function loadHistory(more = false) {
    const offset = more ? historyOffset : 0;
    const result = await api(`api/history?record_id=${encodeURIComponent(historyRecord)}&project_id=${encodeURIComponent(historyRecord ? "" : projectId)}&offset=${offset}`);
    historyBatches = more ? [...historyBatches, ...result.batches] : result.batches;
    if (!more) historyFileEvents = Array.isArray(result.file_events) ? result.file_events : [];
    historyOffset = historyBatches.length; historyMore = result.has_more;
    renderHistory();
  }

  async function openHistory(recordId = "") {
    if (workflowBusy) return;
    if ($("detail").open) $("detail").close();
    historyRecord = recordId; historyDetail = null; undoPreview = null;
    $("history-error").hidden = true;
    $("history-content").textContent = t("正在读取…");
    showModalDialog($("history-dialog"));
    workflowControls(true);
    try { await loadHistory(); } catch (error) { showError("history-error", error.message); }
    finally { workflowControls(false); }
  }

  $("history-view").addEventListener("click", () => openHistory());
  $("record-history").addEventListener("click", () => openHistory(detailId));
  $("history-content").addEventListener("click", async event => {
    const archiveImport = event.target.closest("[data-archive-import]");
    if (archiveImport && !workflowBusy) return archiveImportBatch(archiveImport.dataset.archiveImport);
    const button = event.target.closest("[data-history-batch]");
    if (!button || workflowBusy) return;
    workflowControls(true); $("history-error").hidden = true;
    try {
      historyDetail = await api(`api/history/${encodeURIComponent(button.dataset.historyBatch)}`);
      undoPreview = null; $("undo-scope").value = historyRecord ? "record" : "batch";
      renderHistory();
    } catch (error) { showError("history-error", error.message); }
    finally { workflowControls(false); }
  });
  $("undo-scope").addEventListener("change", () => { undoPreview = null; renderHistory(); });
  $("history-more").addEventListener("click", async () => {
    if (workflowBusy) return;
    workflowControls(true);
    try { await loadHistory(true); } catch (error) { showError("history-error", error.message); }
    finally { workflowControls(false); }
  });
  $("history-back").addEventListener("click", () => {
    if (workflowBusy) return;
    if (undoPreview) undoPreview = null;
    else if (historyDetail) historyDetail = null;
    else return $("history-dialog").close();
    $("history-error").hidden = true; renderHistory();
  });
  $("preview-undo").addEventListener("click", async () => {
    if (workflowBusy || !historyDetail) return;
    workflowControls(true); $("history-error").hidden = true;
    try {
      const payload = {preview: true};
      if (historyRecord && $("undo-scope").value === "record") payload.record_ids = [historyRecord];
      undoPreview = await api(`api/history/${encodeURIComponent(historyDetail.id)}/undo`, {method: "POST", body: JSON.stringify(payload)});
      undoPreview.recordIds = payload.record_ids;
      renderHistory();
    } catch (error) { showError("history-error", error.message); }
    finally { workflowControls(false); }
  });
  $("confirm-undo").addEventListener("click", async () => {
    if (workflowBusy || !undoPreview) return;
    const payload = {preview: false, revisions: undoPreview.revisions};
    if (undoPreview.recordIds) payload.record_ids = undoPreview.recordIds;
    workflowControls(true); $("history-error").hidden = true;
    try {
      await api(`api/history/${encodeURIComponent(historyDetail.id)}/undo`, {method: "POST", body: JSON.stringify(payload)});
      await load(); historyDetail = null; undoPreview = null; await loadHistory();
      toast(t("修改已撤销。"));
    } catch (error) {
      undoPreview = null; renderHistory();
      showError("history-error", error.status ? error.message : "撤销结果未确认，请重新打开历史核对。勿重复提交。");
    } finally { workflowControls(false); }
  });

  const reviewKinds = {conflict: "来源冲突", missing_conditions: "缺少实验条件", missing_data: "数据附件待补充", manual: "人工标记", folder_import: "文件导入待核对"};
  let reviewReturn = "";
  function syncReviewActions(record = records.find(record => record.id === reviewItem?.record_id)) {
    const outcome = $("review-outcome").value;
    const canApply = Boolean(reviewItem && record && !record.archived && ["precursor", "temperature", "duration", "solvents"].includes(reviewItem.field));
    const allowApply = canApply && outcome === "resolved";
    const applying = allowApply && $("review-apply").checked;
    $("review-apply").closest("label").hidden = !allowApply;
    $("review-value-label").hidden = !applying;
    $("review-value-title").textContent = t(["precursor", "solvents"].includes(reviewItem?.field) ? "确认值（每行一项）" : "确认值");
    $("review-value").disabled = workflowBusy || !applying;
    $("review-note-label").textContent = t(outcome === "dismissed" ? "处理说明（必填）" : "处理说明（可选）");
    $("preview-review").hidden = !applying || Boolean(reviewPlan);
    $("confirm-review").hidden = !reviewItem || (applying && !reviewPlan);
    const actions = {resolved: "确认已核对", dismissed: "确认暂不采用", pending: "重新打开"};
    $("confirm-review").textContent = t(applying ? "确认回填" : actions[outcome]);
    $("review-change-preview").hidden = !reviewPlan;
    return canApply;
  }

  function renderReviews() {
    const adding = Boolean(reviewAddRecord), detail = Boolean(reviewItem);
    const record = detail ? records.find(record => record.id === reviewItem.record_id) : null;
    const canApply = syncReviewActions(record);
    $("review-filters").hidden = detail || adding;
    $("review-add-form").hidden = !adding;
    $("review-decision").hidden = !detail || adding;
    $("review-edit-record").hidden = !detail || adding;
    $("review-back").textContent = t(detail || adding ? "返回清单" : "关闭");
    if (adding) { $("review-content").textContent = records.find(record => record.id === reviewAddRecord)?.sample_id || ""; return; }
    if (!detail) {
      const query = $("review-search").value.toLocaleLowerCase();
      const items = reviewItems.filter(item => (!projectId || item.project_id === projectId) && (!$("review-kind").value || item.kind === $("review-kind").value) && item.status === $("review-status").value &&
        [item.sample_id, item.experiment_no, t(item.title), item.kind === "folder_import" ? item.sources[0]?.value : ""].join(" ").toLocaleLowerCase().includes(query));
      $("review-subtitle").textContent = t("{count} 项待核对内容", {count: items.length});
      $("review-content").innerHTML = items.length ? `<table class="workflow-table"><thead><tr><th>${t("样品编号")}</th><th>${t("核对内容")}</th><th>${t("核对类型")}</th><th>${t("操作")}</th></tr></thead><tbody>${items.map(item => `<tr><td>${escape(item.sample_id)}<small class="field-help">${escape(projectLabel(item.project_id))}</small></td><td>${escape(t(item.title))}${item.missing?.length ? `<div class="field-help">${item.missing.map(field => escape(t(workflowFields[field] || field))).join(" · ")}</div>` : ""}</td><td>${t(reviewKinds[item.kind])}</td><td><button data-review-item="${escape(item.id)}">${t("核对")}</button></td></tr>`).join("")}</tbody></table>` : `<p class="empty">${t("当前筛选没有待核对项。")}</p>`;
      return;
    }
    if (reviewItem.kind === "folder_import" && !record) $("review-edit-record").hidden = true;
    $("review-subtitle").textContent = `${reviewItem.sample_id} · ${t(reviewItem.title)}`;
    const current = record && reviewItem.field ? `<section class="workflow-row"><h3>${t("当前记录")} · ${escape(workflowFieldLabel(reviewItem.field))}</h3><pre class="workflow-value">${escape(reviewItem.field === "solvents" ? materialSummary(record) : workflowValue(reviewItem.field, record[reviewItem.field]))}</pre></section>` : "";
    $("review-content").innerHTML = current + `<div class="review-source-grid">${reviewItem.sources.map((source, index) => `<figure class="review-source"><figcaption>${escape(t(source.label))}</figcaption>${source.source_id ? `<a href="api/review-sources/${encodeURIComponent(source.source_id)}" target="_blank" rel="noopener"><img src="api/review-sources/${encodeURIComponent(source.source_id)}" alt="${escape(source.label)}" loading="lazy"></a>` : ""}<p>${escape(workflowValue(reviewItem.field, source.value))}</p>${source.candidate && canApply ? `<button data-review-candidate="${index}">${t("采用此值")}</button>` : ""}</figure>`).join("")}</div>` + (record?.files.length ? `<details><summary>${t("当前附件")}</summary><ul class="files-list">${fileListHtml(record.files)}</ul></details>` : "") + (reviewItem.resolution ? `<p class="form-hint">${escape(reviewItem.resolution)}</p>` : "");
    $("review-edit-record").textContent = t(record ? "编辑样品" : "新建实验");
    if (reviewPlan) $("review-change-preview").innerHTML = changeTable(reviewPlan.preview.changes);
  }

  async function openReviews() {
    if (workflowBusy) return;
    if ($("detail").open) $("detail").close();
    reviewItem = null; reviewPlan = null; reviewAddRecord = ""; workflowDirty = false;
    reviewItems = [];
    $("review-error").hidden = true;
    renderReviews();
    $("review-content").textContent = t("正在读取…");
    if (!$("review-dialog").open) showModalDialog($("review-dialog"));
    workflowControls(true);
    try { reviewItems = (await api("api/reviews")).items; renderReviews(); }
    catch (error) { showError("review-error", error.message); }
    finally { workflowControls(false); }
  }

  function showReview(id) {
    reviewItem = reviewItems.find(item => item.id === id);
    if (!reviewItem) return;
    reviewPlan = null; workflowDirty = false;
    $("review-apply").checked = false; $("review-value").value = ""; $("review-note").value = "";
    $("review-outcome").value = reviewItem.status === "pending" ? "resolved" : "pending";
    $("review-error").hidden = true; renderReviews();
  }

  $("review-view").addEventListener("click", openReviews);
  $("record-review").addEventListener("click", () => {
    if (workflowBusy) return;
    $("detail").close(); reviewItem = null; reviewPlan = null; reviewAddRecord = detailId; workflowDirty = false;
    const reviewProject = records.find(record => record.id === detailId)?.project_id;
    for (const option of $("review-add-field").options) if (BUILTIN_OF[option.value]) option.hidden = option.disabled = !builtinEnabled(reviewProject, option.value);
    if ($("review-add-field").selectedOptions[0]?.disabled) $("review-add-field").value = [...$("review-add-field").options].find(option => !option.disabled)?.value ?? "";
    $("review-add-form").reset(); $("review-error").hidden = true;
    showModalDialog($("review-dialog")); renderReviews(); $("review-add-title").focus();
  });
  for (const id of ["review-kind", "review-status", "review-search"]) $(id).addEventListener("input", renderReviews);
  $("review-content").addEventListener("click", event => {
    if (workflowBusy) return;
    const button = event.target.closest("[data-review-item]");
    if (button) return showReview(button.dataset.reviewItem);
    const candidate = event.target.closest("[data-review-candidate]");
    if (candidate) {
      const value = reviewItem.sources[Number(candidate.dataset.reviewCandidate)].value;
      $("review-value").value = Array.isArray(value) ? value.join("\n") : value ?? "";
      $("review-outcome").value = "resolved"; $("review-apply").checked = true;
      reviewPlan = null; workflowDirty = true; syncReviewActions();
      $("preview-review").focus();
    }
  });
  for (const id of ["review-decision", "review-add-form"]) $(id).addEventListener("input", () => {
    workflowDirty = true; reviewPlan = null;
    syncReviewActions();
  });
  $("review-back").addEventListener("click", () => {
    if (workflowBusy || (workflowDirty && !confirm(t("核对内容尚未保存，确定放弃吗？")))) return;
    if (reviewItem || reviewAddRecord) openReviews(); else $("review-dialog").close();
  });
  $("review-add-form").addEventListener("submit", async event => {
    event.preventDefault(); if (workflowBusy) return;
    workflowControls(true); $("review-error").hidden = true;
    try {
      await api("api/reviews", {method: "POST", body: JSON.stringify({record_id: reviewAddRecord, title: $("review-add-title").value, field: $("review-add-field").value, note: $("review-add-note").value})});
      workflowDirty = false; workflowControls(false); await openReviews(); toast(t("已添加待核对项。"));
    } catch (error) { showError("review-error", error.message); }
    finally { workflowControls(false); }
  });
  $("review-edit-record").addEventListener("click", () => {
    if (workflowBusy || !reviewItem || (workflowDirty && !confirm(t("核对内容尚未保存，确定放弃吗？")))) return;
    if (reviewItem.kind === "folder_import" && !reviewItem.record_id) return;
    reviewReturn = reviewItem.id; $("review-dialog").close();
    const record = records.find(record => record.id === reviewItem.record_id);
    edit(record || null, false, record ? "" : reviewItem.experiment_no, reviewItem.project_id);
    if (!record) form.elements.namedItem("sample_id").value = reviewItem.experiment_no;
  });
  $("editor").addEventListener("close", () => {
    if (!reviewReturn) return;
    const id = reviewReturn; reviewReturn = "";
    setTimeout(() => openReviews().then(() => showReview(id)), 0);
  });
  async function submitReview(preview) {
    if (workflowBusy || !reviewItem) return;
    const apply = !$("review-value-label").hidden;
    if (preview && (!apply || reviewPlan)) return;
    if (!preview && apply && !reviewPlan) return;
    const status = $("review-outcome").value, note = $("review-note").value;
    let value = null;
    if (status === "dismissed" && !note.trim()) {
      showError("review-error", "请填写处理说明。");
      $("review-note").focus();
      return;
    }
    if (preview) {
      value = $("review-value").value.trim();
      const numeric = ["temperature", "duration"].includes(reviewItem.field);
      if (!value || (numeric && !Number.isFinite(Number(value)))) {
        showError("review-error", "请填写确认值。");
        $("review-value").focus();
        return;
      }
      if (numeric) value = Number(value);
      if (["precursor", "solvents"].includes(reviewItem.field)) value = value.split("\n").map(value => value.trim()).filter(Boolean);
    }
    workflowControls(true); $("review-error").hidden = true;
    try {
      if (reviewItem.generated) {
        const stored = await api("api/reviews", {method: "POST", body: JSON.stringify({issue_id: reviewItem.id})});
        if (stored.revision !== 1) throw new Error("待核对项已变化，请刷新后再处理。");
        reviewItem = {...reviewItem, generated: false, revision: stored.revision};
      }
      const payload = reviewPlan?.payload || {revision: reviewItem.revision, record_revision: reviewItem.record_revision,
        record_id: reviewItem.record_id, status, note, apply_value: apply, value,
        // Automatic missing-condition items are decided for exactly the fields shown.
        ...(reviewItem.kind === "missing_conditions" ? {missing: Array.isArray(reviewItem.missing) ? reviewItem.missing : []} : {})};
      const result = await api(`api/reviews/${encodeURIComponent(reviewItem.id)}/decide`, {method: "POST", body: JSON.stringify({...payload, preview})});
      if (preview) {
        reviewPlan = {payload, preview: result};
        renderReviews();
        $("review-change-preview").scrollIntoView({block: "nearest"});
      } else {
        workflowDirty = false; reviewPlan = null;
        if (apply) await load().catch(() => {});
        workflowControls(false); await openReviews(); toast(t("核对处理已保存。"));
      }
    } catch (error) {
      reviewPlan = null; syncReviewActions();
      showError("review-error", preview || error.status ? error.message : "处理结果未确认，请返回清单核对。勿重复提交。");
    } finally {
      workflowControls(false);
      if (preview && reviewPlan) $("confirm-review").focus();
    }
  }
  $("preview-review").addEventListener("click", () => submitReview(true));
  $("confirm-review").addEventListener("click", () => submitReview(false));
  for (const [button, dialog] of [["close-history", "history-dialog"], ["close-review", "review-dialog"]]) {
    const close = () => { if (!workflowBusy && (dialog !== "review-dialog" || !workflowDirty || confirm(t("核对内容尚未保存，确定放弃吗？")))) { $(dialog).close(); workflowDirty = false; } };
    $(button).addEventListener("click", close);
    $(dialog).addEventListener("cancel", event => { event.preventDefault(); close(); });
  }

  function showSessionExpired() {
    sessionExpired = true;
    $("session-banner").hidden = false;
  }

  // Attachment changes answer with the authoritative records; merge them without reloading the catalog.
  // A response without them (older or partial server) falls back to a full reload.
  async function applyChangeResult(result, expected = []) {
    const changed = Array.isArray(result?.records) ? result.records.filter(record => record && typeof record.id === "string" && Array.isArray(record.files)) : [];
    if (Number.isInteger(result?.trash_count)) { trashCount = result.trash_count; renderTrashCount(); }
    // Every record whose file list changed (both sides of a move) must be present, otherwise reconcile by reloading.
    if (!changed.length || expected.some(id => !changed.some(record => record.id === id))) {
      await load();
    } else {
      const replacements = new Map(changed.map(record => [record.id, record]));
      records = records.map(record => replacements.get(record.id) || record);
      for (const [id, record] of replacements) if (!records.some(item => item.id === id)) records.push(record);
      render({keepWorkspaceControls: true});
    }
    if ($("detail").open && detailId && records.some(record => record.id === detailId)) openDetail(detailId);
  }

  function renderTrashCount() {
    $("trash-count").textContent = String(trashCount);
    $("trash-count").hidden = !trashCount;
  }

  const sampleName = record => recordLabel(record, "sample_id");
  // The dialog compares the draft with the values it showed when it was opened (or last refreshed) and submits the
  // revisions captured at that moment. A catalog refresh in the background therefore never turns an untouched field
  // into a change; if the record moved on, the server answers 409 and the dialog refreshes explicitly.
  let fileOriginal = null, fileSession = 0;
  const fileDraft = () => ({name: $("file-name").value.trim(), kind: $("file-kind").value, target: $("file-target").value});
  const fileDirty = () => Boolean($("file-dialog").open && fileOriginal && ["name", "kind", "target"].some(key => fileDraft()[key] !== fileOriginal[key]));
  function fillFileDialog(record, file, draft = null) {
    const original = {name: file.name, kind: file.kind, target: record.id, revisions: new Map()};
    const keep = key => draft && fileOriginal && draft[key] !== fileOriginal[key];
    $("file-dialog-subtitle").textContent = `${file.name} · ${sampleName(record)}`;
    $("file-name").value = keep("name") ? draft.name : file.name;
    $("file-kind").innerHTML = [...new Set([...kinds, file.kind])].map(kind => `<option value="${escape(kind)}" data-kind-label="${escape(kind)}">${escape(I18n.dataKind(kind, language))}</option>`).join("");
    $("file-kind").value = keep("kind") && kinds.includes(draft.kind) ? draft.kind : file.kind;
    const targets = records.filter(item => item.project_id === record.project_id && !item.archived)
      .sort((a, b) => compareExperimentNo(sampleName(a), sampleName(b)));
    $("file-target").innerHTML = targets.map(item => `<option value="${escape(item.id)}">${escape(sampleName(item))}${item.id === record.id ? " · " + escape(t("当前样品")) : ""}</option>`).join("");
    $("file-target").value = keep("target") && targets.some(item => item.id === draft.target) ? draft.target : record.id;
    for (const item of targets) original.revisions.set(item.id, item.revision);
    fileOriginal = original;
  }
  function openFileDialog(recordId, fileId) {
    const record = records.find(item => item.id === recordId), file = record?.files.find(item => item.id === fileId);
    if (!record || !file || record.archived) return;
    fileSession++;
    fileTarget = {recordId, fileId};
    fileOriginal = null;
    $("file-error").hidden = true;
    fillFileDialog(record, file);
    setFileBusy(false);
    showModalDialog($("file-dialog"));
    $("file-name").focus();
  }
  function setFileBusy(busy) {
    fileSaving = busy;
    for (const id of ["file-name", "file-kind", "file-target", "save-file", "delete-file", "cancel-file", "close-file-dialog"]) $(id).disabled = busy;
  }
  function closeFileDialog({force = false} = {}) {
    if (fileSaving) return;
    if (!force && fileDirty() && !confirm(t("附件修改尚未保存，确定放弃吗？"))) return;
    fileSession++;
    fileTarget = null; fileOriginal = null;
    $("file-dialog").close();
  }
  // After a 409 the catalog is reloaded; the dialog shows the latest metadata and keeps only the user's own edits.
  // The dialog stays busy meanwhile, and a refresh that finishes after the dialog was closed or reopened is ignored.
  async function refreshFileDialogAfterConflict(error) {
    if (error.status !== 409 || !fileTarget) return;
    const draft = fileDraft(), session = fileSession;
    setFileBusy(true);
    try { await load(); } catch { if (session === fileSession) setFileBusy(false); return; }
    if (session !== fileSession) return;
    setFileBusy(false);
    const owner = records.find(record => record.files.some(file => file.id === fileTarget.fileId));
    const file = owner?.files.find(item => item.id === fileTarget.fileId);
    if (!owner || !file || owner.archived) {
      showError("file-error", "附件已被移动、删除或样品已归档，请关闭窗口后核对。");
      for (const id of ["save-file", "delete-file"]) $(id).disabled = true;
      return;
    }
    fileTarget = {recordId: owner.id, fileId: file.id};
    fillFileDialog(owner, file, draft);
    showError("file-error", "附件信息已在其他窗口更新，已显示最新内容并保留你的修改。请核对后再保存。");
  }
  $("detail-content").addEventListener("click", event => {
    const ext = event.target.closest("[data-open-external]");
    if (ext) return openAttachmentExternal(ext.dataset.openExternal, ext.dataset.openTarget || "default");
    const button = event.target.closest("[data-manage-file]");
    if (button && detailId) openFileDialog(detailId, button.dataset.manageFile);
  });
  $("save-file").addEventListener("click", async () => {
    if (fileSaving || !fileTarget) return;
    const record = records.find(item => item.id === fileTarget.recordId), file = record?.files.find(item => item.id === fileTarget.fileId);
    if (!record || !file) return closeFileDialog({force: true});
    const draft = fileDraft(), shown = fileOriginal;
    if (!draft.name) return showError("file-error", "请填写文件名。");
    const body = {record_revision: shown.revisions.get(shown.target)};
    if (draft.name !== shown.name) body.name = draft.name;
    if (draft.kind !== shown.kind) body.kind = draft.kind;
    if (draft.target !== shown.target) {
      if (!shown.revisions.has(draft.target)) return showError("file-error", "目标样品不存在，请刷新后重试。");
      Object.assign(body, {target_record_id: draft.target, target_revision: shown.revisions.get(draft.target)});
    }
    if (Object.keys(body).length === 1) return showError("file-error", "没有需要保存的修改。");
    $("file-error").hidden = true;
    setFileBusy(true);
    try {
      const result = await api(`api/files/${encodeURIComponent(file.id)}/update`, {method: "POST", body: JSON.stringify(body)});
      setFileBusy(false);
      closeFileDialog({force: true});
      await applyChangeResult(result, [shown.target, ...(body.target_record_id ? [body.target_record_id] : [])]);
      const moved = body.target_record_id && records.find(item => item.id === body.target_record_id);
      toast(moved ? t("附件已移到 {sample}。", {sample: sampleName(moved)}) : t("附件已更新。"));
    } catch (error) {
      setFileBusy(false);
      showError("file-error", error.message);
      await refreshFileDialogAfterConflict(error);
    }
  });
  $("delete-file").addEventListener("click", async () => {
    if (fileSaving || !fileTarget) return;
    const record = records.find(item => item.id === fileTarget.recordId), file = record?.files.find(item => item.id === fileTarget.fileId);
    if (!record || !file) return closeFileDialog({force: true});
    if (!confirm(t("把 {name} 移到回收站？附件会从样品中移除，可在“回收站”中恢复。", {name: file.name}))) return;
    setFileBusy(true);
    try {
      const shown = fileOriginal;
      const result = await api(`api/files/${encodeURIComponent(file.id)}/delete`, {method: "POST", body: JSON.stringify({record_revision: shown.revisions.get(shown.target)})});
      setFileBusy(false);
      closeFileDialog({force: true});
      await applyChangeResult(result, [shown.target]);
      toast(t("{name} 已移到回收站。", {name: file.name}));
    } catch (error) {
      setFileBusy(false);
      showError("file-error", error.message);
      await refreshFileDialogAfterConflict(error);
    }
  });
  for (const id of ["close-file-dialog", "cancel-file"]) $(id).addEventListener("click", () => closeFileDialog());
  $("file-dialog").addEventListener("cancel", event => { event.preventDefault(); closeFileDialog(); });

  const trashScopeValue = () => $("trash-all-projects").checked ? "" : projectId || "";
  function renderTrash() {
    const locale = language === "en" ? "en-US" : "zh-CN";
    const loading = trashScope === null;
    const scope = trashScope === null ? "" : trashScope ? projectLabel(trashScope) : t("全部项目");
    $("trash-subtitle").textContent = loading ? t("正在读取…") : t("{scope} · {count} 个附件 · {size}", {scope, count: trashItems.length, size: sizeText(trashTotal)});
    trashSelected = new Set([...trashSelected].filter(id => trashItems.some(item => item.id === id)));
    if (loading) {
      $("trash-content").textContent = t("正在读取…");
    } else {
      $("trash-content").innerHTML = trashItems.length ? `<table class="workflow-table trash-table"><thead><tr><th><span class="sr-only">${t("选择")}</span></th><th>${t("文件")}</th><th>${t("样品")}</th><th>${t("移入时间")}</th><th>${t("大小")}</th><th>${t("操作")}</th></tr></thead><tbody>${trashItems.map(item => {
        const id = escape(item.id), renaming = trashRenaming === item.id;
        const download = `<a class="button" href="api/files/${encodeURIComponent(item.id)}" download>${t("下载")}</a>`;
        const restore = item.record_archived ? `<span class="field-help">${t("样品已归档，请先恢复样品。")}</span>`
          : renaming ? `<div class="trash-rename"><input data-trash-name="${id}" maxlength="240" value="${escape(trashDrafts.get(item.id) ?? item.name)}" aria-label="${escape(t("恢复后的文件名"))}"><button data-trash-restore="${id}" class="primary">${t("确认恢复")}</button><button data-trash-cancel="${id}">${t("取消")}</button></div>`
          : `<button data-trash-restore="${id}">${t("恢复")}</button>${item.name_conflict ? `<small class="field-help">${t("原样品已有同名同类附件，恢复时需要改名。")}</small>` : ""}`;
        return `<tr><td><input type="checkbox" data-trash-select="${id}" ${trashSelected.has(item.id) ? "checked" : ""} aria-label="${escape(t("选择 {name}", {name: item.name}))}"></td>
          <td><span class="data-tag">${kindText(item.kind)}</span> <strong>${escape(item.name)}</strong></td><td>${escape(recordLabel(item, "sample_id"))}</td>
          <td>${escape(new Date(item.deleted_at).toLocaleString(locale))}</td><td>${sizeText(Number(item.size) || 0)}</td><td><div class="trash-actions">${restore}${download}</div></td></tr>`;
      }).join("")}</tbody></table>` : `<p class="empty">${t("回收站是空的。")}</p>`;
    }
    // Purging is only offered for rows of the scope that is actually shown.
    const ready = !trashBusy && !loading && trashScope === trashScopeValue();
    $("purge-selected").disabled = !ready || !trashSelected.size;
    $("purge-all").disabled = !ready || !trashItems.length;
    for (const control of $("trash-content").querySelectorAll("button,input")) control.disabled = trashBusy;
    $("trash-all-projects").disabled = trashBusy;
  }
  async function loadTrash() {
    const version = ++trashLoadVersion, scope = trashScopeValue();
    trashScope = null; renderTrash();
    let result;
    try { result = await api(`api/trash?project_id=${encodeURIComponent(scope)}`); }
    catch (error) { if (version === trashLoadVersion) throw error; return; }
    if (version !== trashLoadVersion) return;  // A newer scope was requested meanwhile.
    trashItems = Array.isArray(result.items) ? result.items.filter(item => typeof item?.id === "string") : [];
    trashTotal = Number(result.total_bytes) || 0;
    trashScope = scope;
    renderTrash();
  }
  async function trashAction(work) {
    if (trashBusy) return;
    trashBusy = true; $("trash-error").hidden = true; renderTrash();
    try { await work(); }
    catch (error) { showError("trash-error", error.message); if (error.status === 409) { try { await load(); } catch {} } }
    finally { trashBusy = false; try { await loadTrash(); } catch (error) { showError("trash-error", error.message); } }
  }
  async function openTrash() {
    trashSelected = new Set(); trashRenaming = ""; trashDrafts = new Map(); trashItems = []; trashTotal = 0; trashScope = null;
    $("trash-error").hidden = true;
    showModalDialog($("trash-dialog"));
    try { await loadTrash(); } catch (error) { showError("trash-error", error.message); }
  }
  async function restoreTrashItem(id) {
    const item = trashItems.find(entry => entry.id === id);
    if (!item || trashBusy) return;
    if (item.name_conflict && trashRenaming !== id) {
      trashRenaming = id; renderTrash();
      $("trash-content").querySelector(`[data-trash-name="${id}"]`)?.focus();
      return;
    }
    const body = {};
    if (trashRenaming === id) {
      const input = $("trash-content").querySelector(`[data-trash-name="${id}"]`);
      if (input) trashDrafts.set(id, input.value);
      const name = (trashDrafts.get(id) ?? item.name).trim();
      if (!name) return showError("trash-error", "请填写文件名。");
      body.name = name;
    }
    await trashAction(async () => {
      const owner = () => records.find(record => record.id === item.record_id)?.revision;
      if (!Number.isInteger(owner())) await load();
      const result = await api(`api/trash/${encodeURIComponent(id)}/restore`, {method: "POST", body: JSON.stringify({record_revision: owner(), ...body})});
      trashRenaming = ""; trashDrafts.delete(id);
      await applyChangeResult(result);
      toast(t("{name} 已恢复到 {sample}。", {name: result.file?.name || body.name || item.name, sample: recordLabel(item, "sample_id")}));
    });
  }
  async function purge(ids) {
    const chosen = trashItems.filter(item => ids.includes(item.id));
    if (!chosen.length || trashScope === null || trashScope !== trashScopeValue()) return;
    const size = sizeText(chosen.reduce((sum, item) => sum + (Number(item.size) || 0), 0));
    if (!confirm(t("永久删除 {count} 个附件（{size}）？文件副本会从本机删除，此操作不能撤销。", {count: chosen.length, size}))) return;
    const scope = trashScope;
    await trashAction(async () => {
      const body = {file_ids: chosen.map(item => item.id), confirm: "purge", ...(scope ? {project_id: scope} : {})};
      const result = await api("api/trash/purge", {method: "POST", body: JSON.stringify(body)});
      trashSelected.clear();
      if (Number.isInteger(result.trash_count)) { trashCount = result.trash_count; renderTrashCount(); }
      const pending = Number(result.pending_bytes) || 0;
      toast(t("已永久删除 {count} 个附件，释放 {size}。", {count: result.purged, size: sizeText(Number(result.bytes) || 0)})
        + (pending ? " " + t("另有 {size} 暂时无法从磁盘删除，下次启动时会重试。", {size: sizeText(pending)}) : ""));
    });
  }
  $("trash-view").addEventListener("click", openTrash);
  $("trash-all-projects").addEventListener("change", () => {
    trashSelected.clear();
    loadTrash().catch(error => showError("trash-error", error.message));
  });
  $("trash-content").addEventListener("change", event => {
    const box = event.target.closest("[data-trash-select]");
    if (!box) return;
    if (box.checked) trashSelected.add(box.dataset.trashSelect); else trashSelected.delete(box.dataset.trashSelect);
    renderTrash();
  });
  $("trash-content").addEventListener("input", event => {
    const input = event.target.closest("[data-trash-name]");
    if (input) trashDrafts.set(input.dataset.trashName, input.value);
  });
  $("trash-content").addEventListener("click", event => {
    const restore = event.target.closest("[data-trash-restore]");
    if (restore) return restoreTrashItem(restore.dataset.trashRestore);
    const cancel = event.target.closest("[data-trash-cancel]");
    if (cancel) { trashDrafts.delete(cancel.dataset.trashCancel); trashRenaming = ""; renderTrash(); }
  });
  $("trash-content").addEventListener("keydown", event => {
    const input = event.target.closest("[data-trash-name]");
    if (input && event.key === "Enter" && !event.isComposing) { event.preventDefault(); restoreTrashItem(input.dataset.trashName); }
  });
  $("purge-selected").addEventListener("click", () => purge([...trashSelected]));
  $("purge-all").addEventListener("click", () => purge(trashItems.map(item => item.id)));
  const trashDirty = () => $("trash-dialog").open && [...trashDrafts.values()].some(Boolean);
  const closeTrash = () => {
    if (trashBusy || (trashDirty() && !confirm(t("恢复用的新文件名尚未提交，确定放弃吗？")))) return;
    trashLoadVersion++; trashDrafts.clear(); trashRenaming = "";
    $("trash-dialog").close();
  };
  for (const id of ["close-trash", "trash-close"]) $(id).addEventListener("click", closeTrash);
  $("trash-dialog").addEventListener("cancel", event => { event.preventDefault(); closeTrash(); });

  // ---- Project settings: built-in fields, key fields, phase presets (PUT api/projects/{id}/settings) ----
  const BUILTIN_ROWS = [["precursor", "前驱体"], ["temperature", "温度 / °C"], ["duration", "反应 / 取样时间 · min"], ["materials", "溶剂 / 配体"]];
  // The draft and its revision belong to settingsLoadedFor; saving is possible only after that project loaded.
  let settingsProject = "", settingsRevision = 0, settingsBusy = false, settingsDirty = false, settingsLoadedFor = "";
  function settingsTemplateFields(project) {
    const template = templates[project];
    return (template?.fields || []).filter(field => ["text", "number", "single", "multi"].includes(field.type));
  }
  function fillProjectSettings(entry) {
    const settings = entry?.settings || {}, builtin = settings.builtin || {};
    settingsRevision = Number.isInteger(entry?.revision) ? entry.revision : 0;
    $("settings-builtin").innerHTML = `<table class="workflow-table settings-table"><thead><tr><th>${t("使用")}</th><th>${t("字段")}</th><th>${t("中文名称")}</th><th>${t("英文名称")}</th></tr></thead><tbody>${BUILTIN_ROWS.map(([field, label]) => {
      const row = builtin[field] || {}, names = row.label || {};
      return `<tr><td><input type="checkbox" data-builtin-enabled="${field}" ${row.enabled === false ? "" : "checked"} aria-label="${escape(t("使用 {field}", {field: t(label)}))}"></td><td>${escape(t(label))}</td>
        <td><input data-builtin-label="${field}" data-lang="zh" maxlength="40" value="${escape(names.zh || "")}" placeholder="${escape(I18n.translate(label, "zh"))}" aria-label="${escape(t("{field} 中文名称", {field: t(label)}))}"></td>
        <td><input data-builtin-label="${field}" data-lang="en" maxlength="40" value="${escape(names.en || "")}" placeholder="${escape(I18n.translate(label, "en"))}" aria-label="${escape(t("{field} 英文名称", {field: t(label)}))}"></td></tr>`;
    }).join("")}</tbody></table>`;
    const configured = Array.isArray(settings.key_fields) ? settings.key_fields : [];
    const fields = settingsTemplateFields(settingsProject);
    const same = (a, b) => a.section === b.section && String(a.label).toLowerCase() === String(b.label).toLowerCase();
    const stale = configured.filter(entry => !fields.some(field => same(field, entry)));
    $("settings-key-fields").innerHTML = (fields.length ? `<table class="workflow-table settings-table"><thead><tr><th>${t("关键字段")}</th><th>${t("模板字段")}</th><th>${t("区域")}</th><th>${t("缺少时提示")}</th></tr></thead><tbody>${fields.map((field, index) => {
      const entry = configured.find(item => same(item, field));
      return `<tr><td><input type="checkbox" data-key-pick="${index}" ${entry ? "checked" : ""} aria-label="${escape(t("设为关键字段：{field}", {field: field.label}))}"></td><td>${escape(field.label)}${field.unit ? ` <small class="muted">${escape(field.unit)}</small>` : ""}</td>
        <td>${t(field.section === "result" ? "结果" : "条件")}</td><td><input type="checkbox" data-key-missing="${index}" ${entry?.check_missing ? "checked" : ""} ${entry ? "" : "disabled"} aria-label="${escape(t("缺少时提示：{field}", {field: field.label}))}"></td></tr>`;
    }).join("")}</tbody></table>` : `<p class="empty">${t("这个项目还没有实验模板。先在“实验模板”中添加字段，再回来选择关键字段。")}</p>`)
      + (stale.length ? `<p class="field-help">${escape(t("以下关键字段已不在当前模板中，保存时会移除：{fields}", {fields: stale.map(entry => entry.label).join("、")}))}</p>` : "");
    $("settings-phases").value = (Array.isArray(settings.phase_presets) ? settings.phase_presets : []).join("\n");
    settingsDirty = false;
    syncProjectSettingsControls();
  }
  function syncProjectSettingsControls() {
    for (const control of $("project-settings-dialog").querySelectorAll("button,input,select,textarea")) control.disabled = settingsBusy;
    $("save-project-settings").disabled = settingsBusy || !settingsProject || settingsLoadedFor !== settingsProject;
    const delBtn = $("delete-project");
    const demoId = currentDemo();
    const isDemo = Boolean(settingsProject) && settingsProject === demoId;
    const nonDemoCount = projects.filter(item => item.id !== demoId).length;
    const canOfferDelete = Boolean(settingsProject) && !isDemo && projects.length > 1;
    delBtn.hidden = !canOfferDelete;
    if (canOfferDelete) {
      const projectSampleCount = records.filter(record => (record.project_id || "default") === settingsProject).length;
      const projectOpenReviews = reviewItems.filter(item => item.project_id === settingsProject && (!item.generated || item.status === "pending")).length;
      const canDelete = !isDemo && nonDemoCount > 1 && projectSampleCount === 0 && projectOpenReviews === 0;
      delBtn.disabled = settingsBusy || settingsLoadedFor !== settingsProject || !canDelete;
      if (nonDemoCount <= 1) delBtn.title = t("至少需要保留一个项目。");
      else if (projectSampleCount > 0 || projectOpenReviews > 0) delBtn.title = t("项目仍有样品或待核对项，无法删除。");
      else delBtn.title = "";
    } else {
      delBtn.disabled = true;
      delBtn.title = !isDemo && settingsProject && nonDemoCount <= 1 ? t("至少需要保留一个项目。") : "";
    }
    if (settingsBusy) return;
    for (const box of $("settings-key-fields").querySelectorAll("[data-key-missing]")) {
      box.disabled = !$("settings-key-fields").querySelector(`[data-key-pick="${box.dataset.keyMissing}"]`).checked;
    }
    const picked = $("settings-key-fields").querySelectorAll("[data-key-pick]:checked").length;
    for (const box of $("settings-key-fields").querySelectorAll("[data-key-pick]")) if (!box.checked) box.disabled = picked >= 8;
  }
  function projectSettingsDraft() {
    const builtin = {};
    for (const [field] of BUILTIN_ROWS) {
      const label = {};
      for (const input of $("settings-builtin").querySelectorAll(`[data-builtin-label="${field}"]`)) label[input.dataset.lang] = input.value.trim();
      builtin[field] = {enabled: $("settings-builtin").querySelector(`[data-builtin-enabled="${field}"]`).checked, label};
    }
    const fields = settingsTemplateFields(settingsProject);
    const key_fields = [...$("settings-key-fields").querySelectorAll("[data-key-pick]:checked")].map(box => {
      const field = fields[Number(box.dataset.keyPick)];
      return {section: field.section, label: field.label, check_missing: $("settings-key-fields").querySelector(`[data-key-missing="${box.dataset.keyPick}"]`).checked};
    });
    const phase_presets = [...new Set($("settings-phases").value.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
    return {builtin, key_fields, phase_presets};
  }
  async function loadProjectSettings(project) {
    settingsProject = project; settingsLoadedFor = ""; settingsDirty = false;
    $("settings-project-name").value = projects.find(item => item.id === project)?.name || "";
    $("settings-builtin").textContent = t("正在读取…"); $("settings-key-fields").textContent = ""; $("settings-phases").value = "";
    $("project-settings-error").hidden = true;
    settingsBusy = true; syncProjectSettingsControls();
    try {
      const entry = await api(`api/projects/${encodeURIComponent(project)}/settings`);
      if (settingsProject !== project) return;
      fillProjectSettings(entry);
      settingsLoadedFor = project;
    } catch (error) {
      if (settingsProject === project) { $("settings-builtin").textContent = ""; $("settings-key-fields").textContent = ""; }
      throw error;
    } finally { if (settingsProject === project) { settingsBusy = false; syncProjectSettingsControls(); } }
  }
  async function openProjectSettings() {
    const project = projectId || projects[0]?.id || "default";
    $("settings-project").innerHTML = projects.map(item => `<option value="${escape(item.id)}">${escape(projectLabel(item.id))}</option>`).join("");
    $("settings-project").value = project;
    $("settings-builtin").textContent = t("正在读取…"); $("settings-key-fields").textContent = "";
    showModalDialog($("project-settings-dialog"));
    try { await loadProjectSettings(project); } catch (error) { showError("project-settings-error", error.message); }
  }
  function closeProjectSettings() {
    if (settingsBusy || (settingsDirty && !confirm(t("项目设置尚未保存，确定放弃吗？")))) return;
    settingsDirty = false;
    $("project-settings-dialog").close();
  }
  $("project-settings-view").addEventListener("click", openProjectSettings);
  $("settings-project").addEventListener("change", async event => {
    const next = event.target.value;
    if (settingsDirty && !confirm(t("项目设置尚未保存，确定放弃吗？"))) { event.target.value = settingsProject; return; }
    try { await loadProjectSettings(next); } catch (error) { showError("project-settings-error", error.message); }
  });
  for (const type of ["input", "change"]) $("project-settings-dialog").addEventListener(type, event => {
    if (event.target.id === "settings-project" || event.target.id === "settings-project-name") return;
    settingsDirty = true;
    syncProjectSettingsControls();
  });
  $("save-project-settings").addEventListener("click", async () => {
    if (settingsBusy || settingsLoadedFor !== settingsProject) return;
    const draft = projectSettingsDraft(), project = settingsProject;
    if (draft.phase_presets.length > 20) return showError("project-settings-error", "物相预设最多 20 个。");
    if (draft.key_fields.length > 8) return showError("project-settings-error", "关键字段最多 8 个。");
    $("project-settings-error").hidden = true;
    settingsBusy = true; syncProjectSettingsControls();
    try {
      const entry = await api(`api/projects/${encodeURIComponent(project)}/settings`, {method: "PUT", body: JSON.stringify({settings: draft, revision: settingsRevision})});
      settingsBusy = false; settingsDirty = false;
      $("project-settings-dialog").close();
      try { await load(); } catch { configureProjects({...Object.fromEntries(PROJECT_SETTINGS), [project]: entry}); render(); }
      toast(t("项目设置已保存。"));
    } catch (error) {
      settingsBusy = false; syncProjectSettingsControls();
      showError("project-settings-error", error.message);
      if (error.status === 409) {
        // Another window saved first: show its settings instead of silently overwriting them.
        try { const latest = await api(`api/projects/${encodeURIComponent(project)}/settings`); if (settingsProject === project) { fillProjectSettings(latest); showError("project-settings-error", "项目设置已在其他窗口修改，已显示最新设置。请重新修改后保存。"); } } catch {}
      }
    }
  });
  for (const id of ["close-project-settings", "cancel-project-settings"]) $(id).addEventListener("click", closeProjectSettings);
  $("project-settings-dialog").addEventListener("cancel", event => { event.preventDefault(); closeProjectSettings(); });

  // ---- Catalog conventions in data/local-catalog.json (GET/PUT api/local-catalog) ----
  let conventionsRevision = "", conventionsBusy = false, conventionsDirty = false;
  // Aliases are edited as structured rows: a label and one alias per line, so names may contain "=" or commas.
  const COMMON_SOLVENT_ALIASES = [
    {label: "ODE", aliases: ["octadecene", "1-octadecene", "1-ODE", "octadec-1-ene"]},
    {label: "OA", aliases: ["oleic acid", "oleicacid", "oleicacide", "cis-9-octadecenoic acid"]},
    {label: "OLAM", aliases: ["oleylamine", "OAm", "OLA", "oleyl amine"]},
    {label: "SA", aliases: ["stearic acid", "stearicacid", "octadecanoic acid"]},
    {label: "TOP", aliases: ["trioctylphosphine", "tri-n-octylphosphine"]},
    {label: "TOPO", aliases: ["trioctylphosphine oxide", "tri-n-octylphosphine oxide"]},
    {label: "DMF", aliases: ["N,N-dimethylformamide", "dimethylformamide"]},
    {label: "DMSO", aliases: ["dimethyl sulfoxide", "dimethylsulfoxide"]},
    {label: "EtOH", aliases: ["ethanol", "ethyl alcohol"]},
    {label: "MeOH", aliases: ["methanol", "methyl alcohol"]},
    {label: "THF", aliases: ["tetrahydrofuran"]},
  ];
  function aliasRowHtml(entry) {
    return `<div class="alias-row" data-alias-row>
      <label><span>${escape(t("显示名称"))}</span><input data-alias-label maxlength="250" value="${escape(entry.label || "")}"></label>
      <label><span>${escape(t("别名（每行一个）"))}</span><textarea data-alias-list rows="2" spellcheck="false">${escape((entry.aliases || []).join("\n"))}</textarea></label>
      <button type="button" class="quiet danger" data-remove-alias>${escape(t("删除"))}</button></div>`;
  }
  function renderAliasRowsIn(container, entries) {
    container.innerHTML = (entries.length ? entries : [{label: "", aliases: []}]).map(aliasRowHtml).join("");
  }
  function renderAliasRows(entries) {
    renderAliasRowsIn($("conventions-aliases"), entries);
  }
  function renderSolventAliasRows(entries) {
    renderAliasRowsIn($("conventions-solvent-aliases"), entries);
  }
  function readAliasRowsFrom(container) {
    const entries = [];
    for (const [index, row] of [...container.querySelectorAll("[data-alias-row]")].entries()) {
      const label = row.querySelector("[data-alias-label]").value.trim();
      const aliases = [...new Set(row.querySelector("[data-alias-list]").value.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
      if (!label && !aliases.length) continue;
      if (!label) throw new Error(t("第 {line} 组缺少显示名称。", {line: index + 1}));
      entries.push({label, aliases});
    }
    return entries;
  }
  function readAliasRows() {
    return readAliasRowsFrom($("conventions-aliases"));
  }
  function readSolventAliasRows() {
    return readAliasRowsFrom($("conventions-solvent-aliases"));
  }
  function parseConventions() {
    const prefixes = [...new Set($("conventions-prefixes").value.split(/[\s,，、]+/).map(value => value.trim()).filter(Boolean))];
    const invalid = prefixes.find(prefix => !/^[A-Za-z]{1,20}$/.test(prefix));
    if (invalid) throw new Error(t("编号前缀只能包含 1–20 个英文字母：{prefix}", {prefix: invalid}));
    const precursor_aliases = readAliasRows();
    const solvent_aliases = readSolventAliasRows();
    let translations = {};
    const source = $("conventions-translations").value.trim();
    if (source) {
      try { translations = JSON.parse(source); } catch { throw new Error(t("英文标签与备注译法不是有效的 JSON。")); }
      if (!translations || typeof translations !== "object" || Array.isArray(translations)) throw new Error(t("英文标签与备注译法应为 JSON 对象。"));
      for (const rule of Array.isArray(translations.noteRules) ? translations.noteRules : []) {
        try { new RegExp(rule?.pattern, rule?.flags || ""); } catch { throw new Error(t("备注规则不是有效的正则表达式：{pattern}", {pattern: String(rule?.pattern)})); }
      }
    }
    return {notebook_prefixes: prefixes, precursor_aliases, solvent_aliases, translations};
  }
  let conventionsBlocked = false;
  function fillConventions(result, {refresh = true} = {}) {
    const catalog = result?.catalog || {};
    // The service may have just accepted a repaired prefix set; refresh the grouping shown on the page.
    if (refresh && Array.isArray(result?.active_prefixes) && result.active_prefixes.map(String).sort().join(",") !== [...notebookPrefixes].sort().join(",")) {
      load().catch(() => {});
    }
    const hasControlChar = entry => [entry.label, ...(entry.aliases || [])].some(value => /[\u0000-\u001f\u007f]/.test(String(value)));
    const unrepresentable = (Array.isArray(catalog.precursor_aliases) ? catalog.precursor_aliases : []).some(hasControlChar)
      || (Array.isArray(catalog.solvent_aliases) ? catalog.solvent_aliases : []).some(hasControlChar)
      || (Array.isArray(catalog.notebook_prefixes) ? catalog.notebook_prefixes : []).some(prefix => !/^[A-Za-z]{1,20}$/.test(String(prefix)));
    conventionsBlocked = result?.error_kind === "unparsable" || (Boolean(result?.error) && result?.error_kind !== "prefix_conflict") || unrepresentable;
    if (result?.error) showError("conventions-error", result.error);
    else if (unrepresentable) showError("conventions-error", "有名称或别名包含换行等控制字符，无法在这里编辑。请先停止程序，手工修改 local-catalog.json。");
    conventionsRevision = typeof result?.revision === "string" ? result.revision : "";
    $("conventions-prefixes").value = (catalog.notebook_prefixes || []).join(", ");
    const aliasEntries = Array.isArray(catalog.precursor_aliases) ? catalog.precursor_aliases : [];
    renderAliasRows(aliasEntries);
    const solventAliasEntries = Array.isArray(catalog.solvent_aliases) ? catalog.solvent_aliases : [];
    renderSolventAliasRows(solventAliasEntries);

    const translations = catalog.translations || {};
    $("conventions-translations").value = Object.keys(translations).some(key => Object.keys(translations[key] || {}).length) ? JSON.stringify(translations, null, 2) : "";
    conventionsDirty = false;
  }
  function syncConventionsControls() {
    for (const control of $("conventions-dialog").querySelectorAll("button,input,textarea")) control.disabled = conventionsBusy;
    if (!conventionsBusy && conventionsBlocked) {
      for (const control of $("conventions-dialog").querySelectorAll("input,textarea,#save-conventions,#add-alias-row,#add-solvent-alias-row,#load-common-solvent-aliases,[data-remove-alias]")) control.disabled = true;
    }
  }
  async function openConventions() {
    $("conventions-error").hidden = true;
    showModalDialog($("conventions-dialog"));
    conventionsBusy = true; syncConventionsControls();
    try { fillConventions(await api("api/local-catalog")); }
    catch (error) { showError("conventions-error", error.message); }
    finally { conventionsBusy = false; syncConventionsControls(); }
  }
  function closeConventions() {
    if (conventionsBusy || (conventionsDirty && !confirm(t("本地约定尚未保存，确定放弃吗？")))) return;
    conventionsDirty = false;
    $("conventions-dialog").close();
  }
  $("conventions-view").addEventListener("click", openConventions);
  $("add-alias-row").addEventListener("click", () => {
    if (conventionsBusy) return;
    $("conventions-aliases").insertAdjacentHTML("beforeend", aliasRowHtml({label: "", aliases: []}));
    conventionsDirty = true;
    $("conventions-aliases").lastElementChild.querySelector("[data-alias-label]").focus();
  });
  $("conventions-aliases").addEventListener("click", event => {
    const remove = event.target.closest("[data-remove-alias]");
    if (!remove || conventionsBusy) return;
    remove.closest("[data-alias-row]").remove();
    conventionsDirty = true;
  });
  $("add-solvent-alias-row").addEventListener("click", () => {
    if (conventionsBusy) return;
    $("conventions-solvent-aliases").insertAdjacentHTML("beforeend", aliasRowHtml({label: "", aliases: []}));
    conventionsDirty = true;
    $("conventions-solvent-aliases").lastElementChild.querySelector("[data-alias-label]").focus();
  });
  $("conventions-solvent-aliases").addEventListener("click", event => {
    const remove = event.target.closest("[data-remove-alias]");
    if (!remove || conventionsBusy) return;
    remove.closest("[data-alias-row]").remove();
    conventionsDirty = true;
  });
  $("load-common-solvent-aliases").addEventListener("click", () => {
    if (conventionsBusy || conventionsBlocked) return;
    let existingRows = [];
    try {
      existingRows = readSolventAliasRows();
    } catch (error) {
      return showError("conventions-error", error.message);
    }
    const claimed = new Set();
    for (const row of existingRows) {
      for (const term of [row.label, ...(row.aliases || [])]) claimed.add(precursorKey(term));
    }
    const toAdd = [];
    for (const preset of COMMON_SOLVENT_ALIASES) {
      const terms = [preset.label, ...preset.aliases].map(precursorKey);
      if (terms.some(key => claimed.has(key))) continue;
      for (const key of terms) claimed.add(key);
      toAdd.push({label: preset.label, aliases: [...preset.aliases]});
    }
    if (!toAdd.length) {
      return toast(t("常见溶剂别名已全部存在，未新增。"));
    }
    const merged = [...existingRows, ...toAdd];
    renderSolventAliasRows(merged);
    conventionsDirty = true;
    toast(t("已载入 {count} 组常见溶剂别名。", {count: toAdd.length}));
  });
  for (const type of ["input", "change"]) $("conventions-dialog").addEventListener(type, () => { conventionsDirty = true; });
  $("save-conventions").addEventListener("click", async () => {
    if (conventionsBusy || conventionsBlocked) return;
    let catalog;
    try { catalog = parseConventions(); } catch (error) { return showError("conventions-error", error.message); }
    $("conventions-error").hidden = true;
    conventionsBusy = true; syncConventionsControls();
    try {
      const result = await api("api/local-catalog", {method: "PUT", body: JSON.stringify({catalog, revision: conventionsRevision})});
      fillConventions(result, {refresh: false});
      conventionsBusy = false;
      $("conventions-dialog").close();
      try { await load(); } catch {}
      toast(t(result?.publication_pending ? "本地约定已保存，local-catalog.json 将在文件可写时自动更新。" : "本地约定已保存。"));
    } catch (error) {
      conventionsBusy = false; syncConventionsControls();
      showError("conventions-error", error.message);
    }
  });
  for (const id of ["close-conventions", "cancel-conventions"]) $(id).addEventListener("click", closeConventions);
  $("conventions-dialog").addEventListener("cancel", event => { event.preventDefault(); closeConventions(); });

  // ---- Project rename & empty project delete (PUT / DELETE api/projects/{id}) ----
  $("rename-project").addEventListener("click", async () => {
    const project = settingsProject, name = $("settings-project-name").value.trim();
    if (!project || settingsBusy) return;
    if (!name) return showError("project-settings-error", "请填写项目名称。");
    settingsBusy = true; syncProjectSettingsControls();
    try {
      await api(`api/projects/${encodeURIComponent(project)}`, {method: "PUT", body: JSON.stringify({name})});
      await load();
      $("settings-project").innerHTML = projects.map(item => `<option value="${escape(item.id)}">${escape(projectLabel(item.id))}</option>`).join("");
      $("settings-project").value = project;
      $("project-settings-error").hidden = true;
      toast(t("项目已改名为 {name}。", {name}));
    } catch (error) { showError("project-settings-error", error.message); }
    finally { settingsBusy = false; syncProjectSettingsControls(); }
  });
  $("delete-project").addEventListener("click", async () => {
    const project = settingsProject;
    const demoId = currentDemo();
    const nonDemoCount = projects.filter(item => item.id !== demoId).length;
    if (!project || settingsBusy || nonDemoCount <= 1 || project === demoId) return;
    const name = projectLabel(project);
    if (!confirm(t("删除空白项目“{name}”？该项目下没有任何样品，删除后不可恢复。", {name}))) return;
    settingsBusy = true; syncProjectSettingsControls();
    $("project-settings-error").hidden = true;
    try {
      await api(`api/projects/${encodeURIComponent(project)}`, {method: "DELETE"});
      settingsDirty = false;
      if (projectId === project) {
        projectId = projects.find(item => item.id !== project && item.id !== demoId)?.id || projects.find(item => item.id !== project)?.id || "";
        try { localStorage.setItem("catalog-project", projectId); } catch {}
      }
      await load();
      settingsBusy = false;
      $("project-settings-dialog").close();
      toast(t("已删除空白项目 {name}。", {name}));
    } catch (error) {
      settingsBusy = false; syncProjectSettingsControls();
      showError("project-settings-error", error.message);
    }
  });

  // ---- Demo catalog (POST / DELETE api/demo) ----
  const currentDemo = () => demoProjectId === undefined ? (projects.some(project => project.id === "demo") ? "demo" : null) : demoProjectId;
  const demoExists = () => Boolean(currentDemo());
  async function createDemo() {
    const result = await api("api/demo", {method: "POST", body: "{}"});
    await load();
    return result;
  }
  $("demo-view").addEventListener("click", async () => {
    try {
      if (demoExists()) {
        if (!confirm(t("删除示例实验库？程序生成的示例样品和附件会永久删除；你自己添加的样品会保留。其他项目不受影响。"))) return;
        const demo = currentDemo();
        const result = await api("api/demo", {method: "DELETE", body: JSON.stringify({confirm: "delete-demo"})});
        if (projectId === demo && !result.project_kept) projectId = projects.find(item => item.id !== demo)?.id || "";
        await load();
        toast(result.project_kept && !result.kept_records
          ? t("已删除示例数据（{count} 条样品）。“{name}”中还有你添加的待核对事项，项目已保留，可以在项目设置里改名。", {count: result.deleted_records, name: projectLabel(demo)})
          : result.project_kept
          ? t("已删除示例数据（{count} 条样品）。你添加的 {kept} 条样品保留在“{name}”中，可以在项目设置里改名。", {count: result.deleted_records, kept: result.kept_records, name: projectLabel(demo)})
          : t("已删除示例实验库（{count} 条样品）。", {count: result.deleted_records}));
      } else {
        const result = await createDemo();
        selectProject(result.project_id || "demo");
        toast(t("已载入示例实验库：{count} 条虚构样品，可随时删除。", {count: result.records}));
      }
    } catch (error) { toast(I18n.translateError(error.message, language)); }
  });

  // ---- Onboarding wizard ----
  let onboardingStep = 0, onboardingBusy = false, onboardingShown = false;
  const ONBOARDING_STEPS = ["项目名称", "实验类型", "备份", "示例实验库"];
  function renderOnboarding() {
    for (const section of $("onboarding-dialog").querySelectorAll("[data-onboarding-step]")) section.hidden = Number(section.dataset.onboardingStep) !== onboardingStep;
    $("onboarding-step-label").textContent = t("第 {step} / {total} 步 · {name}", {step: onboardingStep + 1, total: ONBOARDING_STEPS.length, name: t(ONBOARDING_STEPS[onboardingStep])});
    $("onboarding-back").hidden = onboardingStep === 0;
    $("onboarding-next").textContent = t(onboardingStep === ONBOARDING_STEPS.length - 1 ? "完成" : "下一步");
    for (const control of $("onboarding-dialog").querySelectorAll("button,input")) control.disabled = onboardingBusy;
  }
  function openOnboarding() {
    onboardingShown = true; onboardingStep = 0;
    $("onboarding-error").hidden = true;
    $("onboarding-project-name").value = projectLabel(projects[0]?.id || "default");
    $("onboarding-demo").checked = false;
    renderOnboarding();
    showModalDialog($("onboarding-dialog"));
    $("onboarding-project-name").focus();
  }
  async function markOnboardingDone() {
    try { await api("api/onboarding/done", {method: "POST", body: "{}"}); } catch {}
  }
  // Applies a preset to a project that has no template yet: the example template plus matching project settings.
  async function applyPreset(project, preset) {
    if (preset === "solution" || preset === "later") return false;
    const saved = PROJECT_SETTINGS.get(project);
    const settingsRevision = Number.isInteger(saved?.revision) ? saved.revision : 0;
    if (templates[project] || settingsRevision > 0) return true;  // kept as it is
    const template = exampleTemplate(preset);
    const fields = template.fields.filter(field => field.section === "condition").slice(0, 2);
    const off = preset === "film" ? ["precursor", "materials"] : [];
    const builtin = Object.fromEntries(["precursor", "temperature", "duration", "materials"].map(field => [field, {enabled: !off.includes(field), label: {zh: "", en: ""}}]));
    try {
      await api(`api/projects/${encodeURIComponent(project)}/preset`, {method: "POST", body: JSON.stringify({template,
        settings: {builtin, key_fields: fields.map(field => ({section: field.section, label: field.label, check_missing: false})), phase_presets: []},
        expected_template_revision: 0, expected_settings_revision: settingsRevision})});
    } catch (error) {
      if (error.status === 409) return true;  // configured in another window meanwhile: nothing was changed
      throw error;
    }
    return false;
  }
  async function finishOnboarding() {
    const project = projects[0]?.id || "default";
    const name = $("onboarding-project-name").value.trim();
    const preset = $("onboarding-dialog").querySelector('[name="onboarding-preset"]:checked')?.value || "solution";
    onboardingBusy = true; renderOnboarding(); $("onboarding-error").hidden = true;
    try {
      if (name && name !== projectLabel(project)) await api(`api/projects/${encodeURIComponent(project)}`, {method: "PUT", body: JSON.stringify({name})});
      const kept = await applyPreset(project, preset);
      if ($("onboarding-demo").checked && !demoExists()) await api("api/demo", {method: "POST", body: "{}"});
      await markOnboardingDone();
      onboardingBusy = false;
      $("onboarding-dialog").close();
      projectId = project;
      await load();
      toast(t(kept ? "设置完成。项目已有模板或设置，已原样保留。" : "设置完成，可以开始记录实验了。"));
      if ($("onboarding-backup").checked) openBackup();
    } catch (error) {
      onboardingBusy = false; renderOnboarding();
      showError("onboarding-error", error.message);
    }
  }
  $("onboarding-next").addEventListener("click", () => {
    if (onboardingBusy) return;
    if (onboardingStep === 0 && !$("onboarding-project-name").value.trim()) return showError("onboarding-error", "请填写项目名称。");
    $("onboarding-error").hidden = true;
    if (onboardingStep < ONBOARDING_STEPS.length - 1) { onboardingStep++; renderOnboarding(); return; }
    finishOnboarding();
  });
  $("onboarding-back").addEventListener("click", () => { if (!onboardingBusy && onboardingStep > 0) { onboardingStep--; renderOnboarding(); } });
  const skipOnboarding = async () => {
    if (onboardingBusy) return;
    $("onboarding-dialog").close();
    await markOnboardingDone();
  };
  for (const id of ["skip-onboarding", "close-onboarding"]) $(id).addEventListener("click", skipOnboarding);
  $("onboarding-dialog").addEventListener("cancel", event => { event.preventDefault(); skipOnboarding(); });

  // ---- Record import (api/import/records/*) ----
  let riUpload = null, riFile = null, riPreview = null, riBusy = false, riDirty = false, riBatch = null, riSheets = [];
  const IMPORT_GENERIC = {sample_id: ["编号", "样品", "sample", "id"], experiment_no: ["批次", "batch", "experiment"], duration: ["时间", "time"]};
  const IMPORT_GUESSES = {
    sample_id: ["样品编号", "sample id", "sampleid", "sample_id", "sample no", "sample number"],
    experiment_no: ["实验编号", "experiment no", "experiment number", "experiment_no", "batch no"],
    series: ["系列", "实验系列", "series"],
    experiment_date: ["日期", "实验日期", "date", "experiment date"],
    precursors: ["前驱体", "precursor", "precursors"],
    temperature: ["温度", "反应温度", "temperature", "temp"],
    duration: ["反应时间", "取样时间", "时长", "duration", "reaction time"],
    solvents: ["溶剂", "配体", "溶剂 / 配体", "溶剂/配体", "solvent", "solvents", "ligand", "ligands"],
    notes: ["备注", "说明", "notes", "note", "remarks", "comment"],
  };
  function importTargets(project) {
    const builtins = [["sample_id", t("样品编号（必填）")], ["experiment_no", t("实验编号")], ["series", t("实验系列")], ["experiment_date", t("实验日期")],
      ["precursors", builtinCaption(project, "precursor", language), "precursor"], ["temperature", builtinCaption(project, "temperature", language), "temperature"],
      ["duration", builtinCaption(project, "duration", language), "duration"], ["solvents", builtinCaption(project, "materials", language), "materials"], ["notes", t("备注")]]
      .filter(([, , field]) => !field || builtinEnabled(project, field)).map(([value, label]) => ({value, label}));
    const template = (templates[project]?.fields || []).map(field => ({value: `template:${field.key}`, label: t("模板：{field}", {field: field.label + (field.unit ? ` (${field.unit})` : "")}), field}));
    return [...builtins, ...template];
  }
  // Auto-mapping guesses only what is unambiguous: a header that is exactly a field name, or a field name followed by that
  // field's own unit ("温度 (°C)", "Reaction time / min"). Names ignore case; units compare exactly except the spellings
  // listed here. A column is guessed only when one field fits it and no other column fits that field; the rest is mapped
  // by hand.
  const UNIT_ALIASES = [["°C", "℃", "°c"], ["min", "Min", "mins", "minute", "minutes", "分钟"]];
  const BUILTIN_UNITS = {temperature: "°C", duration: "min"};
  const normHeader = value => String(value).replace(/（/g, "(").replace(/）/g, ")").replace(/\s+/g, " ").replace(/\s*([()\/])\s*/g, "$1").trim();
  const unitSpellings = unit => unit ? (UNIT_ALIASES.find(group => group.includes(unit)) || [unit]).map(normHeader) : [];
  function headerFits(header, names, units, withUnit) {
    const text = normHeader(header);
    // The unit suffix is removed exactly (case-sensitive) before the remaining name is compared without case.
    const bases = !withUnit ? [text] : (units.length ? units.flatMap(unit => [`(${unit})`, `/${unit}`]) : ["()"])
      .filter(suffix => text.length > suffix.length && text.endsWith(suffix)).map(suffix => text.slice(0, -suffix.length));
    return bases.some(base => names.some(name => base.toLowerCase() === normHeader(name).toLowerCase()));
  }
  function guessTargets(headers, targets) {
    // One pass: each column collects every field it fits by any rule (exact name, or name plus the field's unit). A
    // column is guessed only when it fits exactly one field and no other column fits that field.
    const options = targets.flatMap(target => {
      const names = target.field ? [target.field.label] : [...(IMPORT_GUESSES[target.value] || []), ...(IMPORT_GENERIC[target.value] || [])];
      const units = unitSpellings(target.field ? target.field.unit : BUILTIN_UNITS[target.value]);
      return names.length ? [{target: target.value, names, units}] : [];
    });
    const fits = headers.map(header => options.filter(option => headerFits(header, option.names, option.units, false) || headerFits(header, option.names, option.units, true)).map(option => option.target));
    return fits.map(list => list.length === 1 && fits.filter(other => other.includes(list[0])).length === 1 ? list[0] : "");
  }
  function renderImportMapping() {
    const box = $("ri-mapping");
    if (!riUpload) { box.innerHTML = ""; return; }
    const targets = importTargets($("ri-project").value);
    const previous = new Map([...box.querySelectorAll("[data-import-column]")].map(select => [select.dataset.importColumn, select.value]));
    const guesses = guessTargets(riUpload.columns, targets);
    box.innerHTML = `<table class="workflow-table import-mapping"><thead><tr><th>${t("表格列")}</th><th>${t("示例值")}</th><th>${t("导入到")}</th></tr></thead><tbody>${riUpload.columns.map((header, index) => {
      let value = previous.has(String(index)) ? previous.get(String(index)) : guesses[index];
      if (value && !value.startsWith("extra:") && !targets.some(item => item.value === value)) value = "";
      const samples = riUpload.rows.slice(0, 3).map(row => row[index] ?? "").filter(Boolean).join(" · ");
      const extra = `extra:${header}`;
      return `<tr><th scope="row">${escape(header)}</th><td class="muted">${escape(samples)}</td><td><select data-import-column="${index}" aria-label="${escape(t("{column} 导入到", {column: header}))}">
        <option value="">${escape(t("不导入"))}</option>${targets.map(item => `<option value="${escape(item.value)}" ${item.value === value ? "selected" : ""}>${escape(item.label)}</option>`).join("")}
        <option value="${escape(extra)}" ${value === extra ? "selected" : ""}>${escape(t("自定义条件：{name}", {name: header}))}</option></select></td></tr>`;
    }).join("")}</tbody></table>`;
  }
  function importMapping() {
    const mapping = {};
    for (const select of $("ri-mapping").querySelectorAll("[data-import-column]")) if (select.value) mapping[select.dataset.importColumn] = select.value;
    return mapping;
  }
  function checkImportMapping(mapping) {
    const values = Object.values(mapping);
    if (values.filter(value => value === "sample_id").length !== 1) return "请把一列导入到“样品编号”。";
    const single = values.filter(value => !value.startsWith("extra:"));
    if (new Set(single).size !== single.length) return "每个字段只能对应一列，请检查重复的选择。";
    return "";
  }
  function renderImportPreview() {
    const box = $("ri-preview");
    if (!riPreview) { box.innerHTML = ""; $("ri-summary").textContent = riUpload ? t("共 {count} 行。选择对应字段后点“预览”。", {count: riUpload.total_rows}) : ""; return; }
    const counts = riPreview.counts || {};
    $("ri-summary").textContent = t("预览：新建 {create} 条，跳过 {skip} 条，错误 {error} 条。", {create: counts.create || 0, skip: counts.skip || 0, error: counts.error || 0});
    const actions = {create: "新建", skip: "跳过", error: "错误"};
    const rows = [...riPreview.rows].sort((a, b) => Number(b.action === "error") - Number(a.action === "error") || a.row - b.row).slice(0, 300);
    box.innerHTML = `<table class="workflow-table import-preview"><thead><tr><th>${t("行")}</th><th>${t("样品编号")}</th><th>${t("结果")}</th><th>${t("说明")}</th></tr></thead><tbody>${rows.map(row => `<tr class="import-${escape(row.action)}"><td>${escape(row.row)}</td><td>${escape(row.sample_id || "")}</td><td>${escape(t(actions[row.action] || row.action))}</td><td>${escape((row.errors || []).map(error => I18n.translateError(error, language)).join("；"))}</td></tr>`).join("")}</tbody></table>`
      + (riPreview.rows.length > rows.length ? `<p class="field-help">${escape(t("只显示前 {count} 行，错误行排在最前。", {count: rows.length}))}</p>` : "");
  }
  function syncImportControls() {
    for (const control of $("records-import-dialog").querySelectorAll("button,input,select")) control.disabled = riBusy;
    if (riBusy) return;
    $("ri-preview-button").disabled = !riUpload || Boolean(riBatch);
    const counts = riPreview?.counts || {};
    $("ri-commit").disabled = !riPreview || Boolean(riBatch) || Boolean(counts.error) || !counts.create;
    $("ri-undo").hidden = !riBatch;
    $("ri-sheet-label").hidden = riSheets.length < 2;
  }
  function resetImport() {
    riUpload = null; riFile = null; riPreview = null; riDirty = false; riBatch = null; riSheets = [];
    $("ri-file").value = ""; $("ri-file-name").textContent = "";
    renderImportMapping(); renderImportPreview(); syncImportControls();
  }
  function openRecordsImport() {
    $("ri-project").innerHTML = projects.map(item => `<option value="${escape(item.id)}">${escape(projectLabel(item.id))}</option>`).join("");
    $("ri-project").value = projectId && projects.some(item => item.id === projectId) ? projectId : projects[0]?.id || "default";
    $("records-import-error").hidden = true;
    resetImport();
    showModalDialog($("records-import-dialog"));
  }
  async function parseImportFile(sheet = "") {
    if (!riFile) return;
    riUpload = null; riPreview = null; riBatch = null;
    $("ri-mapping").innerHTML = ""; renderImportMapping(); renderImportPreview();
    riBusy = true; syncImportControls(); $("records-import-error").hidden = true;
    try {
      const query = new URLSearchParams({name: riFile.name, lang: language, ...(sheet ? {sheet} : {})});
      riUpload = await api(`api/import/records/parse?${query}`, {method: "POST", body: riFile, headers: {"Content-Type": "application/octet-stream"}});
      riPreview = null; riDirty = true;
      riSheets = riUpload.sheets || [];
      $("ri-sheet").innerHTML = riSheets.map(name => `<option value="${escape(name)}" ${name === riUpload.sheet ? "selected" : ""}>${escape(name)}</option>`).join("");
      $("ri-mapping").innerHTML = "";
      renderImportMapping(); renderImportPreview();
    } catch (error) {
      showError("records-import-error", error.message);
      // The selected sheet failed; other sheets of the workbook may still be importable.
      riSheets = Array.isArray(error.payload?.sheets) ? error.payload.sheets : [];
      $("ri-sheet").innerHTML = riSheets.map(name => `<option value="${escape(name)}" ${name === error.payload?.sheet ? "selected" : ""}>${escape(name)}</option>`).join("");
    }
    finally { riBusy = false; syncImportControls(); }
  }
  async function runImport(commit) {
    const mapping = importMapping(), problem = checkImportMapping(mapping);
    if (problem) return showError("records-import-error", problem);
    const body = {upload_id: riUpload.upload_id, project_id: $("ri-project").value, mapping, existing: $("ri-existing").value, lang: language};
    riBusy = true; syncImportControls(); $("records-import-error").hidden = true;
    try {
      if (!commit) {
        riPreview = await api("api/import/records/preview", {method: "POST", body: JSON.stringify(body)});
      } else {
        const result = await api("api/import/records/commit", {method: "POST", body: JSON.stringify({...body, token: riPreview.token})});
        riBatch = result.batch_id; riDirty = false;
        $("ri-summary").textContent = t("已导入 {created} 条样品，跳过 {skipped} 条。", {created: result.created, skipped: result.skipped});
        projectId = body.project_id;
        await load();
        toast(t("已导入 {created} 条样品。之后也可以在“修改历史”中撤回这次导入。", {created: result.created}));
      }
      if (!commit) renderImportPreview();
    } catch (error) {
      showError("records-import-error", error.message);
      if (commit && error.status === 409) riPreview = null;
      if (commit) renderImportPreview();
    } finally { riBusy = false; syncImportControls(); }
  }
  function selectRecordsImportFile(file) {
    riFile = file || null;
    $("ri-file-name").textContent = riFile ? `${riFile.name} · ${sizeText(riFile.size)}` : "";
    riUpload = null; riPreview = null; riBatch = null; riSheets = [];
    $("ri-mapping").innerHTML = ""; renderImportMapping(); renderImportPreview(); syncImportControls();
    if (riFile) parseImportFile();
  }
  $("records-import-view").addEventListener("click", openRecordsImport);
  $("ri-choose").addEventListener("click", () => $("ri-file").click());
  $("ri-file").addEventListener("change", () => selectRecordsImportFile($("ri-file").files[0] || null));
  bindDropZone($("records-import-dialog").querySelector(".dialog-body"), files => {
    const chosen = files.find(item => /\.(csv|xlsx)$/i.test(item.name));
    if (!chosen) return showError("records-import-error", "请在文件选择框或拖入 CSV / .xlsx 文件。");
    $("ri-file").value = "";
    selectRecordsImportFile(chosen);
  }, () => !riBusy && $("records-import-dialog").open);
  $("ri-sheet").addEventListener("change", () => parseImportFile($("ri-sheet").value));
  for (const id of ["ri-project", "ri-existing"]) $(id).addEventListener("change", () => {
    riPreview = null; if (id === "ri-project") { $("ri-mapping").innerHTML = ""; renderImportMapping(); }
    renderImportPreview(); syncImportControls();
  });
  $("ri-mapping").addEventListener("change", () => { riPreview = null; riDirty = true; renderImportPreview(); syncImportControls(); });
  $("ri-preview-button").addEventListener("click", () => { if (!riBusy && riUpload) runImport(false); });
  $("ri-commit").addEventListener("click", () => { if (!riBusy && riPreview && !riBatch) runImport(true); });
  $("ri-undo").addEventListener("click", async () => {
    if (riBusy || !riBatch) return;
    if (!confirm(t("把这次导入的样品全部归档？导入后被修改过的样品会保留。归档的样品可以恢复。"))) return;
    riBusy = true; syncImportControls();
    try {
      const result = await api(`api/import/batches/${encodeURIComponent(riBatch)}/archive`, {method: "POST", body: JSON.stringify({lang: language})});
      riBatch = null;
      await load();
      $("ri-summary").textContent = archiveSummary(result);
    } catch (error) { showError("records-import-error", error.message); }
    finally { riBusy = false; syncImportControls(); }
  });
  const closeRecordsImport = () => {
    if (riBusy || (riDirty && !confirm(t("导入尚未完成，确定关闭吗？")))) return;
    riDirty = false;
    $("records-import-dialog").close();
  };
  for (const id of ["close-records-import", "ri-cancel"]) $(id).addEventListener("click", closeRecordsImport);
  $("records-import-dialog").addEventListener("cancel", event => { event.preventDefault(); closeRecordsImport(); });

  const backupStale = status => {
    const time = Date.parse(status?.last?.time || "");
    return !Number.isFinite(time) || Date.now() - time > (status.stale_after_days || 7) * 864e5;
  };
  function renderBackupBadge() {
    const stale = Boolean(backupStatus) && backupStale(backupStatus);
    $("backup-badge").hidden = !stale;
    $("backup-badge").title = stale ? t(backupStatus.last ? "距上次备份已超过 {days} 天" : "尚未备份", {days: backupStatus.stale_after_days || 7}) : "";
  }
  function renderBackup() {
    const status = backupStatus || {state: "idle"}, last = status.last;
    const locale = language === "en" ? "en-US" : "zh-CN";
    $("backup-last").textContent = last
      ? t("上次备份：{time} · {kind} · {files} 个附件，{size}", {time: new Date(last.time).toLocaleString(locale),
        kind: t(last.kind === "folder" ? "文件夹" : "ZIP 下载"), files: last.files, size: sizeText(last.bytes || 0)}) + (last.path ? " · " + last.path : "")
      : t("这台电脑上还没有完成过备份。");
    const running = status.state === "running" || backupStarting;
    $("backup-progress").hidden = !running && !["done", "failed"].includes(status.state);
    $("backup-bar").max = Math.max(status.total_bytes || 0, 1);
    $("backup-bar").value = status.state === "done" ? $("backup-bar").max : status.done_bytes || 0;
    let message = "";
    if (backupStarting || status.phase === "prepare") message = t("正在检查备份文件夹和数据库…");
    else if (running && status.phase === "database") message = t("正在写入数据库快照…");
    else if (running) message = t("正在复制：{done} / {total} 个文件 · {copied} / {size}", {done: status.done_files, total: status.total_files,
      copied: sizeText(status.done_bytes || 0), size: sizeText(status.total_bytes || 0)});
    else if (status.state === "done") message = t("备份完成：新复制 {count} 个文件（{size}）。", {count: status.copied_files, size: sizeText(status.copied_bytes || 0)});
    $("backup-progress-text").textContent = message;
    if (status.state === "failed" && status.error) showError("backup-error", status.error);
    for (const id of ["backup-path", "browse-backup-folder", "backup-verify", "start-backup"]) $(id).disabled = running;
    $("backup-zip").classList.toggle("disabled", running);
    $("backup-zip").setAttribute("aria-disabled", String(running));
    renderBackupBadge();
  }
  async function pollBackup() {
    clearTimeout(backupTimer); backupTimer = null;
    try { backupStatus = await api("api/backup/status"); }
    catch (error) { showError("backup-error", error.message); return; }
    renderBackup();
    if (backupStatus.state === "running") backupTimer = setTimeout(pollBackup, 800);
  }
  function openBackup() {
    $("backup-error").hidden = true;
    if (!$("backup-path").value) $("backup-path").value = backupStatus?.folder || "";
    showModalDialog($("backup-dialog"));
    renderBackup();
    pollBackup();
  }
  $("backup-view").addEventListener("click", openBackup);
  $("open-backup").addEventListener("click", openBackup);
  $("browse-backup-folder").addEventListener("click", async () => {
    const bridge = window.pywebview?.api;
    if (!bridge || backupStarting || backupStatus?.state === "running") return;
    try {
      const chosen = await bridge.pick_folder($("backup-path").value.trim());
      if (chosen) $("backup-path").value = chosen;
    } catch (error) {
      showError("backup-error", error?.message || String(error));
    }
  });
  $("start-backup").addEventListener("click", async () => {
    if (backupStarting || backupStatus?.state === "running") return;
    const path = $("backup-path").value.trim();
    if (!path) return showError("backup-error", "请填写备份文件夹的完整路径。");
    $("backup-error").hidden = true; backupStarting = true; renderBackup();
    try {
      backupStatus = await api("api/backup/folder", {method: "POST", body: JSON.stringify({path, verify: $("backup-verify").checked})});
    } catch (error) {
      showError("backup-error", error.message);
    } finally { backupStarting = false; }
    renderBackup();
    if (backupStatus?.state === "running") backupTimer = setTimeout(pollBackup, 500);
  });
  $("backup-zip").addEventListener("click", event => {
    if (backupStarting || backupStatus?.state === "running") return event.preventDefault();
    toast(t("正在生成 ZIP，完成后浏览器会开始下载；请勿重复点击。"));
  });
  // A running backup keeps polling after the dialog closes so the close guard and badge stay accurate.
  const closeBackup = () => {
    if (backupStatus?.state !== "running") { clearTimeout(backupTimer); backupTimer = null; }
    $("backup-dialog").close();
  };
  $("close-backup").addEventListener("click", closeBackup);
  $("backup-done").addEventListener("click", closeBackup);
  $("backup-dialog").addEventListener("cancel", event => { event.preventDefault(); closeBackup(); });

  async function openAttachmentExternal(fileId, target = "default") {
    const bridge = window.pywebview?.api;
    if (!bridge || !fileId) return;
    try {
      const result = await bridge.open_attachment_external(fileId, target);
      if (result?.revealed_only) toast(t("该格式不在直接打开白名单内，已在文件夹中选中只读副本。"));
      else toast(t(target === "lab-plot-toolbox" ? "已打开 Lab Plot Toolbox 并在文件夹中选中只读副本，可直接拖入窗口。" : "已打开只读附件副本。"));
    } catch (error) {
      toast(I18n.translateError(error?.message || String(error), language));
    }
  }

  function fileListHtml(files, manage = false) {
    return files.map(file => {
      const extButtons = desktopInfo?.desktop
        ? `<button type="button" class="quiet file-ext-btn" data-open-external="${escape(file.id)}" data-open-target="default" title="${escape(t("在默认程序中打开只读副本"))}">${text("外部打开")}</button>`
          + (desktopInfo.has_lab_plot_toolbox && isToolboxFile(file) ? `<button type="button" class="quiet file-ext-btn" data-open-external="${escape(file.id)}" data-open-target="lab-plot-toolbox" title="${escape(t("在 Lab Plot Toolbox 中打开"))}">Toolbox</button>` : "")
        : "";
      return `<li><span class="data-tag ${file.kind === "NMR" ? "nmr" : ""}">${kindText(file.kind)}</span><div class="file-meta"><strong>${escape(file.name)}</strong><small>${sizeText(file.size)} · SHA-256 ${escape(file.sha256.slice(0, 12))}…</small>${file.source ? `<small>${text("来源副本：")}${escape(file.source)}</small>` : ""}</div>${extButtons}${manage ? `<button type="button" class="quiet" data-manage-file="${escape(file.id)}">${text("管理")}</button>` : ""}<a class="button" href="api/files/${encodeURIComponent(file.id)}" download>${text("下载")}</a></li>`;
    }).join("") || `<li class="muted">${text("尚未关联数据文件。")}</li>`;
  }

  function openDetail(id) {
    detailId = id;
    clearDetailUploadQueue();
    const record = records.find(item => item.id === id);
    if (!record) return;
    $("detail-title").textContent = recordLabel(record, "sample_id");
    const builtinKeys = {"前驱体": "precursor", "温度 / °C": "temperature", "反应 / 取样时间 · min": "duration", "溶剂 / 配体": "materials"};
    const fields = [["实验项目", projectLabel(record.project_id)], ["实验编号", record.experiment_no || record.sample_id], ["前驱体", record.precursor], ["温度 / °C", record.temperature], ["反应 / 取样时间 · min", record.duration],
      ["溶剂 / 配体", materialSummary(record)], ["实验日期", record.experiment_date]].filter(([name]) => !builtinKeys[name] || builtinEnabled(record.project_id, builtinKeys[name]));
    const keyHtml = keyFieldsOf(record.project_id).map(info => `<div class="key-field-row"><dt>${escape(info.label)}</dt><dd>${display(keyFieldText(keyFieldValue(record, info)))}</dd></div>`).join("");
    const fieldHtml = fields.map(([name, value]) => `<div><dt>${builtinKeys[name] && builtinCustomLabel(record.project_id, builtinKeys[name], language) ? escape(builtinCaption(record.project_id, builtinKeys[name], language)) : text(name)}</dt><dd ${name === "实验项目" ? 'id="detail-project"' : ""}>${display(value)}</dd></div>`).join("") + keyHtml +
      record.extra_conditions.map(item => `<div><dt>${escape(item.name)}</dt><dd>${display(item.value === "" ? "" : item.value + (item.unit ? " " + item.unit : ""))}</dd></div>`).join("");
    $("detail-content").innerHTML = `<div class="detail-meta">${statusTag(record.status)}<span id="detail-series">${escape(recordLabel(record, "series") || t("未分类"))}</span>${record.archived ? text("已归档 · 可恢复") : ""}</div>
      <dl class="detail-grid">${fieldHtml}${templateValuesHtml(record, "condition")}</dl>${lineageHtml(record)}
      <section class="detail-section"><div class="workspace-section-heading"><h3>${text("结果摘要")}</h3><button type="button" class="quiet" data-edit-result="${escape(record.id)}">${text("编辑结果")}</button></div><div id="detail-result-content">${resultHtml(record)}</div></section>
      <section class="detail-section"><h3>${text("实验观察与备注")}</h3><div class="notes" id="detail-notes"></div><details id="detail-notes-original" class="notes-original" hidden><summary>${text("查看原文")}</summary><div class="notes">${escape(record.notes)}</div></details></section>
      <section class="detail-section"><h3>${text("数据附件")} <span class="muted">${record.files.length}</span></h3>
      <ul class="files-list">${fileListHtml(record.files, !record.archived)}</ul>
      <div class="upload-box" title="${escape(t("将文件拖放到此处，或按 Ctrl+V 粘贴截图"))}"><div><label for="upload-kind">${text("数据类别")}</label><div class="select-with-action"><select id="upload-kind"></select><button type="button" id="add-upload-kind" class="icon-button" aria-label="${escape(t("新增类别"))}" data-i18n-aria-label="新增类别" title="${escape(t("新增类别"))}" data-i18n-title="新增类别"><svg class="icon" aria-hidden="true"><use href="#i-plus"/></svg></button></div></div><div class="file-picker"><button type="button" id="choose-files">${text("选择文件")}</button><span id="file-selection"></span><input id="upload-files" type="file" multiple hidden></div><button id="upload-button" class="primary" data-i18n="添加文件">${t("添加文件")}</button></div>
      <p class="field-help">${text("文件将复制到本机 data 文件夹，原文件保持原样。单个文件上限 256 MB；文件夹请先压缩为 ZIP。")}</p><p id="upload-error" class="inline-error" role="alert" hidden></p></section>
      <p class="field-help">${text("最近修改：")}<time id="updated-time" datetime="${escape(record.updated_at)}">${escape(new Date(record.updated_at).toLocaleString(language === "en" ? "en-US" : "zh-CN"))}</time> · ${text("附件校验值用于核对文件内容。")}</p>`;
    $("archive-record").textContent = t(record.archived ? "恢复记录" : "归档记录");
    $("upload-button").addEventListener("click", upload);
    $("choose-files").addEventListener("click", () => $("upload-files").click());
    const acceptDetailFiles = () => !uploading && $("detail").open && detailId === id && !record.archived;
    $("upload-files").addEventListener("change", event => {
      if (acceptDetailFiles() && event.target === $("upload-files")) queueDetailFiles([...(event.target.files || [])]);
      else event.target.value = "";
    });
    $("upload-kind").addEventListener("change", () => { detailUploadKindTouched = true; });
    $("add-upload-kind").addEventListener("click", () => openCatalog("categories", "upload-kind"));
    bindDropZone($("detail-content").querySelector(".upload-box"), queueDetailFiles, acceptDetailFiles);
    renderDetailNotes(record);
    renderCatalogOptions();
    updateFileLabel();
    if (!$("detail").open) showModalDialog($("detail"));
  }

  async function uploadSelectedFiles(record, kind, files, button) {
    const identity = {project_id: record.project_id, sample_id: record.sample_id};
    const endpoint = `api/experiments/${encodeURIComponent(record.id)}/files?`;
    let completed = 0, lastFileId = "";
    const errors = [], failedFiles = [];
    for (const [index, file] of files.entries()) {
      button.textContent = `${index + 1} / ${files.length}…`;
      try {
        const result = await api(endpoint + new URLSearchParams({name: file.name, kind, ...identity}), {
          method: "POST", body: file, headers: {"Content-Type": "application/octet-stream"}
        });
        completed++;
        if (result?.id) lastFileId = result.id;
      } catch (error) {
        failedFiles.push(file);
        errors.push(`${file.name}: ${I18n.translateError(error.message, language)}`);
      }
    }
    return {completed, lastFileId, errors, failedFiles};
  }

  async function upload() {
    const id = detailId, shownRecord = records.find(record => record.id === id);
    if (uploading || !$("detail").open || !shownRecord || shownRecord.archived) return;
    const files = detailPendingFiles();
    if (!files.length) return showError("upload-error", "请先选择数据文件。");
    if (files.some(file => file.size === 0 || file.size > 256 * 1024 * 1024)) return showError("upload-error", "请选择非空文件，且每个文件不超过 256 MB。");
    const kind = $("upload-kind").value;
    uploading = true;
    for (const key of ["upload-button", "upload-files", "upload-kind", "add-upload-kind", "choose-files", "language-switch"]) $(key).disabled = true;
    $("upload-error").hidden = true;
    for (const button of $("detail").querySelectorAll(".detail-actions button")) button.disabled = true;
    let currentQueue = files;
    const current = () => $("detail").open && detailId === id && detailQueuedFiles === currentQueue;
    try {
      const {completed, errors, failedFiles} = await uploadSelectedFiles(shownRecord, kind, files, $("upload-button"));
      if (current()) {
        detailQueuedFiles = currentQueue = failedFiles;
        detailQueueOwner = failedFiles.length ? id : "";
        updateFileLabel();
      }
      await load();
      if (current()) {
        const kindTouched = detailUploadKindTouched;
        openDetail(id);
        if (failedFiles.length) {
          detailQueuedFiles = failedFiles;
          detailQueueOwner = id;
          detailUploadKindTouched = kindTouched;
          if (kinds.includes(kind)) $("upload-kind").value = kind;
          updateFileLabel();
        }
      }
      if (errors.length) {
        const message = t("已保存 {count} 个文件。", {count: completed}) + " " + errors.join("; ");
        if (current()) showError("upload-error", message);
        else toast(message);
      } else toast(t("已保存 {count} 个文件副本。", {count: completed}));
    } catch (error) {
      const message = t("文件处理已结束，但列表刷新失败。") + " " + I18n.translateError(error.message, language);
      if (current()) showError("upload-error", message);
      else toast(message);
    } finally {
      uploading = false;
      for (const key of ["upload-button", "upload-files", "upload-kind", "add-upload-kind", "choose-files", "language-switch"]) $(key).disabled = false;
      $("upload-button").textContent = t("添加文件");
      for (const button of $("detail").querySelectorAll(".detail-actions button")) button.disabled = false;
    }
  }

  async function uploadWorkspace() {
    const targetRecord = currentSingleWorkspaceSample();
    if (uploading || !targetRecord) return;
    if (workspaceQueueOwner && workspaceQueueOwner !== targetRecord.id) clearWorkspaceUploadQueue();
    const files = workspacePendingFiles();
    if (!files.length) return showError("workspace-upload-error", "请先选择数据文件。");
    if (files.some(file => file.size === 0 || file.size > 256 * 1024 * 1024)) return showError("workspace-upload-error", "请选择非空文件，且每个文件不超过 256 MB。");
    const kind = $("workspace-upload-kind").value;
    uploading = true;
    for (const key of ["workspace-upload-button", "workspace-upload-files", "workspace-upload-kind", "add-workspace-upload-kind", "workspace-choose-files", "language-switch"]) $(key).disabled = true;
    $("workspace-upload-error").hidden = true;
    let currentQueue = files;
    try {
      const {completed, lastFileId, errors, failedFiles} = await uploadSelectedFiles(targetRecord, kind, files, $("workspace-upload-button"));
      if (workspaceQueuedFiles === currentQueue) {
        workspaceQueuedFiles = currentQueue = failedFiles;
        workspaceQueueOwner = failedFiles.length ? targetRecord.id : "";
        updateWorkspaceFileLabel();
        if (lastFileId) {
          workspaceFile = lastFileId;
          if (workspaceKind && workspaceKind !== kind) workspaceKind = kind;
        }
      }
      await load();
      if (errors.length) {
        const message = t("已保存 {count} 个文件。", {count: completed}) + " " + errors.join("; ");
        if (workspaceQueuedFiles === currentQueue) showError("workspace-upload-error", message);
        else toast(message);
      } else toast(t("已保存 {count} 个文件副本。", {count: completed}));
    } catch (error) {
      const message = t("文件处理已结束，但列表刷新失败。") + " " + I18n.translateError(error.message, language);
      if (workspaceQueuedFiles === currentQueue) showError("workspace-upload-error", message);
      else toast(message);
    } finally {
      uploading = false;
      for (const key of ["workspace-upload-button", "workspace-upload-files", "workspace-upload-kind", "add-workspace-upload-kind", "workspace-choose-files", "language-switch"]) $(key).disabled = false;
      $("workspace-upload-button").textContent = t("添加文件");
    }
  }
  $("workspace-choose-files").addEventListener("click", () => $("workspace-upload-files").click());
  $("workspace-upload-files").addEventListener("change", event => {
    if (!uploading && currentSingleWorkspaceSample()) queueWorkspaceFiles([...(event.target.files || [])]);
    else event.target.value = "";
  });
  $("workspace-upload-kind").addEventListener("change", () => { workspaceUploadKindTouched = true; });
  $("add-workspace-upload-kind").addEventListener("click", () => openCatalog("categories", "workspace-upload-kind"));
  $("workspace-upload-button").addEventListener("click", uploadWorkspace);
  bindDropZone($("workspace-upload-box"), queueWorkspaceFiles, () => !uploading && Boolean(currentSingleWorkspaceSample()));
  const PASTE_IMAGE_EXT = {"image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/tiff": "tif", "image/bmp": "bmp"};
  const SAFE_PASTE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "tif", "tiff", "bmp"]);
  document.addEventListener("paste", event => {
    if (uploading || !event.clipboardData) return;
    if (event.target?.closest?.("input, textarea, [contenteditable]") && [...(event.clipboardData.types || [])].includes("text/plain")) return;
    let images = [...(event.clipboardData.items || [])].filter(item => item.kind === "file" && /^image\//i.test(item.type)).map(item => item.getAsFile()).filter(Boolean);
    if (!images.length) images = [...(event.clipboardData.files || [])].filter(file => /^image\//i.test(file.type));
    if (!images.length) return;
    const openDialogs = [...document.querySelectorAll("dialog[open]")];
    const detailActive = openDialogs.length === 1 && openDialogs[0].id === "detail";
    const targetRecord = detailActive ? records.find(item => item.id === detailId) : !openDialogs.length && currentSingleWorkspaceSample();
    if (!targetRecord || targetRecord.archived) return;
    const existingPending = detailActive ? detailPendingFiles() : workspacePendingFiles();
    const usedNames = new Set([
      ...existingPending.map(f => String(f.name || "").toLowerCase()),
      ...((targetRecord?.files || []).map(f => String(f.name || "").toLowerCase()))
    ]);
    const uniqueName = (stem, ext) => {
      let candidate = `${stem}.${ext}`;
      let suffix = 2;
      while (usedNames.has(candidate.toLowerCase())) candidate = `${stem}-${suffix++}.${ext}`;
      usedNames.add(candidate.toLowerCase());
      return candidate;
    };
    const now = new Date(), pad = n => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const named = [];
    for (const file of images) {
      const mime = String(file.type || "").toLowerCase().split(";")[0].trim();
      let ext = PASTE_IMAGE_EXT[mime] || "";
      if (!ext && file.name) {
        const match = /\.([a-z0-9]{1,8})$/i.exec(file.name);
        const rawExt = match ? match[1].toLowerCase() : "";
        if (SAFE_PASTE_EXTS.has(rawExt)) ext = rawExt === "jpeg" ? "jpg" : rawExt === "tiff" ? "tif" : rawExt;
      }
      if (!ext) continue;
      let name;
      if (file.name && !/^image(\.[a-z0-9]+)?$/i.test(file.name)) {
        const dot = file.name.lastIndexOf(".");
        const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
        const origExt = dot > 0 ? file.name.slice(dot + 1) : ext;
        name = uniqueName(stem, origExt || ext);
      } else {
        name = uniqueName(`paste-${stamp}`, ext);
      }
      named.push(new File([file], name, {type: file.type || "image/png"}));
    }
    if (!named.length) return;
    event.preventDefault();
    (detailActive ? queueDetailFiles : queueWorkspaceFiles)([...existingPending, ...named]);
    toast(t("已从剪贴板载入 {count} 张图片，确认数据类别后点击“添加文件”。", {count: named.length}));
  });

  const templateTypes = {text: "文本", number: "数值", single: "单选", multi: "多选"};
  function templateFieldRow(field = {}) {
    const row = document.createElement("div");
    row.className = "template-row";
    row.innerHTML = `<div class="form-grid">
      <label>${text("字段名称")}<input data-field="label" maxlength="80" required value="${escape(field.label)}"></label>
      <label>${text("字段用途")}<select data-field="section"><option value="condition" data-i18n="实验条件"></option><option value="result" data-i18n="实验结果"></option></select></label>
      <label>${text("字段类型")}<select data-field="type">${Object.entries(templateTypes).map(([type, label]) => `<option value="${type}" data-i18n="${label}"></option>`).join("")}</select></label>
      <label data-field-toggle="unit">${text("单位")}<input data-field="unit" maxlength="32" value="${escape(field.unit)}"></label>
      <label class="span-two" data-field-toggle="options">${text("选项（每行一个）")}<textarea data-field="options" rows="3" maxlength="2450">${escape(field.options?.join("\n"))}</textarea></label>
      </div><div class="lab-actions template-row-footer"><label class="lab-check"><input data-field="required" type="checkbox" ${field.required ? "checked" : ""}>${text("必填")}</label>
      <button type="button" class="quiet" data-template-remove data-i18n="移除字段"></button></div>`;
    row.querySelector('[data-field="type"]').value = field.type || "text";
    row.querySelector('[data-field="section"]').value = field.section || "condition";
    I18n.apply(row, language);
    $("template-fields").append(row);
    toggleTemplateInputs(row);
    return row;
  }

  function toggleTemplateInputs(row) {
    const kind = row.querySelector('[data-field="type"]').value;
    row.querySelector('[data-field-toggle="unit"]').hidden = kind !== "number";
    row.querySelector('[data-field-toggle="options"]').hidden = !["single", "multi"].includes(kind);
  }

  function editTemplateDraft(template) {
    $("template-name").value = template?.name || "";
    $("template-fields").replaceChildren();
    for (const field of template?.fields || []) templateFieldRow(field);
  }

  function readTemplateDraft() {
    const fields = [...$("template-fields").children].map(row => {
      const get = key => row.querySelector(`[data-field="${key}"]`);
      return {label: get("label").value, section: get("section").value, type: get("type").value,
        unit: get("unit").value, options: get("options").value.split("\n").map(value => value.trim()).filter(Boolean),
        required: get("required").checked};
    });
    return {name: $("template-name").value, fields};
  }

  function exampleTemplate(kind) {
    const field = (label, type, section = "condition", unit = "", options = [], required = true) =>
      ({label: t(label), type, section, unit, options: options.map(option => t(option)), required});
    return kind === "powder" ? {
      name: t("粉体合成"),
      fields: [field("前驱体名称", "text"), field("合成气氛", "single", "condition", "", ["空气", "氮气", "氩气"]),
        field("退火温度", "number", "condition", "°C"), field("粒径", "number", "result", "nm", [], false)],
    } : {
      name: t("薄膜沉积"),
      fields: [field("基底", "single", "condition", "", ["玻璃", "硅片", "金属箔"]), field("沉积功率", "number", "condition", "W"),
        field("沉积时间", "number", "condition", "min"), field("膜厚", "number", "result", "nm")],
    };
  }

  $("manage-template").addEventListener("click", () => {
    if (!projectId || !loaded) return toast(t("请先选择一个具体项目。"));
    templateProject = projectId; templateRevision = templates[projectId]?.revision || 0;
    $("template-error").hidden = true;
    $("template-project").textContent = projectLabel(projectId);
    $("template-file").value = "";
    $("export-template").disabled = !templateRevision;
    editTemplateDraft(templates[projectId]);
    templateDirty = false;
    showModalDialog($("template-dialog"));
  });
  $("template-form").addEventListener("input", event => {
    if (event.target.id !== "template-file") templateDirty = true;
  });
  $("template-form").addEventListener("change", event => {
    if (event.target.dataset.field === "type") toggleTemplateInputs(event.target.closest(".template-row"));
  });
  $("template-form").addEventListener("click", event => {
    const remove = event.target.closest("[data-template-remove]");
    const example = event.target.closest("[data-template-example]");
    if (remove) { remove.closest(".template-row").remove(); templateDirty = true; }
    if (example && (!templateDirty || confirm(t("替换当前模板草稿吗？")))) {
      editTemplateDraft(exampleTemplate(example.dataset.templateExample)); templateDirty = true;
    }
  });
  $("add-template-field").addEventListener("click", () => {
    if ($("template-fields").children.length >= 30) return showError("template-error", "模板最多支持 30 个字段。");
    templateFieldRow().querySelector("input").focus();
    templateDirty = true;
  });
  $("read-template").addEventListener("click", () => $("template-file").click());
  $("template-file").addEventListener("change", async () => {
    const file = $("template-file").files[0];
    $("template-file").value = "";
    if (!file || (templateDirty && !confirm(t("替换当前模板草稿吗？")))) return;
    try {
      if (file.size > 512 * 1024) throw new Error();
      const data = JSON.parse(await file.text());
      if (data.schema !== "experiment-data-catalog/template-v1" || typeof data.name !== "string" ||
          !Array.isArray(data.fields) || data.fields.length > 30 || data.fields.some(field => !field ||
          typeof field.label !== "string" || !["condition", "result"].includes(field.section) ||
          !Object.hasOwn(templateTypes, field.type) || typeof field.required !== "boolean" ||
          typeof field.unit !== "string" || !Array.isArray(field.options) || field.options.some(option => typeof option !== "string"))) throw new Error();
      editTemplateDraft(data); templateDirty = true;
      $("template-error").hidden = true;
    } catch { showError("template-error", "无法读取模板文件，请选择本工具导出的 JSON 模板。"); }
  });
  $("export-template").addEventListener("click", () => {
    const {name, fields} = templates[templateProject];
    const url = URL.createObjectURL(new Blob([JSON.stringify({schema: "experiment-data-catalog/template-v1", name, fields}, null, 2)], {type: "application/json"}));
    const link = document.createElement("a");
    link.href = url; link.download = "experiment-template.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  function closeTemplate() {
    if (!templateSaving && (!templateDirty || confirm(t("放弃未保存的模板修改吗？")))) {
      templateDirty = false; $("template-dialog").close();
    }
  }
  $("close-template").addEventListener("click", closeTemplate);
  $("template-dialog").addEventListener("cancel", event => { event.preventDefault(); closeTemplate(); });
  $("template-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (templateSaving) return;
    const payload = {...readTemplateDraft(), project_id: templateProject, revision: templateRevision};
    const controls = [...$("template-form").elements].filter(control => !control.disabled);
    templateSaving = true;
    controls.forEach(control => { control.disabled = true; });
    $("template-error").hidden = true;
    try {
      templates[templateProject] = await api("api/templates", {method: "PUT", body: JSON.stringify(payload)});
      templateDirty = false;
      $("template-dialog").close();
      toast(t("实验模板已保存。"));
      await load().catch(() => {});
    } catch (error) { showError("template-error", error.message); }
    finally { templateSaving = false; controls.forEach(control => { control.disabled = false; }); }
  });

  const folderReasons = {sample: "缺少可匹配的样品编号", category: "数据类别待确认", duplicate: "同一样品下已有同名同类附件",
    size: "空文件或超过单文件大小限制", archived: "目标样品已归档或属于资料集", failed: "文件保存结果待核对"};
  function importControls() {
    const picked = (folderPlan?.rows || []).filter(row => !folderSkipped.has(row.path));
    const review = picked.filter(row => row.action === "review").length;
    if ($("import-plan-count")) $("import-plan-count").textContent = t("{ready} 个可导入 · {review} 个待核对", {ready: picked.length - review, review});
    for (const control of $("import-options").querySelectorAll("input,select")) control.disabled = importing;
    for (const control of $("import-rows").querySelectorAll("input,select")) control.disabled = importing;
    for (const id of ["choose-folder", "choose-import-files", "folder-files", "individual-files", "close-import", "preview-import", "confirm-import"]) $(id).disabled = importing ||
      (id === "preview-import" && !folderFiles.size) || (id === "confirm-import" && (!picked.length || folderPlan.stale));
  }
  function renderImportRows() {
    $("import-project").textContent = projectLabel(importProject);
    $("import-file-count").textContent = folderFiles.size ? t("已选择 {count} 个文件", {count: folderFiles.size}) : t("未选择文件");
    $("import-separator-label").hidden = $("import-rule").value !== "name";
    if (!folderPlan) $("import-rows").replaceChildren();
    else {
      $("import-rows").innerHTML = `<p id="import-plan-count" class="form-hint" role="status"></p>
        <table class="workflow-table import-table"><thead><tr><th>${t("相对路径")}</th><th>${t("样品编号")}</th><th>${t("数据类别")}</th><th>${t("预览结果")}</th></tr></thead><tbody>${folderPlan.rows.map((row, index) => {
          const draft = folderOverrides.get(row.path) || row;
          const label = field => escape(t(field) + " · " + row.path);
          const category = `<select aria-label="${label("数据类别")}" data-import-edit="kind"><option value="">—</option>${kinds.map(kind => `<option value="${escape(kind)}" ${kind === draft.kind ? "selected" : ""}>${escape(I18n.dataKind(kind, language))}</option>`).join("")}</select>`;
          return `<tr data-import-index="${index}"><td><label class="lab-check"><input type="checkbox" data-import-pick aria-label="${label("导入此文件")}" ${folderSkipped.has(row.path) ? "" : "checked"}><span>${escape(row.path)}</span></label></td><td><input aria-label="${label("样品编号")}" maxlength="120" data-import-edit="sample_id" value="${escape(draft.sample_id)}"></td><td>${category}</td>
          <td>${t(folderPlan.stale ? "请重新预览" : row.action === "review" ? folderReasons[row.reason] : row.action === "attach" ? "关联已有样品" : "新建样品并关联")}${row.action === "new" && !folderPlan.stale ? `<small class="field-help">${escape(row.experiment_no)}</small>` : ""}</td></tr>`;
        }).join("")}</tbody></table>`;
    }
    importControls();
  }
  $("folder-import").addEventListener("click", () => {
    if (!projectId || !loaded) return toast(t("请先选择一个具体项目。"));
    importProject = projectId; folderFiles = new Map(); folderPlan = null;
    folderOverrides.clear(); folderSkipped.clear();
    $("import-rule").value = "name";
    $("import-create").checked = false; $("import-experiment").value = "";
    $("import-error").hidden = true; $("import-progress").textContent = "";
    $("import-kind").innerHTML = `<option value="" data-i18n="按文件名识别类别">${t("按文件名识别类别")}</option>` +
      kinds.map(kind => `<option data-kind-label="${escape(kind)}" value="${escape(kind)}">${escape(I18n.dataKind(kind, language))}</option>`).join("");
    renderImportRows();
    showModalDialog($("import-dialog"));
  });
  function stageFolderImportFiles(files, forceNameRule = false) {
    if (importing || !files.length) return;
    folderPlan = null; folderFiles = new Map(); $("import-progress").textContent = "";
    folderOverrides.clear(); folderSkipped.clear();
    if (files.length > 300) showError("import-error", "每次请选择 1–300 个文件。");
    else {
      const byPath = new Map(files.map(file => [file.webkitRelativePath || file.name, file]));
      if (byPath.size !== files.length) showError("import-error", "所选文件的相对路径不能重复。");
      else {
        folderFiles = byPath;
        importBatch = crypto.randomUUID().replaceAll("-", "");
        $("import-error").hidden = true;
      }
    }
    if (forceNameRule) $("import-rule").value = "name";
    renderImportRows();
  }
  $("choose-folder").addEventListener("click", () => $("folder-files").click());
  $("choose-import-files").addEventListener("click", () => $("individual-files").click());
  for (const id of ["folder-files", "individual-files"]) $(id).addEventListener("change", event => {
    if (importing || !event.target.files.length) return;
    stageFolderImportFiles([...event.target.files], id === "individual-files");
    event.target.value = "";
  });
  bindDropZone($("import-dialog").querySelector(".dialog-body"), files => stageFolderImportFiles(files, true), () => !importing && $("import-dialog").open);
  $("import-options").addEventListener("input", () => {
    folderOverrides.clear();
    folderPlan = null; $("import-error").hidden = true; $("import-progress").textContent = ""; renderImportRows();
  });
  $("import-rows").addEventListener("input", event => {
    const {importEdit} = event.target.dataset;
    if (importing || !folderPlan || (!importEdit && !event.target.hasAttribute("data-import-pick"))) return;
    const row = folderPlan.rows[Number(event.target.closest("tr").dataset.importIndex)];
    if (!importEdit) {
      if (event.target.checked) folderSkipped.delete(row.path); else folderSkipped.add(row.path);
    } else {
      folderOverrides.set(row.path, {...(folderOverrides.get(row.path) || {sample_id: row.sample_id, kind: row.kind}),
        [importEdit]: event.target.value});
    }
    folderPlan.stale = true;
    $("import-progress").textContent = t("归属已修改，请重新预览。");
    importControls();
  });
  function closeImport() {
    if (importing) return;
    folderPlan = null; folderFiles.clear(); $("import-dialog").close();
  }
  $("close-import").addEventListener("click", closeImport);
  $("import-dialog").addEventListener("cancel", event => { event.preventDefault(); closeImport(); });
  $("preview-import").addEventListener("click", async () => {
    if (importing || !folderFiles.size) return;
    const mode = $("import-rule").value, delimiter = $("import-separator").value;
    const fallbackKind = $("import-kind").value;
    const files = [...folderFiles].map(([path, file]) => {
      const parts = path.split("/");
      const stem = file.name.replace(/\.[^.]+$/, "");
      const sample = mode === "directory" ? (parts.length > 2 ? parts[1] : "") : (delimiter ? stem.split(delimiter, 1)[0] : stem);
      return {path, size: file.size, sample_id: sample.trim(), kind: fallbackKind || inferCategoryFromFilename(path, kinds),
        ...folderOverrides.get(path)};
    });
    const payload = {project_id: importProject, create: $("import-create").checked,
      experiment_no: $("import-experiment").value, excluded: [...folderSkipped], files};
    importing = true; folderPlan = null; $("import-error").hidden = true; importControls();
    try {
      folderPlan = await api("api/folder-import/preview", {method: "POST", body: JSON.stringify(payload)});
    } catch (error) { showError("import-error", error.message); }
    finally { importing = false; renderImportRows(); }
  });
  $("confirm-import").addEventListener("click", async () => {
    if (importing || !folderPlan || folderPlan.stale) return;
    const rows = folderPlan.rows.filter(row => !folderSkipped.has(row.path)), issues = rows.filter(row => row.action === "review");
    const pending = rows.filter(row => row.action !== "review");
    const created = new Map(), uncertain = new Set();
    let saved = 0, queued = 0;
    importing = true; $("import-error").hidden = true; importControls();
    try {
      for (const row of pending) {
        const key = asciiFold(row.sample_id);
        if (uncertain.has(key)) { issues.push({...row, reason: "failed"}); continue; }
        const receipt = crypto.randomUUID().replaceAll("-", "");
        const query = new URLSearchParams({project_id: importProject, sample_id: row.sample_id, receipt,
          record_id: row.record_id || created.get(key) || "", experiment_no: row.experiment_no, path: row.path, kind: row.kind});
        $("import-progress").textContent = t("正在复制 {file}", {file: row.path});
        let result;
        try {
          result = await api("api/folder-import/file?" + query, {method: "POST", body: folderFiles.get(row.path), headers: {"Content-Type": "application/octet-stream"}});
        } catch (error) {
          if (!error.status) result = await api("api/folder-import/receipts/" + receipt).catch(() => null);
          if (!result) {
            issues.push({...row, reason: "failed"});
            if (!error.status) uncertain.add(key);
            continue;
          }
        }
        if (result.record_id) {
          created.set(key, result.record_id);
          folderFiles.delete(row.path);
          folderOverrides.delete(row.path);
          saved++;
        } else {
          issues.push({...row, reason: "failed"});
          uncertain.add(key);
        }
      }
      folderPlan = null;
      if (issues.length) {
        const result = await api("api/folder-import/issues", {method: "POST", body: JSON.stringify({project_id: importProject, batch_id: importBatch, issues})});
        queued = result.pending;
      }
    } catch (error) { showError("import-error", t("待核对条目写入未确认。请重新预览。") + " " + error.message); }
    finally {
      await load().catch(() => {});
      $("import-progress").textContent = t("已导入 {saved} 个文件 · {queued} 个条目在待核对清单", {saved, queued});
      importing = false; renderImportRows();
    }
  });

  function renderComparison() {
    const chosen = comparisonRecords;
    $("comparison-table").innerHTML = `<thead><tr><th>${t("实验条件")}</th>${chosen.map(record => `<th>${escape(recordLabel(record, "sample_id"))}</th>`).join("")}</tr></thead><tbody>${comparisonRows(chosen, language).map(row => `<tr class="${row.different ? "different" : ""}"><td>${escape(row.label)}</td>${row.values.map(value => `<td>${display(value)}</td>`).join("")}</tr>`).join("")}</tbody>`;
    const axisOptions = (section, id, core = []) => {
      const select = $(id), selected = select.value;
      const options = new Map(core);
      for (const record of chosen) for (const field of storedFields(record, section)) {
        if (field.type === "number" && Number.isFinite(field.value)) options.set(fieldIdentity(record, field), comparisonCaption(record, field, language));
      }
      select.innerHTML = [...options].map(([value, label]) => `<option value="${escape(value)}">${escape(label)}</option>`).join("");
      if (options.has(selected)) select.value = selected;
    };
    axisOptions("condition", "comparison-x", [["temperature", t("温度 / °C")], ["duration", t("反应 / 取样时间 · min")]]);
    axisOptions("result", "comparison-y");
    $("numeric-comparison").hidden = !$("comparison-y").options.length;
    renderComparisonScatter();
    const previous = new Map([...$("comparison-xrd-files").querySelectorAll("select")].map(select => [select.dataset.sample, select.value]));
    const xrd = chosen.map(record => ({record, files: record.files.filter(file => file.kind === "XRD" && TEXT_SPECTRUM_RE.test(file.name))}))
      .filter(entry => entry.files.length);
    $("xrd-comparison").hidden = xrd.length < 2;
    $("comparison-xrd-files").innerHTML = xrd.map(({record, files}) => `<label><span>${escape(record.sample_id)}</span><select data-sample="${escape(record.id)}">
      <option value="">${t("不加入叠图")}</option>${files.map(file => `<option value="${escape(file.id)}">${escape(file.name)}</option>`).join("")}</select></label>`).join("");
    for (const select of $("comparison-xrd-files").querySelectorAll("select")) {
      const value = previous.get(select.dataset.sample);
      select.value = value !== undefined && [...select.options].some(option => option.value === value) ? value : select.options[1].value;
    }
  }
  function renderComparisonScatter() {
    const version = ++comparisonScatterVersion, area = $("comparison-scatter");
    if ($("numeric-comparison").hidden) { area.replaceChildren(); return; }
    const x = $("comparison-x"), y = $("comparison-y");
    const get = (record, section, id) => ["temperature", "duration"].includes(id) ? record[id] :
      storedFields(record, section).find(field => fieldIdentity(record, field) === id)?.value;
    const series = comparisonRecords.filter(record => !["not_measured", "measurement_failed"].includes(record.lab_data?.outcome))
      .map(record => ({label: record.sample_id, points: [[get(record, "condition", x.value), get(record, "result", y.value)]]}))
      .filter(item => item.points[0].every(Number.isFinite));
    if (series.length < 2) {
      area.textContent = t("至少需要两个样品同时记录所选条件与结果。");
      return;
    }
    requestAnimationFrame(() => {
      if (version !== comparisonScatterVersion || !$("comparison").open) return;
      const xLabel = x.selectedOptions[0].textContent, yLabel = y.selectedOptions[0].textContent;
      const plot = plotSvg(series, {scatter: true, container: area, xLabel, yLabel});
      area.innerHTML = plot.html + `<table class="workflow-table"><thead><tr><th>${t("样品编号")}</th><th>${escape(xLabel)}</th><th>${escape(yLabel)}</th></tr></thead>
        <tbody>${series.map(item => `<tr><td>${escape(item.label)}</td><td>${item.points[0][0]}</td><td>${item.points[0][1]}</td></tr>`).join("")}</tbody></table>`;
    });
  }
  for (const id of ["comparison-x", "comparison-y"]) $(id).addEventListener("change", renderComparisonScatter);
  function clearComparisonXrd() {
    comparisonPlotVersion++;
    $("comparison-xrd-plot").replaceChildren();
    $("draw-comparison-xrd").disabled = false;
  }
  for (const id of ["comparison-xrd-files", "comparison-xrd-normalize"]) $(id).addEventListener("change", clearComparisonXrd);
  $("draw-comparison-xrd").addEventListener("click", async () => {
    const version = ++comparisonPlotVersion, area = $("comparison-xrd-plot");
    const inputs = [...$("comparison-xrd-files").querySelectorAll("select")].filter(select => select.value);
    if (inputs.length < 2) { area.textContent = t("请选择来自不同样品的至少两份 XRD CSV。"); return; }
    const normalize = $("comparison-xrd-normalize").checked;
    area.textContent = t("正在读取…"); $("draw-comparison-xrd").disabled = true;
    try {
      const results = await Promise.allSettled(inputs.map(async (input, slot) => {
        const data = await previewData(input.value);
        const [angle = "", intensity = ""] = (data.labels || []).map(label => label.replaceAll("_", " "));
        if (!data.points || data.points.length < 2 || /\b(rad(?:ian)?s?|d[ _-]*spacing|angstroms?|nm|q|intensity|yobs|counts?|time)\b|[ÅÅ]/i.test(angle) ||
            /\b((?:y ?)?(?:cal(?:c)?|bkg|background)|calculated|fitted|residual|diff(?:erence)?|(?:two|2) ?theta|angle|voltage)\b|2\s*θ/i.test(intensity) ||
            data.points.some(([x]) => x < 0 || x > 180)) throw new Error("请检查 CSV 前两列是否为角度 (°) 和实测强度。");
        return {slot, label: comparisonRecords.find(record => record.id === input.dataset.sample)?.sample_id || "",
          file: input.selectedOptions[0]?.textContent, points: processSeries(data.points, {normalize})};
      }));
      if (version !== comparisonPlotVersion) return;
      const failures = results.map((result, index) => result.status === "rejected" ?
        `<li>${escape(inputs[index].selectedOptions[0]?.textContent)} · ${escape(t(result.reason.message))}</li>` : "").join("");
      const errors = failures ? `<ul class="field-help">${failures}</ul>` : "";
      const series = results.filter(result => result.status === "fulfilled").map(result => result.value);
      if (series.length < 2) {
        area.innerHTML = `<p>${t("可绘制的 XRD CSV 少于两份。请检查前两列。")}</p>` + errors;
        return;
      }
      const plot = plotSvg(series, {container: area, normalize, xLabel: "2θ (°)", yLabel: t("强度 (a.u.)")});
      area.innerHTML = plot.html + `<ul class="comparison-plot-legend">${series.map(item => `<li><i class="series-swatch series-bg-${item.slot}"></i>${escape(item.label)} · ${escape(item.file)}</li>`).join("")}</ul>` + errors;
    } finally {
      if (version === comparisonPlotVersion) $("draw-comparison-xrd").disabled = false;
    }
  });

  function renderDetailNotes(record) {
    const translated = recordLabel(record, "notes");
    $("detail-notes").textContent = translated || t("尚未填写备注。");
    $("detail-notes-original").hidden = translated === record.notes;
  }

  function applyTheme() {
    const dark = theme === "dark";
    document.documentElement.classList.toggle("dark", dark);
    $("theme-label").textContent = t(dark ? "浅色" : "深色");
    $("theme-icon").setAttribute("href", dark ? "#i-sun" : "#i-moon");
    const label = t(dark ? "切换到浅色主题" : "切换到深色主题");
    $("theme-switch").setAttribute("aria-label", label);
    $("theme-switch").title = label;
    document.querySelector('meta[name="theme-color"]').content = dark ? "#1c1e22" : "#ffffff";
  }

  function applyLanguage() {
    document.documentElement.lang = language === "en" ? "en" : "zh-CN";
    I18n.apply(document, language);
    renderCatalogOptions();
    renderConditionOptions();
    for (const element of document.querySelectorAll("[data-kind-label]")) element.textContent = I18n.dataKind(element.dataset.kindLabel, language);
    $("language-label").textContent = language === "en" ? "中文" : "English";
    $("language-switch").setAttribute("aria-label", t(language === "en" ? "切换到中文" : "切换到英文"));
    applyTheme();
    syncExperimentList();
    $("editor-title").textContent = t(editorTitle);
    renderSharedDraft();
    syncEditorNotes(true);
    for (const error of document.querySelectorAll("[data-error]")) error.textContent = I18n.translateError(error.dataset.error, language);
    render();
    if ($("detail").open) {
      const record = records.find(item => item.id === detailId);
      if (record) {
        $("detail-title").textContent = recordLabel(record, "sample_id");
        $("detail-series").textContent = recordLabel(record, "series") || t("未分类");
        $("detail-project").textContent = projectLabel(record.project_id);
        $("detail-result-content").innerHTML = resultHtml(record);
        renderDetailNotes(record);
        $("archive-record").textContent = t(record.archived ? "恢复记录" : "归档记录");
        $("updated-time").textContent = new Date(record.updated_at).toLocaleString(language === "en" ? "en-US" : "zh-CN");
        updateFileLabel();
      }
    }
    if ($("comparison").open) { renderComparison(); clearComparisonXrd(); }
    if ($("template-dialog").open) $("template-project").textContent = projectLabel(templateProject);
    if ($("import-dialog").open) renderImportRows();
    if ($("history-dialog").open) renderHistory();
    if ($("review-dialog").open) renderReviews();
    renderBackupBadge();
    if ($("backup-dialog").open) renderBackup();
    if ($("trash-dialog").open) renderTrash();
    if ($("project-settings-dialog").open) syncProjectSettingsControls();
    renderTrashCount();
    if ($("bulk-editor").open) {
      for (const {field, label, caption} of bulkActive) $(`bulk-${field}-mode`).setAttribute("aria-label", t("{field} 操作", {field: caption || t(label)}));
      renderBulkReview();
    }
    for (const link of document.querySelectorAll(".nav-item")) {
      const label = link.querySelector("span").textContent;
      link.title = label;
      link.setAttribute("aria-label", label);
    }
    updateWorkspaceFileLabel();
    if (desktopInfo?.data_dir) $("switch-data-dir").title = t("当前数据目录：{path}", {path: desktopInfo.data_dir});
  }

  $("language-switch").addEventListener("click", () => {
    if (saving || uploading || catalogSaving) return;
    language = language === "en" ? "zh" : "en";
    try { localStorage.setItem("catalog-language", language); } catch {}
    $("toast").hidden = true;
    applyLanguage();
  });
  $("theme-switch").addEventListener("click", () => {
    theme = theme === "dark" ? "light" : "dark";
    try { localStorage.setItem("catalog-theme", theme); } catch {}
    applyTheme();
  });
  function syncSidebar() {
    const collapsed = document.body.classList.contains("sidebar-collapsed");
    $("toggle-sidebar").setAttribute("aria-expanded", String(!collapsed));
    const backdrop = $("sidebar-backdrop");
    if (backdrop) backdrop.classList.toggle("is-open", !collapsed && mobileNavQuery.matches);
  }
  const mobileNavQuery = matchMedia("(max-width: 720px)");
  if (mobileNavQuery.matches) document.body.classList.add("sidebar-collapsed");
  mobileNavQuery.addEventListener?.("change", event => {
    if (event.matches) document.body.classList.add("sidebar-collapsed");
    syncSidebar();
  });
  syncSidebar();
  $("toggle-sidebar").addEventListener("click", () => {
    document.body.classList.toggle("sidebar-collapsed");
    syncSidebar();
  });
  $("sidebar-backdrop")?.addEventListener("click", () => {
    document.body.classList.add("sidebar-collapsed");
    syncSidebar();
  });
  $("sidebar")?.addEventListener("click", event => {
    const btn = event.target.closest?.(".nav-item[aria-haspopup='dialog']");
    if (btn && mobileNavQuery.matches) {
      document.body.classList.add("sidebar-collapsed");
      syncSidebar();
    }
  });
  $("sidebar-config-group")?.querySelector("summary")?.addEventListener("click", event => {
    if (document.body.classList.contains("sidebar-collapsed") && !mobileNavQuery.matches) {
      event.preventDefault();
      document.body.classList.remove("sidebar-collapsed");
      $("sidebar-config-group").open = true;
      syncSidebar();
    }
  });
  function applyWorkspaceConditionsCollapsed(collapsed) {
    const card = $("workspace-conditions-card"), btn = $("toggle-workspace-conditions"), label = $("workspace-cond-toggle-label");
    if (!card || !btn) return;
    card.classList.toggle("conditions-collapsed", collapsed);
    btn.setAttribute("aria-expanded", String(!collapsed));
    const key = collapsed ? "展开条件" : "收起条件";
    if (label) { label.dataset.i18n = key; label.textContent = t(key); }
  }
  try { applyWorkspaceConditionsCollapsed(localStorage.getItem("catalog-workspace-cond-collapsed") === "1"); } catch {}
  $("toggle-workspace-conditions")?.addEventListener("click", () => {
    const next = !$("workspace-conditions-card")?.classList.contains("conditions-collapsed");
    applyWorkspaceConditionsCollapsed(next);
    try { localStorage.setItem("catalog-workspace-cond-collapsed", next ? "1" : "0"); } catch {}
  });
  $("shortcuts-button")?.addEventListener("click", () => showModalDialog($("shortcuts-dialog")));
  $("close-shortcuts")?.addEventListener("click", () => $("shortcuts-dialog")?.close());
  $("shortcuts-done")?.addEventListener("click", () => $("shortcuts-dialog")?.close());
  // URL hash keeps the current view so refresh, back/forward and bookmarks work: #/records, #/kind/XRD, #/workspace/default/XY-II-268?sample=<id>
  function currentRoute() {
    if (workspaceView) {
      const group = currentWorkspaceGroup();
      if (!group) return "#/workspace";
      return `#/workspace/${encodeURIComponent(group.projectId)}/${encodeURIComponent(group.number)}` + (workspaceSample ? `?sample=${encodeURIComponent(workspaceSample)}` : "");
    }
    if (archived) return "#/archived";
    const kind = $("filter-kind").value;
    if (kind && kind !== "none" && !chartCondition) return `#/kind/${encodeURIComponent(kind)}`;
    return dashboardTab === "records" ? "#/records" : "#/";
  }

  function syncRoute() {
    if (!routeApplied) return;
    const next = currentRoute(), now = location.hash || "#/";
    const replace = routeReplace || now.split("?")[0] === next.split("?")[0];
    routeReplace = false;
    if (now === next) return;
    try { history[replace ? "replaceState" : "pushState"](null, "", next); } catch {}
  }

  function applyRoute() {
    const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
    const parts = path.split("/").filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } });
    workspaceView = false; archived = false; chartCondition = null; dashboardTab = "overview";
    $("filter-kind").value = "";
    if (parts[0] === "workspace") {
      workspaceView = true;
      $("experiment-search").value = ""; $("workspace-status-filter").value = "";
      if (parts[1] && parts[2]) {
        if (projectId && projectId !== parts[1] && projects.some(project => project.id === parts[1])) {
          projectId = parts[1];
          $("project-select").value = projectId;
          renderConditionOptions();
        }
        const key = `experiment:${parts[1]}:${canonicalExperimentNo(parts[2], parts[1]).toLowerCase()}`;
        if (key !== workspaceKey) { workspaceKey = key; workspaceKind = ""; workspaceFile = ""; }
      }
      workspaceSample = new URLSearchParams(query).get("sample") || "";
    } else if (parts[0] === "archived") { archived = true; dashboardTab = "records"; }
    else if (parts[0] === "records") dashboardTab = "records";
    else if (parts[0] === "kind" && parts[1] && kinds.includes(parts[1])) { $("filter-kind").value = parts[1]; dashboardTab = "records"; }
    selected.clear();
  }

  window.addEventListener("popstate", () => {
    if (!loaded) return;
    previewVersion++;
    applyRoute();
    render();
  });

  function changeView(isArchived, kind = "", condition = null, {openPatterns = false} = {}) {
    workspaceView = false;
    previewVersion++;
    archived = isArchived;
    chartCondition = condition;
    dashboardTab = isArchived || kind || condition ? "records" : "overview";
    $("filter-kind").value = kind;
    selected.clear();
    recordsPatternBatch = 0;
    recordsPatternGridPage = 0;
    recordsPatternZoomRange = null;
    if (isArchived) recordsPatternsOpen = false;
    else if (openPatterns) { recordsPatternsOpen = true; recordsPatternScope = "filtered"; }
    render();
    if (matchMedia("(max-width: 720px)").matches) {
      document.body.classList.add("sidebar-collapsed");
      syncSidebar();
    }
    window.scrollTo(0, 0);
  }

  $("experiment-view").addEventListener("click", () => {
    workspaceView = true;
    render({tabOnly: true});
    if (matchMedia("(max-width: 720px)").matches) { document.body.classList.add("sidebar-collapsed"); syncSidebar(); }
  });
  $("experiment-search").addEventListener("input", () => render({tabOnly: true}));
  $("workspace-status-filter").addEventListener("change", () => render({tabOnly: true}));
  $("experiment-order").addEventListener("change", () => {
    try { localStorage.setItem("catalog-experiment-order", $("experiment-order").value); } catch {}
    render({tabOnly: true});
  });
  $("dashboard-overview-tab").addEventListener("click", () => {
    if (!workspaceView && !archived && !$("filter-kind").value && !chartCondition) {
      dashboardTab = "overview";
      render({tabOnly: true});
    } else {
      changeView(false);
    }
  });
  $("dashboard-records-tab").addEventListener("click", () => { dashboardTab = "records"; render({tabOnly: true}); });
  $("dashboard-condition-field").addEventListener("change", () => { dashboardDomDirty = true; render({tabOnly: true}); });
  $("dashboard-condition-table").addEventListener("click", event => {
    const experiment = event.target.closest("[data-condition-experiment]");
    if (experiment) return openWorkspace(experiment.dataset.conditionExperiment);
    const patternBtn = event.target.closest("[data-condition-patterns]");
    if (patternBtn) {
      clearRecordFilters();
      changeView(false, "", {field: $("dashboard-condition-field").value, value: patternBtn.dataset.conditionPatterns}, {openPatterns: true});
      $("records-pattern-panel")?.scrollIntoView({behavior: "smooth", block: "nearest"});
      return;
    }
    const button = event.target.closest("[data-condition-value]");
    if (button) { clearRecordFilters(); changeView(false, "", {field: $("dashboard-condition-field").value, value: button.dataset.conditionValue}); }
  });
  $("clear-chart-filter").addEventListener("click", () => { chartCondition = null; render(); });
  $("dashboard-recent").addEventListener("click", event => {
    const button = event.target.closest("[data-dashboard-open]");
    if (button) openDetail(button.dataset.dashboardOpen);
  });
  $("dashboard-show-pending").addEventListener("click", () => { clearRecordFilters(); changeView(false, "", {field: "missing", value: ""}); });
  function openWorkspace(key) {
    workspaceKey = key;
    workspaceSample = ""; workspaceFile = ""; workspaceKind = "";
    $("experiment-search").value = ""; $("workspace-status-filter").value = "";
    $("experiment-view").click();
    $("workspace-experiment-title").focus();
    $("workspace-experiment-title").scrollIntoView({block: "start"});
  }
  document.querySelector(".stats").addEventListener("click", event => {
    const action = event.target.closest("[data-stat-action]")?.dataset.statAction;
    if (action === "workspace") $("experiment-view").click();
    else if (action === "records") { dashboardTab = "records"; render({tabOnly: true}); }
    else if (action === "missing") { clearRecordFilters(); changeView(false, "", {field: "missing", value: ""}); }
  });

  // Global jump box (Ctrl+K or /): matches experiment numbers, sample names and precursors in the current project.
  let globalMatches = [], globalIndex = 0;
  function renderGlobalResults() {
    const query = $("global-search").value.trim().toLocaleLowerCase();
    const scoped = records.filter(record => !record.archived && (!projectId || (record.project_id || "default") === projectId));
    const precursors = record => builtinEnabled(record.project_id, "precursor") ? conditionMembers(record, "precursor") : [];
    globalMatches = query ? groupRecords(scoped).filter(group => !group.dataset && [group.number, ...group.records.flatMap(record => [record.sample_id, ...precursors(record)])]
      .some(value => String(value || "").toLocaleLowerCase().includes(query))).slice(0, 8) : [];
    globalIndex = Math.min(globalIndex, Math.max(0, globalMatches.length - 1));
    const list = $("global-results");
    list.hidden = !query;
    $("global-search").setAttribute("aria-expanded", String(!list.hidden));
    list.innerHTML = globalMatches.map((group, index) => {
      const precursor = [...new Set(group.records.flatMap(precursors).filter(Boolean))].join(" / ") || t("尚未记录");
      return `<button type="button" role="option" id="global-option-${index}" class="global-option ${index === globalIndex ? "active" : ""}" aria-selected="${index === globalIndex}" data-global-key="${escape(group.key)}"><strong>${escape(group.number)}</strong><small>${escape(t("{count} 条样品 · {precursor}", {count: group.records.length, precursor}))}${!projectId ? " · " + escape(projectLabel(group.projectId)) : ""}</small></button>`;
    }).join("") || `<p class="global-empty">${t("没有匹配的实验")}</p>`;
    if (globalMatches.length) $("global-search").setAttribute("aria-activedescendant", `global-option-${globalIndex}`); else $("global-search").removeAttribute("aria-activedescendant");
  }
  function closeGlobal() {
    $("global-results").hidden = true;
    $("global-search").setAttribute("aria-expanded", "false");
    $("global-search").removeAttribute("aria-activedescendant");
    globalIndex = 0;
  }
  function chooseGlobal(key) {
    if (!key) return;
    $("global-search").value = ""; closeGlobal();
    openWorkspace(key);
  }
  $("global-search").addEventListener("input", () => { globalIndex = 0; renderGlobalResults(); });
  $("global-search").addEventListener("focus", () => { if ($("global-search").value) renderGlobalResults(); });
  $("global-search").addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if ($("global-results").hidden) {
        if ($("global-search").value.trim()) renderGlobalResults();
        return;
      }
      if (!globalMatches.length) return;
      globalIndex = (globalIndex + (event.key === "ArrowDown" ? 1 : -1) + globalMatches.length) % globalMatches.length;
      renderGlobalResults();
    } else if (event.key === "Enter" && !$("global-results").hidden && globalMatches.length) {
      event.preventDefault();
      chooseGlobal(globalMatches[globalIndex]?.key);
    }
    else if (event.key === "Escape") { if (!$("global-results").hidden) { event.preventDefault(); closeGlobal(); } else $("global-search").blur(); }
  });
  $("global-results").addEventListener("mousedown", event => event.preventDefault());
  $("global-results").addEventListener("click", event => chooseGlobal(event.target.closest("[data-global-key]")?.dataset.globalKey));
  $("global-search").addEventListener("blur", closeGlobal);
  document.addEventListener("keydown", event => {
    const openDlg = document.querySelector("dialog[open]");
    if (event.key === "Escape" && !openDlg && mobileNavQuery.matches && !document.body.classList.contains("sidebar-collapsed")) {
      document.body.classList.add("sidebar-collapsed");
      syncSidebar();
      $("toggle-sidebar").focus();
      return;
    }
    const typing = event.target.closest?.("input, textarea, select, [contenteditable]");
    if (event.key === "?" && !event.ctrlKey && !event.metaKey && !event.altKey && !typing) {
      const dlg = $("shortcuts-dialog");
      if (dlg && (!openDlg || openDlg === dlg)) {
        event.preventDefault();
        if (dlg.open) dlg.close(); else showModalDialog(dlg);
        return;
      }
    }
    if (openDlg) return;
    if (((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") || (event.key === "/" && !typing)) {
      event.preventDefault();
      $("global-search").focus();
      $("global-search").select();
    }
  });
  $("dashboard-missing").addEventListener("click", event => {
    const button = event.target.closest("[data-missing-field]");
    if (button) { clearRecordFilters(); changeView(false, "", {field: "missing", value: button.dataset.missingField}); }
  });
  $("experiment-list").addEventListener("click", event => {
    const button = event.target.closest("[data-workspace-key]");
    if (!button) return;
    workspaceKey = button.dataset.workspaceKey;
    workspaceSample = ""; workspaceFile = "";
    render({tabOnly: true});
    [...$("experiment-list").children].find(item => item.dataset.workspaceKey === workspaceKey)?.focus();
  });
  $("experiment-list").addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = [...$("experiment-list").querySelectorAll("[data-workspace-key]")];
    if (!items.length) return;
    const current = event.target.closest("[data-workspace-key]");
    const idx = items.indexOf(current);
    if (idx < 0) return;
    event.preventDefault();
    const nextIdx = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : Math.max(0, Math.min(items.length - 1, idx + (event.key === "ArrowDown" ? 1 : -1)));
    items[nextIdx]?.focus();
  });
  $("workspace-sample").addEventListener("change", event => {
    workspaceSample = event.target.value; workspaceFile = "";
    render({tabOnly: true});
  });
  function syncWorkspaceStatus() {
    const chosen = workspaceRecords(), value = $("workspace-status").value;
    $("workspace-status").disabled = statusSaving;
    $("workspace-save-status").disabled = statusSaving || !value || !chosen.some(record => record.status !== value);
    $("workspace-save-status").textContent = t(statusSaving ? "正在保存…" : "更新 {count} 条样品状态", {count: chosen.length});
  }
  $("workspace-status").addEventListener("change", syncWorkspaceStatus);
  $("workspace-save-status").addEventListener("click", async () => {
    const chosen = workspaceRecords(), status = $("workspace-status").value;
    if (statusSaving || !chosen.length || !status || !chosen.some(record => record.status !== status)) return;
    statusSaving = true;
    $("workspace-status-error").hidden = true;
    syncWorkspaceStatus();
    let updated = false;
    try {
      await api("api/experiments/status", {method: "POST", body: JSON.stringify({status, records: chosen.map(record => ({id: record.id, revision: record.revision}))})});
      updated = true;
      await load();
      toast(t("样品状态已更新。"));
    } catch (error) {
      const message = updated ? "状态已更新，但列表刷新失败。请刷新页面。" : error.message;
      if ($("workspace-detail").hidden || !workspaceView) toast(I18n.translateError(message, language));
      else showError("workspace-status-error", message);
    } finally { statusSaving = false; syncWorkspaceStatus(); }
  });
  $("workspace-kinds").addEventListener("click", event => {
    const button = event.target.closest("[data-workspace-kind]");
    if (!button) return;
    workspaceKind = button.dataset.workspaceKind;
    renderWorkspaceData();
    [...$("workspace-kinds").children].find(item => item.dataset.workspaceKind === workspaceKind)?.focus();
  });
  $("workspace-file").addEventListener("change", event => { workspaceFile = event.target.value; renderWorkspaceData(); });
  $("workspace-open-external").addEventListener("click", () => openAttachmentExternal(workspaceFile, "default"));
  $("workspace-open-toolbox").addEventListener("click", () => openAttachmentExternal(workspaceFile, "lab-plot-toolbox"));
  const rerenderPreview = async selector => {
    const version = await renderPreview(previewFile).then(() => previewVersion);
    try { if (selector && version === previewVersion) $("workspace-preview").querySelector(selector)?.focus(); } catch {}
  };
  $("workspace-preview").addEventListener("click", event => {
    const mode = event.target.closest("[data-preview-mode]");
    if (mode) { previewMode = mode.dataset.previewMode; return rerenderPreview(`[data-preview-mode="${previewMode}"]`); }
    const method = event.target.closest("[data-plot-method]");
    if (method && !method.disabled) { plotPrefs.method = method.dataset.plotMethod; return rerenderPreview(`[data-plot-method="${plotPrefs.method}"]`); }
    const layout = event.target.closest("[data-overlay-layout]");
    if (layout) { overlayLayout = layout.dataset.overlayLayout; return rerenderPreview(`[data-overlay-layout="${overlayLayout}"]`); }
    if (event.target.closest("[data-plot-reset-zoom]")) {
      plotZoomRange = null;
      return rerenderPreview(".csv-plot");
    }
    if (event.target.closest("[data-plot-export-svg]")) return exportPlotSvg();
    if (event.target.closest("[data-plot-export-png]")) return exportPlotPng();
  });
  $("workspace-preview").addEventListener("change", event => {
    if (event.target.matches("[data-preview-axis]") && previewFile) {
      const axis = event.target.dataset.previewAxis;
      const box = $("workspace-preview");
      const xSel = box.querySelector('[data-preview-axis="x"]'), ySel = box.querySelector('[data-preview-axis="y"]');
      let x = Number(xSel?.value ?? 0), y = Number(ySel?.value ?? 1);
      const prev = previewAxes.get(previewFile.id);
      if (x === y) {
        if (axis === "x") y = prev && prev.x !== x ? prev.x : [...(ySel?.options || [])].map(option => Number(option.value)).find(v => v !== x) ?? y;
        else x = prev && prev.y !== y ? prev.y : [...(xSel?.options || [])].map(option => Number(option.value)).find(v => v !== y) ?? x;
      }
      previewAxes.set(previewFile.id, {x, y});
      plotZoomRange = null;
      return rerenderPreview(`[data-preview-axis="${axis}"]`);
    }
    if (event.target.matches("[data-plot-normalize]")) { plotPrefs.normalize = event.target.checked; return rerenderPreview("[data-plot-normalize]"); }
    if (event.target.matches("[data-plot-window]")) { plotPrefs.window = Number(event.target.value); return rerenderPreview("[data-plot-window]"); }
    if (event.target.id === "plot-wavelength") {
      plotWavelength = event.target.value;
      const readout = activePlot?.readout;
      if (readout) drawPlotHover($("workspace-preview").querySelector(".csv-plot"), readout.x, readout.pointIndex);
      return;
    }
    const id = event.target.dataset.overlayFile;
    if (id) { toggleOverlayFile(id, event.target.checked); rerenderPreview(`[data-overlay-file="${id}"]`); }
  });
  $("workspace-preview").addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const svg = event.target.closest?.(".csv-plot.is-zoomable"), state = activePlot;
    if (!svg || !state) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const vx = (event.clientX - rect.left) / rect.width * state.VW;
    if (vx < state.L || vx > state.R) return;
    plotBrush = {svg, pointerId: event.pointerId, startClientX: event.clientX, startVx: vx, curVx: vx, dragging: false};
    try { svg.setPointerCapture?.(event.pointerId); } catch {}
  });
  $("workspace-preview").addEventListener("pointermove", event => {
    const svg = event.target.closest?.(".csv-plot"), state = activePlot;
    if (plotBrush && state && plotBrush.svg === svg) {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const rawVx = (event.clientX - rect.left) / rect.width * state.VW;
      plotBrush.curVx = Math.max(state.L, Math.min(state.R, rawVx));
      if (!plotBrush.dragging && Math.abs(event.clientX - plotBrush.startClientX) > 8) {
        plotBrush.dragging = true;
        hidePlotHover();
      }
      if (plotBrush.dragging) {
        const brush = svg.querySelector(".plot-brush");
        if (brush) {
          const x0 = Math.min(plotBrush.startVx, plotBrush.curVx);
          const w = Math.abs(plotBrush.curVx - plotBrush.startVx);
          brush.setAttribute("x", x0.toFixed(1));
          brush.setAttribute("width", w.toFixed(1));
          brush.removeAttribute("hidden");
        }
        return;
      }
    }
    showPlotHover(event);
  });
  function finishPlotBrush(apply) {
    if (!plotBrush) return;
    const brush = plotBrush, state = activePlot;
    plotBrush = null;
    brush.svg.querySelector(".plot-brush")?.setAttribute("hidden", "");
    if (!apply || !brush.dragging || !state) return;
    const minVx = Math.min(brush.startVx, brush.curVx);
    const maxVx = Math.max(brush.startVx, brush.curVx);
    if (maxVx - minVx <= 2) return;
    const x1 = state.xmin + (minVx - state.L) / (state.R - state.L) * (state.xmax - state.xmin);
    const x2 = state.xmin + (maxVx - state.L) / (state.R - state.L) * (state.xmax - state.xmin);
    if (Number.isFinite(x1) && Number.isFinite(x2) && x2 > x1) {
      plotZoomRange = {min: x1, max: x2};
      rerenderPreview(".csv-plot");
    }
  }
  $("workspace-preview").addEventListener("pointerup", () => finishPlotBrush(true));
  $("workspace-preview").addEventListener("pointercancel", () => finishPlotBrush(false));
  $("workspace-preview").addEventListener("dblclick", event => {
    if (event.target.closest?.(".csv-plot.is-zoomable") && plotZoomRange) {
      plotZoomRange = null;
      rerenderPreview(".csv-plot");
    }
  });
  $("workspace-preview").addEventListener("pointerleave", () => { if (!plotBrush?.dragging) hidePlotHover(); });
  $("workspace-preview").addEventListener("keydown", event => {
    const svg = event.target.closest?.(".csv-plot"), state = activePlot;
    if (!svg || !state) return;
    if (event.key === "Escape") { event.preventDefault(); return hidePlotHover(); }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const points = state.prepared.lines[0].points;
    if (!points.length) return;
    const delta = (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 10 : 1);
    let index;
    if (state.zoomed && state.activePointIndex === -1) {
      const firstInView = points.findIndex(([px]) => px >= state.xmin && px <= state.xmax);
      index = firstInView >= 0 ? firstInView : 0;
    } else {
      index = Math.max(0, Math.min(points.length - 1, state.activePointIndex + delta));
    }
    drawPlotHover(svg, points[index][0], index);
  });
  let plotResizeTimer, plotWidth = 0;
  window.addEventListener("resize", () => {
    clearTimeout(plotResizeTimer);
    plotResizeTimer = setTimeout(() => {
      const width = $("workspace-preview").clientWidth;
      if (workspaceView && activePlot && previewFile && Math.abs(width - plotWidth) > 40) { plotWidth = width; renderPreview(previewFile); }
    }, 200);
  });
  $("workspace-add-sample").addEventListener("click", () => { const group = currentWorkspaceGroup(); if (group) edit(null, false, group.number, group.projectId); });
  $("workspace-open-record").addEventListener("click", () => { const chosen = workspaceRecords(); if (chosen.length === 1) openDetail(chosen[0].id); });
  $("workspace-edit-record").addEventListener("click", () => { const chosen = workspaceRecords(); if (chosen.length === 1) edit(chosen[0]); });
  function editResult(id) {
    const record = records.find(item => item.id === id);
    if (!record) return;
    edit(record);
    $("result-phase-input").focus();
    $("editor-results").scrollIntoView({block: "start"});
  }
  $("workspace-edit-results").addEventListener("click", () => { const chosen = workspaceRecords(); if (chosen.length === 1) editResult(chosen[0].id); });
  for (const id of ["workspace-result-content", "detail-content"]) $(id).addEventListener("click", event => {
    const editor = event.target.closest("[data-edit-result]");
    if (editor) return editResult(editor.dataset.editResult);
    const button = event.target.closest("[data-result-file]");
    if (!button) return;
    const record = records.find(item => item.id === button.dataset.resultRecord);
    if (!record || !record.files.some(file => file.id === button.dataset.resultFile)) return;
    if ($("detail").open) $("detail").close();
    openWorkspace(groupRecords([record])[0].key);
    workspaceSample = record.id;
    workspaceFile = button.dataset.resultFile;
    render();
    $("workspace-file").focus();
    $("workspace-preview-heading").scrollIntoView({block: "start"});
  });

  function syncExperimentList() {
    const collapsed = $("workspace-layout").classList.contains("index-collapsed");
    $("toggle-experiment-list").setAttribute("aria-expanded", String(!collapsed));
    $("experiment-list-toggle-label").textContent = t(collapsed ? "展开编号列表" : "收起编号列表");
  }
  $("toggle-experiment-list").addEventListener("click", () => {
    $("workspace-layout").classList.toggle("index-collapsed");
    syncExperimentList();
  });
  function setIndexWidth(value) {
    const width = Math.round(Math.max(190, Math.min(420, value)));
    layoutStyle?.setProperty("--index-width", width + "px");
    $("experiment-resizer").setAttribute("aria-valuenow", String(width));
    try { localStorage.setItem("catalog-index-width", String(width)); } catch {}
  }
  try { const saved = Number(localStorage.getItem("catalog-index-width")); if (Number.isFinite(saved) && saved > 0) setIndexWidth(saved); } catch {}
  $("experiment-resizer").addEventListener("keydown", event => {
    const width = Number($("experiment-resizer").getAttribute("aria-valuenow"));
    const value = {ArrowLeft: width - 20, ArrowRight: width + 20, Home: 190, End: 420}[event.key];
    if (value !== undefined) { event.preventDefault(); setIndexWidth(value); }
  });
  let resizeStart = null;
  $("experiment-resizer").addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    resizeStart = {x: event.clientX, width: $("experiment-index").getBoundingClientRect().width};
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    event.preventDefault();
  });
  $("experiment-resizer").addEventListener("pointermove", event => { if (resizeStart) setIndexWidth(resizeStart.width + event.clientX - resizeStart.x); });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) $("experiment-resizer").addEventListener(type, () => { resizeStart = null; });

  $("records").addEventListener("click", event => {
    const toggle = event.target.closest("[data-expand]");
    if (toggle) {
      const key = toggle.dataset.expand;
      if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
      render();
      [...$("records").querySelectorAll("[data-expand]")].find(button => button.dataset.expand === key)?.focus();
      return;
    }
    const add = event.target.closest("[data-add-sample]");
    if (add) return edit(null, false, add.dataset.addSample, add.dataset.project);
    const pickPreferredFile = files => files.find(f => f.kind === "XRD" && TEXT_SPECTRUM_RE.test(f.name))
      || files.find(f => TEXT_SPECTRUM_RE.test(f.name))
      || files.find(f => PREVIEWABLE_RE.test(f.name))
      || files[0];
    const patternGroupBtn = event.target.closest("[data-open-pattern-group]");
    if (patternGroupBtn) {
      const group = groupRecords(visible).find(g => g.key === patternGroupBtn.dataset.openPatternGroup);
      const targetRec = group?.records.find(r => r.files.some(f => f.kind === "XRD" && TEXT_SPECTRUM_RE.test(f.name)))
        || group?.records.find(r => r.files.some(f => TEXT_SPECTRUM_RE.test(f.name)))
        || group?.records.find(r => r.files.length > 0);
      if (targetRec) {
        const preferred = pickPreferredFile(targetRec.files);
        recordsPatternsOpen = true;
        recordsPatternScope = "filtered";
        recordsPatternFocusRecordId = targetRec.id;
        if (preferred?.kind) recordsPatternKind = preferred.kind;
        renderRecordsPatterns({showPanel: true});
        $("records-pattern-panel")?.scrollIntoView({behavior: "smooth", block: "nearest"});
      }
      return;
    }
    const patternSampleBtn = event.target.closest("[data-open-pattern-sample]");
    if (patternSampleBtn) {
      const targetRec = visible.find(r => r.id === patternSampleBtn.dataset.openPatternSample);
      if (targetRec) {
        const preferred = pickPreferredFile(targetRec.files);
        recordsPatternsOpen = true;
        recordsPatternScope = "filtered";
        recordsPatternFocusRecordId = targetRec.id;
        if (preferred?.kind) recordsPatternKind = preferred.kind;
        renderRecordsPatterns({showPanel: true});
        $("records-pattern-panel")?.scrollIntoView({behavior: "smooth", block: "nearest"});
      }
      return;
    }
    const button = event.target.closest("[data-open]");
    if (button) openDetail(button.dataset.open);
  });

  $("toggle-records-patterns")?.addEventListener("click", () => {
    recordsPatternsOpen = !recordsPatternsOpen;
    render();
    if (recordsPatternsOpen) $("records-pattern-panel")?.scrollIntoView({behavior: "smooth", block: "nearest"});
  });
  $("close-records-patterns")?.addEventListener("click", () => {
    recordsPatternsOpen = false;
    render();
  });
  $("records-pattern-panel")?.addEventListener("click", event => {
    const scopeBtn = event.target.closest("[data-pattern-scope]");
    if (scopeBtn) {
      recordsPatternScope = scopeBtn.dataset.patternScope;
      recordsPatternBatch = 0;
      recordsPatternGridPage = 0;
      recordsPatternZoomRange = null;
      return renderRecordsPatterns({showPanel: true});
    }
    const modeBtn = event.target.closest("[data-pattern-mode]");
    if (modeBtn && !modeBtn.disabled) {
      recordsPatternMode = modeBtn.dataset.patternMode;
      return renderRecordsPatterns({showPanel: true});
    }
    const kindBtn = event.target.closest("[data-pattern-kind]");
    if (kindBtn) {
      recordsPatternKind = kindBtn.dataset.patternKind;
      recordsPatternBatch = 0;
      recordsPatternGridPage = 0;
      recordsPatternZoomRange = null;
      return renderRecordsPatterns({showPanel: true});
    }
    const batchBtn = event.target.closest("[data-pattern-batch]");
    if (batchBtn && !batchBtn.disabled) {
      recordsPatternBatch += Number(batchBtn.dataset.patternBatch);
      return renderRecordsPatterns({showPanel: true});
    }
    const pageBtn = event.target.closest("[data-pattern-grid-page]");
    if (pageBtn && !pageBtn.disabled) {
      recordsPatternGridPage += Number(pageBtn.dataset.patternGridPage);
      return renderRecordsPatterns({showPanel: true});
    }
    const toggleOverlayBtn = event.target.closest("[data-pattern-toggle-overlay]");
    if (toggleOverlayBtn) {
      const fid = toggleOverlayBtn.dataset.patternToggleOverlay;
      toggleRecordsOverlayFile(fid, !recordsPatternSlots.has(fid));
      return renderRecordsPatterns({showPanel: true});
    }
    const layoutBtn = event.target.closest("[data-records-layout]");
    if (layoutBtn) {
      recordsPatternLayout = layoutBtn.dataset.recordsLayout;
      return renderRecordsPatterns({showPanel: true});
    }
    const methodBtn = event.target.closest("[data-records-method]");
    if (methodBtn && !methodBtn.disabled) {
      recordsPatternPrefs.method = methodBtn.dataset.recordsMethod;
      return renderRecordsPatterns({showPanel: true});
    }
    if (event.target.closest("[data-records-reset-zoom]")) {
      recordsPatternZoomRange = null;
      return renderRecordsPatterns({showPanel: true});
    }
    if (event.target.closest("[data-records-export-svg]")) return exportRecordsPlotSvg();
    if (event.target.closest("[data-records-export-png]")) return exportRecordsPlotPng();
    const wsBtn = event.target.closest("[data-pattern-workspace]");
    if (wsBtn) {
      openWorkspace(wsBtn.dataset.patternWorkspace);
      if (wsBtn.dataset.patternSample) workspaceSample = wsBtn.dataset.patternSample;
      if (recordsPatternKind) workspaceKind = recordsPatternKind;
      if (wsBtn.dataset.patternFile) workspaceFile = wsBtn.dataset.patternFile;
      render();
      return;
    }
    const openBtn = event.target.closest("[data-open]");
    if (openBtn) return openDetail(openBtn.dataset.open);
  });
  $("records-pattern-panel")?.addEventListener("change", event => {
    const overlayCheck = event.target.closest("[data-pattern-overlay-file]");
    if (overlayCheck) {
      toggleRecordsOverlayFile(overlayCheck.dataset.patternOverlayFile, overlayCheck.checked);
      return renderRecordsPatterns({showPanel: true});
    }
    const fileSel = event.target.closest("[data-pattern-record-file]");
    if (fileSel) {
      const recId = fileSel.dataset.patternRecordFile;
      const prevChosen = chosenFileForRecord(visible.find(r => r.id === recId) || {id: recId, files: []}, recordsPatternKind, recordsPatternMode === "overlay");
      recordsPatternFileChoice.set(`${recId}|${recordsPatternKind}`, fileSel.value);
      if (prevChosen && recordsPatternSlots.has(prevChosen.id)) {
        const oldSlot = recordsPatternSlots.get(prevChosen.id);
        recordsPatternSlots.delete(prevChosen.id);
        recordsPatternSlots.set(fileSel.value, oldSlot);
      }
      return renderRecordsPatterns({showPanel: true});
    }
    if (event.target.matches("[data-records-normalize]")) {
      recordsPatternPrefs.normalize = event.target.checked;
      return renderRecordsPatterns({showPanel: true});
    }
    if (event.target.matches("[data-records-window]")) {
      recordsPatternPrefs.window = Number(event.target.value);
      return renderRecordsPatterns({showPanel: true});
    }
    if (event.target.id === "records-pattern-wavelength") {
      recordsPatternWavelength = event.target.value;
      const readout = recordsActivePlot?.readout;
      if (readout) drawRecordsPlotHover($("records-pattern-plot")?.querySelector(".csv-plot"), readout.x, readout.pointIndex);
    }
  });
  $("records-pattern-plot")?.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const svg = event.target.closest?.(".csv-plot.is-zoomable"), state = recordsActivePlot;
    if (!svg || !state) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const vx = (event.clientX - rect.left) / rect.width * state.VW;
    if (vx < state.L || vx > state.R) return;
    recordsPatternBrush = {svg, pointerId: event.pointerId, startClientX: event.clientX, startVx: vx, curVx: vx, dragging: false};
    try { svg.setPointerCapture?.(event.pointerId); } catch {}
  });
  $("records-pattern-plot")?.addEventListener("pointermove", event => {
    const svg = event.target.closest?.(".csv-plot"), state = recordsActivePlot;
    if (recordsPatternBrush && state && recordsPatternBrush.svg === svg) {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const rawVx = (event.clientX - rect.left) / rect.width * state.VW;
      recordsPatternBrush.curVx = Math.max(state.L, Math.min(state.R, rawVx));
      if (!recordsPatternBrush.dragging && Math.abs(event.clientX - recordsPatternBrush.startClientX) > 8) {
        recordsPatternBrush.dragging = true;
        hideRecordsPlotHover();
      }
      if (recordsPatternBrush.dragging) {
        const brush = svg.querySelector(".plot-brush");
        if (brush) {
          const x0 = Math.min(recordsPatternBrush.startVx, recordsPatternBrush.curVx);
          const w = Math.abs(recordsPatternBrush.curVx - recordsPatternBrush.startVx);
          brush.setAttribute("x", x0.toFixed(1));
          brush.setAttribute("width", w.toFixed(1));
          brush.removeAttribute("hidden");
        }
        return;
      }
    }
    showRecordsPlotHover(event);
  });
  function finishRecordsPlotBrush(apply) {
    if (!recordsPatternBrush) return;
    const brush = recordsPatternBrush, state = recordsActivePlot;
    recordsPatternBrush = null;
    brush.svg.querySelector(".plot-brush")?.setAttribute("hidden", "");
    if (!apply || !brush.dragging || !state) return;
    const minVx = Math.min(brush.startVx, brush.curVx);
    const maxVx = Math.max(brush.startVx, brush.curVx);
    if (maxVx - minVx <= 2) return;
    const x1 = state.xmin + (minVx - state.L) / (state.R - state.L) * (state.xmax - state.xmin);
    const x2 = state.xmin + (maxVx - state.L) / (state.R - state.L) * (state.xmax - state.xmin);
    if (Number.isFinite(x1) && Number.isFinite(x2) && x2 > x1) {
      recordsPatternZoomRange = {min: x1, max: x2};
      renderRecordsPatterns({showPanel: true});
    }
  }
  $("records-pattern-plot")?.addEventListener("pointerup", () => finishRecordsPlotBrush(true));
  $("records-pattern-plot")?.addEventListener("pointercancel", () => finishRecordsPlotBrush(false));
  $("records-pattern-plot")?.addEventListener("dblclick", event => {
    if (event.target.closest?.(".csv-plot.is-zoomable") && recordsPatternZoomRange) {
      recordsPatternZoomRange = null;
      renderRecordsPatterns({showPanel: true});
    }
  });
  $("records-pattern-plot")?.addEventListener("pointerleave", () => { if (!recordsPatternBrush?.dragging) hideRecordsPlotHover(); });
  $("records-pattern-plot")?.addEventListener("keydown", event => {
    const svg = event.target.closest?.(".csv-plot"), state = recordsActivePlot;
    if (!svg || !state) return;
    if (event.key === "Escape") { event.preventDefault(); return hideRecordsPlotHover(); }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const points = state.prepared.lines[0].points;
    if (!points.length) return;
    const delta = (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 10 : 1);
    let index;
    if (state.zoomed && state.activePointIndex === -1) {
      const firstInView = points.findIndex(([px]) => px >= state.xmin && px <= state.xmax);
      index = firstInView >= 0 ? firstInView : 0;
    } else {
      index = Math.max(0, Math.min(points.length - 1, state.activePointIndex + delta));
    }
    drawRecordsPlotHover(svg, points[index][0], index);
  });
  $("records").addEventListener("change", event => {
    const id = event.target.dataset.select;
    if (!id) return;
    if (event.target.checked) {
      if (selected.size === 500) { event.target.checked = false; return toast(t("一次最多选择 500 条样品。")); }
      selected.add(id);
    } else selected.delete(id);
    render();
    document.querySelector(`[data-select="${id}"]`)?.focus();
  });
  for (const id of ["search", "temp-min", "temp-max", "time-min", "time-max"]) $(id).addEventListener("input", () => render());
  for (const id of ["filter-status", "filter-kind", "filter-precursor", "filter-solvent", "filter-phase", "filter-morphology", "filter-result-confirmation", "filter-outcome"]) $(id).addEventListener("change", () => render());
  function clearRecordFilters() {
    chartCondition = null;
    keyFilterState.clear(); keyFilterSignature = "";
    for (const id of ["search", "temp-min", "temp-max", "time-min", "time-max", "filter-status", "filter-kind", "filter-precursor", "filter-solvent", "filter-phase", "filter-morphology", "filter-result-confirmation", "filter-outcome"]) $(id).value = "";
  }
  $("toggle-more-filters")?.addEventListener("click", () => {
    moreFiltersOpen = $("advanced-filters-wrap").hidden;
    syncMoreFilters();
  });
  $("clear-filters").addEventListener("click", () => { clearRecordFilters(); render(); });
  for (const type of ["input", "change"]) $("key-filters").addEventListener(type, event => {
    const control = event.target.closest("[data-key-filter]");
    if (!control) return;
    const state = keyFilterState.get(control.dataset.keyFilter) || {};
    if (state[control.dataset.keyPart] === control.value) return;
    state[control.dataset.keyPart] = control.value;
    keyFilterState.set(control.dataset.keyFilter, state);
    render();
  });
  $("clear-selection").addEventListener("click", () => { selected.clear(); render(); });
  $("select-visible").addEventListener("click", () => {
    if (archived) return;
    const samples = visible.filter(record => !isDatasetRecord(record));
    if (samples.length > 500) return toast(t("一次最多选择 500 条样品。"));
    selected = new Set(samples.map(record => record.id));
    render();
  });
  $("active-view").addEventListener("click", () => changeView(false));
  $("archived-view").addEventListener("click", () => changeView(true));
  $("category-nav").addEventListener("click", event => {
    const button = event.target.closest("[data-kind-view]");
    if (button) { changeView(false, button.dataset.kindView); [...$("category-nav").children].find(item => item.dataset.kindView === button.dataset.kindView)?.focus(); }
  });
  $("new-record").addEventListener("click", () => edit());
  $("empty-new").addEventListener("click", () => edit());
  $("add-condition").addEventListener("click", () => { addCondition(); dirty = true; });
  $("close-editor").addEventListener("click", closeEditor);
  $("cancel-editor").addEventListener("click", closeEditor);
  $("editor").addEventListener("cancel", event => { event.preventDefault(); closeEditor(); });
  $("close-detail").addEventListener("click", () => { if (!uploading) $("detail").close(); });
  $("detail").addEventListener("cancel", event => { if (uploading) event.preventDefault(); });
  $("edit-record").addEventListener("click", () => edit(records.find(record => record.id === detailId)));
  $("duplicate-record").addEventListener("click", () => edit(records.find(record => record.id === detailId), true));
  $("archive-record").addEventListener("click", async () => {
    const record = records.find(item => item.id === detailId);
    if (!record.archived && !confirm(t("归档这条实验？条件和附件会完整保留，可在“已归档”中恢复。"))) return;
    $("archive-record").disabled = true;
    try {
      await api(`api/experiments/${encodeURIComponent(record.id)}/archive`, {method: "POST", body: JSON.stringify({archived: !record.archived, revision: record.revision})});
      await load();
      $("detail").close();
      toast(t(record.archived ? "实验已恢复。" : "实验已归档，可以随时恢复。"));
    } catch (error) { toast(I18n.translateError(error.message, language)); }
    finally { $("archive-record").disabled = false; }
  });
  $("export-csv").addEventListener("click", async () => {
    if (!visible.length || exportingCsv) return;
    exportingCsv = true;
    $("export-csv").disabled = true;
    try {
      await downloadPostBlob("api/export.csv", {ids: visible.map(record => record.id), lang: language}, "Experiment-data.csv");
    } catch (error) {
      toast(I18n.translateError(error.message, language));
    } finally {
      exportingCsv = false;
      $("export-csv").disabled = !visible.length;
    }
  });
  for (const id of ["share-selected", "share-workspace"]) {
    $(id).addEventListener("click", async event => {
      const rows = shareRowsMap.get(id);
      if (!rows?.length) return event.preventDefault();
      event.preventDefault();
      if (sharingZip) return;
      sharingZip = true;
      $(id).classList.add("disabled");
      $(id).setAttribute("aria-disabled", "true");
      toast(t("正在准备下载…"));
      try {
        await downloadPostBlob("api/experiments/share.zip", {
          ids: rows.map(row => row.id),
          revisions: rows.map(row => row.revision),
          lang: language
        }, `Experiment-Data-Catalog-${new Date().toISOString().slice(0, 10)}.zip`);
        $("toast").hidden = true;
      } catch (error) {
        toast(I18n.translateError(error.message, language));
      } finally {
        sharingZip = false;
        $(id).classList.remove("disabled");
        $(id).removeAttribute("aria-disabled");
      }
    });
  }
  $("compare").addEventListener("click", () => {
    if (selected.size < 2 || selected.size > 6) return;
    comparisonRecords = visible.filter(record => selected.has(record.id));
    $("comparison-xrd-files").replaceChildren();
    $("comparison-xrd-normalize").checked = false;
    clearComparisonXrd();
    showModalDialog($("comparison"));
    renderComparison();
  });
  $("close-comparison").addEventListener("click", () => $("comparison").close());
  $("comparison").addEventListener("close", clearComparisonXrd);
  const hasUnfinishedWork = () => dirty || saving || uploading || catalogSaving || materialSaving || presetSaving ||
    statusSaving || previewPhaseSaving || bulkBusy || bulkDirty || workflowBusy || workflowDirty || templateDirty || templateSaving || importing ||
    exportingCsv || sharingZip ||
    backupStarting || backupStatus?.state === "running" || fileSaving || trashBusy || fileDirty() || trashDirty() || settingsBusy || settingsDirty || conventionsBusy || conventionsDirty || onboardingBusy || riBusy || riDirty;
  window.addEventListener("beforeunload", event => {
    if (hasUnfinishedWork()) { event.preventDefault(); event.returnValue = ""; }
  });
  const isDesktopMode = new URLSearchParams(location.search).get("desktop") === "1";
  if (isDesktopMode || window.pywebview?.api) {
    window.confirmCatalogClose = () => !hasUnfinishedWork() || confirm(t("有未保存的修改或正在处理的操作。确定关闭窗口吗？"));
  }
  if (isDesktopMode) {
    document.querySelector(".brand")?.setAttribute("href", "./?desktop=1");
    document.addEventListener("click", event => {
      const link = event.target.closest('a[target="_blank"]');
      if (link?.origin === location.origin) {
        link.removeAttribute("target");
        link.setAttribute("download", "");
      }
    }, true);
  }
  async function initDesktopBridge() {
    const bridge = window.pywebview?.api;
    if (!bridge?.get_desktop_info) return;
    window.confirmCatalogClose = () => !hasUnfinishedWork() || confirm(t("有未保存的修改或正在处理的操作。确定关闭窗口吗？"));
    try {
      const info = await bridge.get_desktop_info();
      if (!info?.desktop) return;
      desktopInfo = info;
      $("browse-backup-folder").hidden = false;
      $("switch-data-dir").hidden = false;
      if (info.data_dir) $("switch-data-dir").title = t("当前数据目录：{path}", {path: info.data_dir});
      if (workspaceView && loaded) renderWorkspaceData(true);
      if ($("detail").open && detailId) {
        const record = records.find(item => item.id === detailId);
        const list = $("detail-content").querySelector(".files-list");
        if (record && list) list.innerHTML = fileListHtml(record.files, !record.archived);
      }
    } catch {}
  }
  $("switch-data-dir").addEventListener("click", async () => {
    const bridge = window.pywebview?.api;
    if (!bridge) return;
    if (window.confirmCatalogClose && !window.confirmCatalogClose()) return;
    try {
      const chosen = await bridge.pick_folder(desktopInfo?.data_dir || "");
      if (!chosen) return;
      const result = await bridge.switch_data_dir(chosen);
      if (result?.pending) {
        toast(t("新窗口正在打开，就绪后可手动关闭当前窗口。"));
      } else {
        toast(t("正在切换到所选实验库目录…"));
        await bridge.close_window?.();
      }
    } catch (error) {
      toast(I18n.translateError(error?.message || String(error), language));
    }
  });
  window.addEventListener("pywebviewready", initDesktopBridge);
  window.addEventListener("focus", () => {
    if (!loaded || saving || uploading || statusSaving || previewPhaseSaving || document.querySelector("dialog[open]")) return;
    load({conditional: true}).catch(() => toast(t("列表暂未更新，已保存的数据不受影响。请稍后重试。")));
  });
  applyLanguage();
  initDesktopBridge();
  load().catch(error => { loadError = error.message; render(); });
}
