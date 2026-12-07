const assert = require("node:assert/strict");
const {filterRecords, groupRecords, comparisonRows, configureCatalog} = require("./web/app.js");
const localCatalog = require("./test_catalog.json");
configureCatalog(localCatalog);
const I18n = require("./web/i18n.js");
const localTranslations = localCatalog.translations;
I18n.extend(localTranslations);

const record = (id, fields = {}) => ({id, sample_id: id, series: "示例系列", experiment_date: "", precursor: "PA12", temperature: null, duration: null, solvent: "ODE", ligand: "OA", notes: "", status: "待补全", archived: false, extra_conditions: [], files: [], ...fields});
const data = [
  record("unknown"),
  record("zero", {temperature: 0, duration: 0}),
  record("hot", {temperature: 250, duration: 60, files: [{kind: "XRD", name: "衍射.csv"}], extra_conditions: [{name: "OA 加入时间", value: "5", unit: "min"}]}),
  record("archived", {archived: true, temperature: 250, duration: 60})
];
const ids = filters => filterRecords(data, filters).map(item => item.id);
assert.deepEqual(ids({}), ["unknown", "zero", "hot"]);
assert.deepEqual(ids({tempMin: "0", tempMax: "0"}), ["zero"]);
assert.deepEqual(ids({condition: {field: "temperature", value: "0"}}), ["zero"]);
assert.deepEqual(ids({condition: {field: "temperature", value: ""}}), ["unknown"]);
assert.equal(filterRecords([record("资料集-test", {notes: "批量导入：local-test"})], {condition: {field: "temperature", value: ""}}).length, 0);
assert.deepEqual(ids({timeMin: "0", timeMax: "1"}), ["zero"]);
assert.deepEqual(ids({tempMin: "240", timeMax: "60", kind: "XRD"}), ["hot"]);
assert.deepEqual(ids({query: "衍射"}), ["hot"]);
assert.deepEqual(ids({query: "OA 加入时间"}), ["hot"]);
assert.deepEqual(ids({query: "pa12"}), ["unknown", "zero", "hot"]);
assert.deepEqual(ids({solvent: "octadecane"}), []);
assert.deepEqual(ids({archived: true}), ["archived"]);
assert.deepEqual(ids({kind: "none"}), ["unknown", "zero"]);
const mixture = record("mix", {precursor: "PA12 + Salt B", precursors: ["PA12", "Salt B"]});
assert.deepEqual(filterRecords([mixture], {precursor: "Salt B"}), [mixture]);
assert.deepEqual(filterRecords([mixture], {condition: {field: "precursor", value: "Compound A12 (CA12)"}}), [mixture]);
const rows = comparisonRows(data.slice(0, 3));
assert.equal(rows.find(row => row.label === "温度 / °C").different, true);
assert.equal(rows.find(row => row.label === "前驱体").different, false);
assert.deepEqual(rows.find(row => row.label === "OA 加入时间").values, ["", "", "5 min"]);
assert.equal(rows.find(row => row.label === "温度 / °C").values[1], 0);
const imported = record("dataset", {sample_id: "资料集-示例图谱", series: "资料分类", notes: "批量导入：local-2026-11-14。"});
assert.equal(I18n.recordLabel(imported, "sample_id", "en"), "Dataset-Example plots");
assert.equal(I18n.recordLabel(imported, "sample_id", "zh"), imported.sample_id);
assert.equal(I18n.recordLabel({...imported, notes: "用户自己填写"}, "sample_id", "en"), imported.sample_id);
assert.equal(I18n.recordLabel(data[0], "series", "en"), "Example series");
assert.equal(I18n.recordLabel({series: "时间系列"}, "series", "en"), "Time course");
assert.equal(I18n.recordLabel({series: "自定义系列"}, "series", "en"), "自定义系列");
assert.equal(filterRecords([imported], {query: "example plots", language: "en"}).length, 1);
assert.equal(comparisonRows([imported], "en")[0].values[0], "Reference materials");
const grouped = [record("XY-III-352-10", {experiment_no: "XY-III-352"}), record("XY-III-352-01", {experiment_no: "XY-III-352"}),
  record("XY-III-352-redo", {experiment_no: "XY-III-352"}), record("XY-II-352_01", {experiment_no: "XY-II-352"}),
  record("XY-I-279", {experiment_no: "XY-I-279"}), record("XY-1-279", {experiment_no: "XY-1-279"}),
  record("custom", {experiment_no: "My reaction"}), imported];
const before = JSON.stringify(grouped), groups = groupRecords(grouped);
assert.equal(groups.length, 5, "XY-1-279 and XY-I-279 are the same notebook and merge");
assert.deepEqual(groups.find(group => group.number === "XY-I-279").records.map(r => r.sample_id), ["XY-1-279", "XY-I-279"]);
assert.deepEqual(groups.filter(group => !group.dataset).map(group => group.number), ["XY-I-279", "XY-II-352", "XY-III-352", "My reaction"], "Notebook order I < II < III, unparsed names last");
assert.deepEqual(filterRecords(grouped, {query: "XY-I-279"}).map(r => r.id).sort(), ["XY-1-279", "XY-I-279"]);
{
  const {canonicalPrecursor, canonicalExperimentNo, compareExperimentNo, compareConditionValues, missingConditions} = require("./web/app.js");
  for (const raw of ["PA12", "pa12", "CA12", "Compound A12 (CA12)"]) assert.equal(canonicalPrecursor(raw), "Compound A12 (CA12)");
  for (const raw of ["Compound A8", "compound a8", "compounda8"]) assert.equal(canonicalPrecursor(raw), "Compound A8 (CA8)");
  for (const raw of ["CA18", "Compound A18", "compounda18"]) assert.equal(canonicalPrecursor(raw), "Compound A18 (CA18)");
  assert.equal(canonicalPrecursor("a6"), "Compound A6 (CA6)");
  for (const raw of ["PX18", "PX8", "Salt B", ""]) assert.equal(canonicalPrecursor(raw), raw, "Unconfirmed names stay unmerged");
  assert.deepEqual(["Compound A18 (CA18)", "Salt B", "Compound A6 (CA6)", "Compound A12 (CA12)"].sort((a, b) => compareConditionValues(a, b)),
    ["Compound A6 (CA6)", "Compound A12 (CA12)", "Compound A18 (CA18)", "Salt B"], "Configured order first, others after");
  assert.equal(canonicalExperimentNo("XY-1-261(2)"), "XY-I-261(2)");
  assert.equal(canonicalExperimentNo("XY-1-261(2)", "other"), "XY-I-261(2)", "Configured prefixes apply in every project");
  assert.equal(canonicalExperimentNo("RUN-1-061"), "RUN-1-061");
  assert.equal(canonicalExperimentNo("XY-160-202"), "XY-160-202");
  assert.equal(canonicalExperimentNo("XY-II-212"), "XY-II-212");
  assert.deepEqual(["AA_1H", "XY-III-202", "XY-I-321", "XY-II-300", "XY-II-220"].sort(compareExperimentNo), ["XY-I-321", "XY-II-220", "XY-II-300", "XY-III-202", "AA_1H"]);
  assert.deepEqual(missingConditions([record("m1", {precursor: "PA12", temperature: 0, duration: 10, solvent: "OA", ligand: ""})]), [], "0 °C is recorded, and solvents / ligands form one condition");
  const pool = [record("p1", {precursor: "PA12", ligand: ""}), record("p2", {precursor: "CA18", ligand: "OA", temperature: 250, duration: 5, solvent: "ODE"})];
  assert.deepEqual(filterRecords(pool, {precursor: "Compound A12 (CA12)"}).map(r => r.id), ["p1"]);
  assert.deepEqual(filterRecords(pool, {condition: {field: "missing", value: "temperature"}}).map(r => r.id), ["p1"]);
  assert.deepEqual(filterRecords(pool, {query: "compound a18"}).map(r => r.id), ["p2"]);
  assert.equal(pool[0].precursor, "PA12", "Stored value is untouched");
}
{
  const {niceTicks, prepareSeries, nearestIndex} = require("./web/app.js");
  assert.deepEqual(niceTicks(10, 90, 6), [10, 20, 30, 40, 50, 60, 70, 80, 90]);
  assert.deepEqual(niceTicks(2044, 17560, 4), [5000, 10000, 15000]);
  assert.deepEqual(niceTicks(0, 1, 4), [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(niceTicks(5, 5), [5]);
  const a = {label: "a", points: [[1, 100], [2, 300]]}, b = {label: "b", points: [[1, 10], [2, 20]]};
  const normal = prepareSeries([a, b], {normalize: true});
  assert.deepEqual(normal.lines[0].points, [[1, 0], [2, 1]]);
  assert.deepEqual(normal.lines[0].raw, a.points, "Raw values kept for hover readouts");
  assert.deepEqual(a.points, [[1, 100], [2, 300]], "Source arrays are not mutated");
  const stacked = prepareSeries([a, b], {stack: true, normalize: true});
  assert.ok(stacked.lines[1].low + stacked.lines[1].offset > stacked.lines[0].high + stacked.lines[0].offset, "Stacked curves do not overlap");
  assert.equal(prepareSeries([a, b], {stack: false}).lines[1].offset, 0);
  const cycle = [[0, 10], [5, 100], [1, 20], [2, 30], [6, 4]];
  const line = prepareSeries([{points: cycle}]).lines[0];
  assert.equal(line.order, "nonmono");
  assert.equal(line.points, cycle, "Preparation preserves acquisition order");
  assert.deepEqual(line.points[nearestIndex(line.points, 5, line.order)], [5, 100]);
  for (const [order, points] of [["asc", [[1, 4], [3, 5], [7, 6]]], ["desc", [[7, 6], [3, 5], [1, 4]]]]) {
    const sorted = prepareSeries([{points}]).lines[0];
    assert.deepEqual([sorted.order, sorted.minX, sorted.maxX], [order, 1, 7]);
    assert.deepEqual(points[nearestIndex(points, 4, sorted.order)], [3, 5]);
  }
}
assert.deepEqual(groups.find(group => group.number === "XY-III-352").records.map(r => r.sample_id), ["XY-III-352-01", "XY-III-352-10", "XY-III-352-redo"]);
assert.equal(groups.at(-1).dataset, true);
assert.equal(groups.at(-1).records[0], imported);
assert.equal(JSON.stringify(grouped), before, "Grouping must not mutate stored records or arrays");
assert.deepEqual(filterRecords(grouped, {query: "my reaction"}).map(r => r.id), ["custom"]);
assert.equal(groupRecords([record("资料集-my own name")])[0].dataset, false, "User labels are not automatically datasets");
const twoProjects = [record("one", {sample_id: "S1", experiment_no: "E1", project_id: "default", project_name: "默认项目"}),
  record("two", {sample_id: "S1", experiment_no: "E1", project_id: "other", project_name: "Catalysis", files: [{kind: "Raman", name: "spectrum.txt"}]})];
assert.equal(groupRecords(twoProjects).length, 2, "Identical experiment numbers in different projects stay separate");
assert.deepEqual(filterRecords(twoProjects, {project: "other"}).map(r => r.id), ["two"]);
assert.deepEqual(filterRecords(twoProjects, {kind: "Raman"}).map(r => r.id), ["two"]);
assert.deepEqual(filterRecords(twoProjects, {query: "catalysis"}).map(r => r.id), ["two"]);
assert.equal(I18n.dataKind("温度", "en"), "温度", "Custom category labels remain literal");
assert.equal(I18n.dataKind("其他", "en"), "Other");
const sourceNotes = "批量导入：local-test。\n示例说明：\nZ:\\研究资料\\sample.csv\nName / 名称: sample.csv → {\"duration\": 0}\n未知条件保留为空，需后续核对。";
const englishNotes = I18n.notesText(sourceNotes, "en");
assert.equal(I18n.notesText(sourceNotes, "zh"), sourceNotes);
assert.match(englishNotes, /^Bulk import: local-test\./);
assert.match(englishNotes, /Example note:/);
assert(englishNotes.includes("Z:\\研究资料\\sample.csv"));
assert(englishNotes.includes('Name: sample.csv → {"duration": 0}'));
assert.match(englishNotes, /require verification/);
assert.equal(I18n.notesText("自写备注：溶液呈绿色，不能确定物相。", "en"), "自写备注：溶液呈绿色，不能确定物相。");
assert.equal(I18n.notesText("", "en"), "");
assert.equal(I18n.notesText("Already in English.", "en"), "Already in English.");
assert.equal(I18n.notesText("0 min 为示例时刻，据 script.py。", "en"), "0 min is an example time from script.py.", "Rules keep capture groups");
assert.equal(I18n.translate("温度待核对", "en"), "Temperature needs review", "Local labels extend the dictionary");
I18n.extend({});
assert.equal(I18n.notesText("0 min 为示例时刻，据 script.py。", "en"), "0 min 为示例时刻，据 script.py。", "Without local labels notes stay as written");
assert.equal(I18n.translate("温度待核对", "en"), "温度待核对");
assert.equal(I18n.translate("关闭", "en"), "Close", "Built-in labels survive a reset");
I18n.extend({noteRules: [{pattern: "^a$", replacement: "b"}], categories: {x: 1}});
I18n.extend({noteRules: [{pattern: "^a$", replacement: "c"}]});
assert.equal(I18n.notesText("a", "en"), "c", "A new catalog replaces earlier rules instead of stacking them");
I18n.extend(localTranslations);
assert.equal(filterRecords([record("imported", {notes: sourceNotes})], {language: "en", query: "example note"}).length, 1);
assert.equal(comparisonRows([record("imported", {notes: sourceNotes})], "en").find(row => row.label === "Notes").values[0], englishNotes);
{
  // Milestone 2: built-in switches, key-field resolution across template versions, missing checks, comparison rows.
  const {configureProjects, builtinEnabled, builtinCaption, keyFieldValue, missingConditions, comparisonRows: rowsOf, filterRecords: filterOf} = require("./web/app.js");
  const v1 = {revision: 1, fields: [{key: "0", label: "substrate", section: "condition", type: "single", options: ["Si"], unit: ""}]};
  const v2 = {revision: 2, fields: [{key: "3", label: "Substrate", section: "condition", type: "single", options: ["Si", "Glass"], unit: ""},
    {key: "4", label: "Thickness", section: "condition", type: "number", options: [], unit: "nm"}]};
  const v3 = {revision: 3, fields: [{key: "0", label: "Thickness", section: "condition", type: "number", options: [], unit: "um"}]};
  configureProjects({p: {revision: 1, settings: {builtin: {temperature: {enabled: false, label: {}}, precursor: {enabled: true, label: {zh: "电解液", en: ""}}}},
    fields: [{section: "condition", label: "Substrate", check_missing: true, available: true, type: "single", unit: "", options: ["Si", "Glass"]},
             {section: "condition", label: "Thickness", check_missing: false, available: true, type: "number", unit: "nm", options: []}]}});
  const old = record("old", {project_id: "p", template: v1, lab_data: {template_revision: 1, values: {0: "Si"}}});
  const now = record("now", {project_id: "p", template: v2, lab_data: {template_revision: 2, values: {3: "Glass", 4: 90}}});
  const other = record("other", {project_id: "p", template: v3, lab_data: {template_revision: 3, values: {0: 0.2}}});
  const bare = record("bare", {project_id: "p", temperature: null});
  const [substrate, thickness] = [{section: "condition", label: "Substrate", type: "single", unit: ""}, {section: "condition", label: "Thickness", type: "number", unit: "nm"}];
  assert.equal(keyFieldValue(old, substrate).value, "Si", "Labels match case-insensitively across template versions");
  assert.equal(keyFieldValue(now, thickness).value, 90);
  assert.equal(keyFieldValue(other, thickness).unitDiffers, true, "A different unit is flagged");
  assert.equal(builtinEnabled("p", "temperature"), false);
  assert.equal(builtinEnabled("", "temperature"), false, "With every project switching it off, the all-projects view hides it too");
  assert.equal(builtinCaption("p", "precursor", "en"), "Precursor", "An empty English label uses the default, not the Chinese custom label");
  assert.equal(builtinCaption("p", "precursor", "zh"), "电解液");
  assert.equal(builtinCaption("p", "duration", "en"), "Reaction / sampling time · min", "Defaults stay exact");
  assert.deepEqual(missingConditions([bare]).includes("temperature"), false, "Switched-off built-ins are not missing");
  assert.ok(missingConditions([bare]).includes("Substrate"), "check_missing key fields are reported");
  assert.equal(missingConditions([now]).includes("Thickness"), false, "Key fields without check_missing are not reported");
  const rows = rowsOf([old, now], "en");
  assert.ok(!rows.some(row => /^Temperature/.test(row.label)), "Comparison hides switched-off built-ins");
  assert.deepEqual(rows.find(row => row.label === "Thickness (nm)").values, ["", "90 nm"]);
  assert.deepEqual(filterOf([old, now, other], {project: "p", keyFilters: [{info: {...thickness}, min: "50", max: "", value: "", text: ""}]}).map(r => r.id), ["now"],
    "Range filters skip other units and missing values");
  assert.deepEqual(filterOf([old, now], {project: "p", tempMin: "999", keyFilters: []}).length, 2, "A switched-off built-in no longer filters");
  configureProjects({});
  console.log("Passed: project field settings, key fields across template versions, missing checks.");
}
console.log("Passed: range filters, unknown vs zero, attachment/condition search, archive separation, comparison differences.");
const mixed = record("mixed", {solvent: "ODE + OA", solvents: ["ODE", "OA"]});
assert.equal(filterRecords([mixed], {solvent: "OA"}).length, 1);
assert.equal(filterRecords([mixed], {solvent: "ODE + OA"}).length, 0, "Selections match solvent components, not a guessed split of the display label");
assert.equal(filterRecords([mixed], {condition: {field: "solvent", value: "OA"}}).length, 1);
assert.equal(filterRecords([mixed], {condition: {field: "solvent", value: ""}}).length, 0);
assert.equal(filterRecords([record("unknown", {solvent: "", solvents: [], ligand: ""})], {condition: {field: "solvent", value: ""}}).length, 1);
assert.equal(filterRecords([record("legacy", {solvent: "ODE + octadecane"})], {solvent: "ODE"}).length, 0);
assert.equal(filterRecords([record("ligand-only", {solvent: "", ligand: "OA"})], {solvent: "OA"}).length, 1);
assert.equal(comparisonRows([record("merged", {solvent: "OA", solvents: ["OA", "ODE"], ligand: "OA"})]).find(row => row.label === "溶剂 / 配体").values[0], "OA + ODE");
{
  const {materialSummary} = require("./web/app.js");
  const withAmounts = record("amounts", {solvents: ["ODE", "OA"], material_amounts: [{name: "ODE", amount: 5.5, unit: "mL"}, {name: "OA", amount: 0, unit: "mmol"}]});
  assert.equal(materialSummary(withAmounts), "ODE (5.5 mL) + OA (0 mmol)");
  assert.equal(filterRecords([withAmounts], {query: "5.5 ml"}).length, 1);
  assert.equal(filterRecords([withAmounts], {condition: {field: "solvent", value: "OA"}}).length, 1, "Condition grouping continues to use material names");
  assert.equal(comparisonRows([withAmounts, {...withAmounts, material_amounts: []}]).find(row => row.label === "溶剂 / 配体").different, true);
}
{
  const {recordMatchesPayload} = require("./web/app.js");
  const payload = {sample_id: " XY-III-352-01 ", experiment_no: "", project_id: "default", solvents: ["ODE", " OA ", "ODE"], solvent: "ignored summary", ligand: "", notes: " new note ", temperature: 0, duration: 2.5, revision: 1};
  const saved = {...payload, sample_id: "XY-III-352-01", experiment_no: "XY-III-352", solvents: ["ODE", "OA"], solvent: "ODE + OA", notes: "new note", revision: 2, files: [{id: "preserved"}]};
  assert.equal(recordMatchesPayload(saved, payload), true, "A committed write can be confirmed despite a lost response");
  assert.equal(recordMatchesPayload({...saved, notes: "Different window"}, payload), false, "Different content is a genuine conflict");
  assert.equal(recordMatchesPayload({...saved, temperature: null}, payload), false, "Unknown and zero remain distinct during recovery");
  const material_amounts = [{name: "OA", amount: 0, unit: "mmol"}];
  assert.equal(recordMatchesPayload({...saved, material_amounts}, {...payload, material_amounts}), true);
  assert.equal(recordMatchesPayload({...saved, material_amounts: [{name: "OA", amount: 0, unit: "mL"}]}, {...payload, material_amounts}), false, "A different unit cannot confirm a save");
}
{
  const {snipBackground, processSeries} = require("./web/app.js");
  // Synthetic XRD: sloped baseline + broad hump + sharp peak at 2θ = 40°.
  const pts = [];
  for (let x = 10; x <= 90.0001; x += 0.02) pts.push([Number(x.toFixed(2)), 1000 - 5 * x + 400 * Math.exp(-((x - 20) ** 2) / (2 * 6 ** 2)) + 5000 * Math.exp(-((x - 40) ** 2) / (2 * 0.15 ** 2))]);
  const copy = JSON.stringify(pts);
  const out = processSeries(pts, {background: true, normalize: true, window: 1});
  assert.equal(JSON.stringify(pts), copy, "Raw points are not modified");
  const at = x => out[Math.round((x - 10) / 0.02)][1];
  assert.ok(Math.abs(at(40) - 1) < 0.02, "Peak becomes ~1 after background removal");
  for (const x of [15, 30, 60, 80]) assert.ok(Math.abs(at(x)) < 0.03, `Baseline near 0 at ${x}° (got ${at(x)})`);
  const wide = processSeries(pts, {background: true, normalize: true, window: 4});
  assert.ok(wide[Math.round((20 - 10) / 0.02)][1] > at(20) + 0.03, "A wider window keeps more of the broad hump as signal");
  for (const x of [10.1, 89.9]) assert.ok(Math.abs(at(x)) < 0.01, `Edges are clipped too (${x}°)`);
  const bkg = snipBackground(pts.map(p => p[1]), 150);
  assert.ok(bkg.every((value, i) => value <= pts[i][1] + 1e-6), "Background never exceeds the data");
  assert.deepEqual(processSeries(pts), pts, "No options → unchanged");
  const minmax = processSeries([[1, 10], [2, 30], [3, 20]], {normalize: true});
  assert.deepEqual(minmax.map(p => p[1]), [0, 1, 0.5]);
}
console.log("Passed: SNIP background subtraction and normalization.");
{
  const {processSeries} = require("./web/app.js");
  const pts = [[10, 110], [11, 150], [12, 130]], bkg = [100, 100, 110];
  assert.deepEqual(processSeries(pts, {background: true, backgroundValues: bkg}).map(p => p[1]), [10, 50, 20], "File bkg column is subtracted directly");
  assert.deepEqual(processSeries(pts, {background: true, normalize: true, backgroundValues: bkg}).map(p => p[1]), [0.2, 1, 0.4]);
  assert.notDeepEqual(processSeries(pts, {background: true, backgroundValues: [1, 2]}).map(p => p[1]), [109, 148, 130], "Misaligned bkg falls back to the automatic estimate");
  assert.deepEqual(processSeries(pts, {normalize: true, backgroundValues: bkg}).map(p => p[1]), [0, 1, 0.5], "bkg ignored when subtraction is off");
}
console.log("Passed: file bkg column subtraction.");
{
  const {resultSummary, resultConfirmation, recordMatchesPayload} = require("./web/app.js");
  const confirmed = record("result", {solvent: "ODE", temperature: 250, result_summary: {phases: ["Phase-A2", "Phase-A"], morphologies: ["nanoparticles"], confirmation: "confirmed", conclusion: "Mixed phases", evidence_ids: ["xrd"]}, files: [{id: "xrd", name: "pattern.csv", kind: "XRD"}]});
  const pending = record("pending", {result_summary: {phases: ["Phase-A2"], confirmation: "pending"}});
  const pool = [confirmed, pending, record("unknown"), imported, {...confirmed, id: "archived-result", archived: true}];
  const ids = filters => filterRecords(pool, filters).map(row => row.id);
  assert.deepEqual(ids({phase: "Phase-A2", resultConfirmation: "confirmed", solvent: "ODE", tempMin: "250"}), ["result"]);
  assert.deepEqual(ids({phase: "Phase-A"}), ["result"], "Phase tags match exactly rather than matching Phase-A2 by substring");
  assert.deepEqual(ids({morphology: "nanoparticles"}), ["result"]);
  assert.deepEqual(ids({resultConfirmation: "pending"}), ["pending"]);
  assert.deepEqual(ids({resultConfirmation: "unrecorded"}), ["unknown"], "Imported document collections are not missing experimental outcomes");
  assert.equal(filterRecords([{...imported, result_summary: confirmed.result_summary}], {phase: "Phase-A2"}).length, 0, "Result filtering only lists samples");
  assert.deepEqual(ids({query: "mixed phases"}), ["result"]);
  assert.deepEqual(ids({query: "nanoparticles"}), ["result"]);
  assert.deepEqual(ids({query: "confirmed", language: "en"}), ["result"]);
  assert.deepEqual(ids({archived: true, phase: "Phase-A2"}), ["archived-result"]);
  assert.equal(resultConfirmation(confirmed, "en"), "Confirmed");
  assert.equal(resultSummary(record("blank")).confirmation, "");
  const rows = comparisonRows([confirmed, pending], "en");
  assert.deepEqual(rows.find(row => row.label === "Phase").values, ["Phase-A2 / Phase-A", "Phase-A2"]);
  assert.equal(rows.find(row => row.label === "Result confirmation").different, true);
  assert.deepEqual(rows.find(row => row.label === "Supporting measurements").values, ["XRD · pattern.csv", ""]);
  const payload = {sample_id: "result", experiment_no: "result", solvents: ["ODE"], solvent: "ODE", result_summary: {phases: [" Phase-A2 ", "Phase-A2"], conclusion: " Mixed phases "}};
  const saved = {...payload, result_summary: {phases: ["Phase-A2"], morphologies: [], confirmation: "pending", conclusion: "Mixed phases", evidence_ids: []}};
  assert.equal(recordMatchesPayload(saved, payload), true, "Lost-response confirmation normalizes nested result data");
  assert.equal(recordMatchesPayload({...saved, result_summary: {...saved.result_summary, evidence_ids: ["different"]}}, payload), false);
  const pinned = {template_revision: 1, values: {"0": 0}};
  assert.equal(recordMatchesPayload({...saved, lab_data: pinned}, {...payload, lab_data: pinned, copy_from: "source-id"}), true);
  assert.equal(recordMatchesPayload(saved, {...payload, lab_data: {template_revision: 0}}), true);
}
console.log("Passed: sample result filters, evidence comparison and nested save recovery.");

{
  const {inferCategoryFromFilename} = require("./web/app.js");
  const kinds = ["XRD", "SEM", "TEM", "XPS", "Raman", "NMR", "FTIR", "UV-Vis", "PL", "TGA", "DSC", "BET", "ICP", "DFT", "CV", "EIS", "LSV"];
  for (const kind of kinds) assert.equal(inferCategoryFromFilename(`sample_${kind.toLowerCase()}-2.csv`, kinds), kind);
  assert.equal(inferCategoryFromFilename("run-HRTEM.tiff", kinds), "TEM");
  assert.equal(inferCategoryFromFilename("run-HRTEM.tiff", [...kinds, "HRTEM"]), "HRTEM");
  assert.equal(inferCategoryFromFilename("run_ir.csv", kinds), "FTIR");
  assert.equal(inferCategoryFromFilename("run_UV.csv", kinds), "UV-Vis");
  assert.equal(inferCategoryFromFilename("run_UV-Vis.csv", [...kinds, "UV"]), "UV-Vis");
  assert.equal(inferCategoryFromFilename("run_xrdSEM.csv", kinds), "");
  assert.equal(inferCategoryFromFilename("run_xrd_SEM.csv", kinds), "");
  assert.equal(inferCategoryFromFilename("run_Raman.csv", ["XRD"]), "");
}

{
  // TIFF decoder (8-bit RGB, 16-bit grayscale auto-stretch, PackBits, LZW + Predictor=2) & search-cache invalidation.
  const {decodeTiff, invalidateSearchCache} = require("./web/app.js");

  function buildTiff({width, height, bps, spp, photo, compression = 1, predictor = 1, orientation, rowsPerStrip = height, stripBytes}) {
    const tags = [
      [256, 3, 1, width],
      [257, 3, 1, height],
      [258, 3, Array.isArray(bps) ? bps.length : 1, bps],
      [259, 3, 1, compression],
      [262, 3, 1, photo],
      [273, 4, 1, 0], // StripOffsets patched below
      ...(orientation === undefined ? [] : [[274, 3, 1, orientation]]),
      [277, 3, 1, spp],
      [278, 3, 1, rowsPerStrip],
      [279, 4, 1, stripBytes.length],
      ...(predictor > 1 ? [[317, 3, 1, predictor]] : [])
    ];
    const ifdOffset = 8;
    const extraStart = ifdOffset + 2 + tags.length * 12 + 4;
    let cursor = extraStart;
    const extras = [];
    for (const tag of tags) {
      if (Array.isArray(tag[3]) && tag[3].length * 2 > 4) {
        const buf = Buffer.alloc(tag[3].length * 2);
        tag[3].forEach((val, idx) => buf.writeUInt16LE(val, idx * 2));
        tag[3] = cursor;
        extras.push(buf);
        cursor += buf.length;
      }
    }
    const dataOffset = cursor;
    tags.find(t => t[0] === 273)[3] = dataOffset;
    const total = dataOffset + stripBytes.length;
    const out = Buffer.alloc(total);
    out.write("II", 0, "ascii");
    out.writeUInt16LE(42, 2);
    out.writeUInt32LE(ifdOffset, 4);
    out.writeUInt16LE(tags.length, ifdOffset);
    tags.forEach(([id, type, count, val], idx) => {
      const p = ifdOffset + 2 + idx * 12;
      out.writeUInt16LE(id, p);
      out.writeUInt16LE(type, p + 2);
      out.writeUInt32LE(count, p + 4);
      if (Array.isArray(val)) {
        val.forEach((v, i) => out.writeUInt16LE(v, p + 8 + i * 2));
      } else if (type === 3 && count === 1) {
        out.writeUInt16LE(val, p + 8);
      } else {
        out.writeUInt32LE(val, p + 8);
      }
    });
    let ep = extraStart;
    for (const buf of extras) { buf.copy(out, ep); ep += buf.length; }
    Buffer.from(stripBytes).copy(out, dataOffset);
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  }

  // 1) Uncompressed 8-bit RGB 2x1
  const rgbBuf = buildTiff({
    width: 2, height: 1, bps: [8, 8, 8], spp: 3, photo: 2,
    stripBytes: Uint8Array.from([255, 10, 20, 30, 40, 50])
  });
  const rgb = decodeTiff(rgbBuf);
  assert.equal(rgb.width, 2);
  assert.equal(rgb.height, 1);
  assert.deepEqual([...rgb.rgba], [255, 10, 20, 255, 30, 40, 50, 255]);

  // 2) 16-bit grayscale 2x1 auto-stretched from [1000, 5000] -> [0, 255]
  const g16Raw = Buffer.alloc(4);
  g16Raw.writeUInt16LE(1000, 0);
  g16Raw.writeUInt16LE(5000, 2);
  const g16 = decodeTiff(buildTiff({width: 2, height: 1, bps: 16, spp: 1, photo: 1, stripBytes: g16Raw}));
  assert.deepEqual([...g16.rgba], [0, 0, 0, 255, 255, 255, 255, 255]);

  // 3) PackBits 8-bit grayscale 4x1 (run of 3x 200, then literal 50)
  // PackBits: -2 (0xfe) + 200 -> three 200s; 0 + 50 -> one 50
  const pack = decodeTiff(buildTiff({
    width: 4, height: 1, bps: 8, spp: 1, photo: 1, compression: 32773,
    stripBytes: Uint8Array.from([0xfe, 200, 0x00, 50])
  }));
  assert.deepEqual([...pack.rgba], [200, 200, 200, 255, 200, 200, 200, 255, 200, 200, 200, 255, 50, 50, 50, 255]);

  // 4) LZW + Predictor=2 (horizontal differencing) 2x1 RGB:
  // Original pixels: [100, 50, 25] and [110, 65, 25] -> differenced bytes: [100, 50, 25, 10, 15, 0]
  // MSB-first 9-bit codes: CLEAR(256), 100, 50, 25, 10, 15, 0, EOI(257)
  function pack9BitCodes(codes) {
    let bits = "";
    for (const c of codes) bits += c.toString(2).padStart(9, "0");
    while (bits.length % 8) bits += "0";
    const bytes = new Uint8Array(bits.length / 8);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
    return bytes;
  }
  const lzw = decodeTiff(buildTiff({
    width: 2, height: 1, bps: [8, 8, 8], spp: 3, photo: 2, compression: 5, predictor: 2,
    stripBytes: pack9BitCodes([256, 100, 50, 25, 10, 15, 0, 257])
  }));
  assert.deepEqual([...lzw.rgba], [100, 50, 25, 255, 110, 65, 25, 255]);

  // 5) Search cache invalidation across alias & revision changes
  const cachedSample = record("cache-1", {precursor: "RAW_SALT", notes: "初始备注", revision: 1});
  assert.equal(filterRecords([cachedSample], {query: "canonical salt"}).length, 0);
  configureCatalog({...localCatalog, precursor_aliases: [...localCatalog.precursor_aliases, {label: "Canonical Salt", aliases: ["RAW_SALT"]}]});
  assert.equal(filterRecords([cachedSample], {query: "canonical salt"}).length, 1, "configureCatalog invalidates cached search text");
  cachedSample.notes = "退火后结晶";
  cachedSample.revision = 2;
  assert.equal(filterRecords([cachedSample], {query: "退火后结晶"}).length, 1, "revision bump invalidates cached search text");
  invalidateSearchCache();
  configureCatalog(localCatalog);

  // 6) Hardened TIFF decoder regression tests (HIGH-04)
  function buildRawTiff(tagEntries, payload = Buffer.alloc(0)) {
    const ifdOffset = 8;
    const dataOffset = ifdOffset + 2 + tagEntries.length * 12 + 4;
    const out = Buffer.alloc(dataOffset + payload.length);
    out.write("II", 0, "ascii");
    out.writeUInt16LE(42, 2);
    out.writeUInt32LE(ifdOffset, 4);
    out.writeUInt16LE(tagEntries.length, ifdOffset);
    tagEntries.forEach(([id, type, count, val], idx) => {
      const p = ifdOffset + 2 + idx * 12;
      out.writeUInt16LE(id, p);
      out.writeUInt16LE(type, p + 2);
      out.writeUInt32LE(count, p + 4);
      if (type === 3 && count === 1) out.writeUInt16LE(val, p + 8);
      else if (type === 8 && count === 1) out.writeInt16LE(val, p + 8);
      else if (type === 9 && count === 1) out.writeInt32LE(val, p + 8);
      else out.writeUInt32LE(val, p + 8);
    });
    if (payload.length) Buffer.from(payload).copy(out, dataOffset);
    return {buf: out, dataOffset};
  }

  // 6a) Compressed and raw strips must supply pixels for the complete image.
  const packOverflow = decodeTiff(buildTiff({
    width: 2, height: 1, bps: 8, spp: 1, photo: 1, compression: 32773,
    stripBytes: Uint8Array.from([0x05, 10, 20, 30, 40, 50, 60])
  }));
  assert.deepEqual([...packOverflow.rgba], [10, 10, 10, 255, 20, 20, 20, 255], "PackBits literal exceeding expected length clamps cleanly");
  const grayscale = {width: 2, height: 1, bps: 8, spp: 1, photo: 1};
  for (const truncated of [[0x00, 77, 0xfe], [0x02, 77, 88]]) {
    assert.throws(() => decodeTiff(buildTiff({...grayscale, compression: 32773, stripBytes: Uint8Array.from(truncated)})), /Truncated TIFF PackBits/);
  }
  assert.throws(() => decodeTiff(buildTiff({...grayscale, compression: 5, stripBytes: pack9BitCodes([256, 77, 257])})), /Corrupt TIFF LZW/);
  assert.throws(() => decodeTiff(buildTiff({...grayscale, stripBytes: Uint8Array.of(77)})), /Truncated TIFF uncompressed data/);
  assert.throws(() => decodeTiff(buildTiff({...grayscale, height: 2, rowsPerStrip: 1, stripBytes: Uint8Array.of(77, 88)})), /Incomplete TIFF strips/);

  const rotated = decodeTiff(buildTiff({...grayscale, orientation: 6, stripBytes: Uint8Array.of(77, 88)}));
  assert.deepEqual([rotated.width, rotated.height, [...rotated.rgba]], [1, 2, [77, 77, 77, 255, 88, 88, 88, 255]]);
  const orientations = [
    [1, 2, 3, 4, 5, 6], [3, 2, 1, 6, 5, 4], [6, 5, 4, 3, 2, 1], [4, 5, 6, 1, 2, 3],
    [1, 4, 2, 5, 3, 6], [4, 1, 5, 2, 6, 3], [6, 3, 5, 2, 4, 1], [3, 6, 2, 5, 1, 4],
  ];
  for (const [index, expected] of orientations.entries()) {
    const image = decodeTiff(buildTiff({...grayscale, width: 3, height: 2, orientation: index + 1, stripBytes: Uint8Array.of(1, 2, 3, 4, 5, 6)}));
    assert.deepEqual([image.width, image.height], index >= 4 ? [2, 3] : [3, 2]);
    assert.deepEqual([...image.rgba], expected.flatMap(value => [value, value, value, 255]));
  }
  assert.throws(() => decodeTiff(buildTiff({...grayscale, orientation: 9, stripBytes: Uint8Array.of(77, 88)})), /Unsupported TIFF orientation/);

  // 6b) Giant private IFD tag (e.g. FEI/Gatan metadata tag 50839 with count=100,000,000) is skipped without OOM
  {
    const dataOff = 8 + 2 + 10 * 12 + 4;
    const {buf} = buildRawTiff([
      [256, 3, 1, 2], [257, 3, 1, 1], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1],
      [273, 4, 1, dataOff], [277, 3, 1, 1], [278, 3, 1, 1], [279, 4, 1, 2],
      [50839, 1, 100000000, 0]
    ], Uint8Array.from([42, 84]));
    const decoded = decodeTiff(buf);
    assert.deepEqual([...decoded.rgba], [42, 42, 42, 255, 84, 84, 84, 255], "Private metadata IFD tags are ignored");
  }

  // 6c) Excessive count on allowed tag rejected
  {
    const {buf} = buildRawTiff([
      [256, 3, 1, 2], [257, 3, 1, 1], [273, 4, 70000, 0]
    ]);
    assert.throws(() => decodeTiff(buf), /Unsupported TIFF tag count/);
  }

  // 6d) samplesPerPixel=0 / 5, mixed bitsPerSample, unsupported predictor, 32-bit float RGB
  assert.throws(() => decodeTiff(buildTiff({width: 2, height: 1, bps: 8, spp: 0, photo: 1, stripBytes: Uint8Array.from([1, 2])})), /Unsupported TIFF samplesPerPixel/);
  assert.throws(() => decodeTiff(buildTiff({width: 2, height: 1, bps: 8, spp: 5, photo: 2, stripBytes: new Uint8Array(10)})), /Unsupported TIFF samplesPerPixel/);
  assert.throws(() => decodeTiff(buildTiff({width: 2, height: 1, bps: [8, 16, 8], spp: 3, photo: 2, stripBytes: new Uint8Array(8)})), /Unsupported TIFF bitsPerSample/);
  assert.throws(() => decodeTiff(buildTiff({width: 2, height: 1, bps: 8, spp: 1, photo: 1, predictor: 3, stripBytes: Uint8Array.from([1, 2])})), /Unsupported TIFF predictor/);
  assert.throws(() => decodeTiff(buildTiff({width: 2, height: 1, bps: 32, spp: 1, photo: 1, predictor: 2, stripBytes: new Uint8Array(8)})), /Unsupported TIFF predictor/);
  {
    const dataOff = 8 + 2 + 10 * 12 + 4;
    const {buf} = buildRawTiff([
      [256, 3, 1, 1], [257, 3, 1, 1], [258, 3, 1, 32], [259, 3, 1, 1], [262, 3, 1, 2],
      [273, 4, 1, dataOff], [277, 3, 1, 3], [278, 3, 1, 1], [279, 4, 1, 12], [339, 3, 1, 3]
    ], new Uint8Array(12));
    assert.throws(() => decodeTiff(buf), /Unsupported TIFF sample format/);
  }

  // 6e) TileWidth=0 and out-of-bounds/truncated tiles + valid partial-edge tiled TIFF
  {
    const dataOff = 8 + 2 + 10 * 12 + 4;
    const {buf} = buildRawTiff([
      [256, 3, 1, 2], [257, 3, 1, 1], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1],
      [277, 3, 1, 1], [322, 3, 1, 0], [323, 3, 1, 1], [324, 4, 1, dataOff], [325, 4, 1, 2]
    ], Uint8Array.from([10, 20]));
    assert.throws(() => decodeTiff(buf), /Invalid TIFF tile dimensions/);
  }
  {
    // Valid 3x2 tiled TIFF with 2x2 tiles (rightmost column clipped cleanly)
    const dataOff = 8 + 2 + 10 * 12 + 4;
    const tileOffBuf = Buffer.alloc(8);
    tileOffBuf.writeUInt32LE(dataOff + 16, 0);
    tileOffBuf.writeUInt32LE(dataOff + 20, 4);
    const tileCntBuf = Buffer.alloc(8);
    tileCntBuf.writeUInt32LE(4, 0);
    tileCntBuf.writeUInt32LE(4, 4);
    const pixels = Uint8Array.from([10, 20, 40, 50, 30, 99, 60, 99]);
    const payload = Buffer.concat([tileOffBuf, tileCntBuf, Buffer.from(pixels)]);
    const {buf} = buildRawTiff([
      [256, 3, 1, 3], [257, 3, 1, 2], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1],
      [277, 3, 1, 1], [322, 3, 1, 2], [323, 3, 1, 2], [324, 4, 2, dataOff], [325, 4, 2, dataOff + 8]
    ], payload);
    const tiled = decodeTiff(buf);
    assert.deepEqual([...tiled.rgba], [
      10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255,
      40, 40, 40, 255, 50, 50, 50, 255, 60, 60, 60, 255
    ]);
  }

  // 6f) Missing StripByteCounts with StripOffsets past EOF (negative inferred len) throws instead of returning blank
  {
    const {buf} = buildRawTiff([
      [256, 3, 1, 2], [257, 3, 1, 1], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1],
      [273, 4, 1, 999999], [277, 3, 1, 1], [278, 3, 1, 1]
    ]);
    assert.throws(() => decodeTiff(buf), /Truncated TIFF strip/);
  }

  // 6g) Uncompressed + Predictor=2 must NEVER mutate the caller's Uint8Array input buffer
  {
    const ab = buildTiff({
      width: 2, height: 1, bps: 8, spp: 1, photo: 1, compression: 1, predictor: 2,
      stripBytes: Uint8Array.from([100, 20])
    });
    const input = new Uint8Array(ab);
    const beforeCopy = new Uint8Array(input);
    const decoded = decodeTiff(input);
    assert.deepEqual([...decoded.rgba], [100, 100, 100, 255, 120, 120, 120, 255]);
    assert.deepEqual([...input], [...beforeCopy], "decodeTiff must not mutate caller's Uint8Array");
  }

  // 6h) 32-bit float grayscale two-pass streaming auto-stretch handles NaN/Infinity cleanly
  {
    const f32 = Buffer.alloc(12);
    f32.writeFloatLE(NaN, 0);
    f32.writeFloatLE(10.0, 4);
    f32.writeFloatLE(30.0, 8);
    const dataOff = 8 + 2 + 10 * 12 + 4;
    const {buf} = buildRawTiff([
      [256, 3, 1, 3], [257, 3, 1, 1], [258, 3, 1, 32], [259, 3, 1, 1], [262, 3, 1, 1],
      [273, 4, 1, dataOff], [277, 3, 1, 1], [278, 3, 1, 1], [279, 4, 1, 12], [339, 3, 1, 3]
    ], f32);
    const decoded = decodeTiff(buf);
    assert.deepEqual([...decoded.rgba], [0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
  }
  {
    const allNan = Buffer.alloc(8);
    allNan.writeFloatLE(NaN, 0);
    allNan.writeFloatLE(Infinity, 4);
    const dataOff = 8 + 2 + 10 * 12 + 4;
    const {buf} = buildRawTiff([
      [256, 3, 1, 2], [257, 3, 1, 1], [258, 3, 1, 32], [259, 3, 1, 1], [262, 3, 1, 1],
      [273, 4, 1, dataOff], [277, 3, 1, 1], [278, 3, 1, 1], [279, 4, 1, 8], [339, 3, 1, 3]
    ], allNan);
    const decoded = decodeTiff(buf);
    assert.deepEqual([...decoded.rgba], [0, 0, 0, 255, 0, 0, 0, 255]);
  }

  // 6i) Non-multiple-of-3 palette uses integer palLen
  {
    const dataOff = 8 + 2 + 10 * 12 + 4;
    const cmap = Buffer.alloc(14);
    [0, 65535, 0, 32768, 0, 16384, 65535].forEach((v, idx) => cmap.writeUInt16LE(v, idx * 2));
    const payload = Buffer.concat([cmap, Buffer.from([1])]);
    const {buf} = buildRawTiff([
      [256, 3, 1, 1], [257, 3, 1, 1], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 3],
      [273, 4, 1, dataOff + 14], [277, 3, 1, 1], [278, 3, 1, 1], [279, 4, 1, 1], [320, 3, 7, dataOff]
    ], payload);
    const pal = decodeTiff(buf);
    assert.deepEqual([...pal.rgba], [255, 128, 64, 255]);
  }
}
console.log("Passed: TIFF decoder (8/16/32-bit, PackBits, LZW+Predictor, bounds/hardening) and search cache invalidation.");

{
  // Bilingual error translation coverage & Python pywebview exception prefix stripping (LOW-07)
  assert.equal(I18n.translateError("ValueError: 请选择数据目录。", "en"), "Choose a data folder.");
  assert.equal(I18n.translateError("ValueError: 请选择数据目录。", "zh"), "请选择数据目录。");
  assert.equal(I18n.translateError("RuntimeError: 未找到 Lab Plot Toolbox。", "en"), "Lab Plot Toolbox was not found.");
  assert.equal(I18n.translateError("PermissionError: 该文件类型存在执行风险，无法直接打开，请下载后检查。", "en"), "This file type cannot be launched directly for safety; download it to inspect manually.");
  assert.equal(I18n.translateError("FileNotFoundError: 找不到来源照片。", "en"), "Source photo not found.");
  assert.equal(I18n.translateError("OSError: 无法打开目标数据目录，请检查目录状态。", "en"), "Could not open the target data folder; please check the folder status.");
  assert.equal(I18n.translateError("本地约定格式不正确：bad field", "en"), "Invalid local conventions format: bad field");
  assert.equal(I18n.translateError("附件文件缺失：xrd.csv", "en"), "Attachment file is missing: xrd.csv");
  assert.equal(I18n.translateError("附件校验失败：xrd.csv", "en"), "Attachment checksum failed: xrd.csv");
  assert.equal(I18n.translateError("来源照片缺失：photo.tiff", "en"), "Source photo is missing: photo.tiff");
  assert.equal(I18n.translateError("来源照片校验失败：photo.tiff", "en"), "Source photo checksum failed: photo.tiff");
  assert.equal(I18n.translateError("附件或来源照片的内部编号无效，备份未完成：photo.tiff", "en"), "The backup could not finish because an attachment or source photo has an invalid internal ID: photo.tiff");
  const formulaError = "含未缓存的公式结果，请先在 Excel 中保存计算结果后再导入。";
  const formulaEnglish = "Contains an uncached spreadsheet formula; save calculated values in Excel before importing.";
  assert.equal(I18n.translateError(formulaError, "en"), formulaEnglish);
  assert.equal(I18n.translateError(`第 2 行 Temperature：${formulaError}`, "en"), `Row 2 · Temperature: ${formulaEnglish}`);
  assert.equal(I18n.translateError("备份目录包含符号链接或重定向路径，已拒绝写入。", "en"), "Backup folder contains a symbolic link or redirected path; write refused.");
  const expectedErrors = [
    "项目设置格式不正确。",
    "关键字段最多支持 8 项。",
    "关键字段不能重复。",
    "物相预设最多支持 20 项，每项最多 80 个字符。",
    "物相预设不能重复。",
    "找不到来源照片。",
    "来源照片缺失，请检查备份。",
    "台账导入请求不正确。",
    "这次文件导入已有保存回执。",
    "目标样品已变化，请刷新后再上传。",
    "本次文件导入尚无保存回执。",
    "不支持的导出语言。",
    "请在本地实验目录页面中使用桌面控件。",
    "请选择数据目录。",
    "当前已打开该数据目录。",
    "目标数据目录正在被其他窗口使用。",
    "目标数据目录数据库版本受限或已损坏，无法打开。",
    "无法打开目标数据目录，请检查目录状态。",
    "请选择有效的附件与打开方式。",
    "该文件类型存在执行风险，无法直接打开，请下载后检查。",
    "未找到 Lab Plot Toolbox。",
    "未找到用于启动 Lab Plot Toolbox 的 Python 环境。",
    "无法连接本地服务，请确认程序仍在运行。"
  ];
  for (const zh of expectedErrors) {
    const translated = I18n.translateError(zh, "en");
    assert.notEqual(translated, zh, `Missing English translation for: ${zh}`);
    assert.equal(/[\u3400-\u9fff]/u.test(translated), false, `Untranslated CJK remaining in: ${translated}`);
  }
  assert.equal(I18n.translate("原始数值预览；未平滑、未归一化。", "en"), "Raw numeric preview; unsmoothed and unnormalized.");
  for (const key of ["重置区间", "导出 SVG", "已导出 SVG 谱图。"]) {
    const enVal = I18n.translate(key, "en");
    assert.notEqual(enVal, key);
    assert.equal(/[\u3400-\u9fff]/u.test(enVal), false);
  }
}
console.log("Passed: bilingual error translations and pywebview prefix stripping.");

{
  // Peak-preserving pixel-bucket decimation & standalone SVG export
  const {decimatePolylinePoints, sanitizeExportFilename, buildStandalonePlotSvg, prepareSeries, niceTicks} = require("./web/app.js");

  // 1) Sparse curve passes through untouched
  const sparse = [[10, 1], [20, 5], [30, 2]];
  assert.equal(decimatePolylinePoints(sparse, 800), sparse);

  // 2) Dense 20,000-point scan with single-point sharp spike & sharp dip
  const dense = [];
  for (let i = 0; i < 20000; i++) {
    const x = 10 + i * (80 / 19999);
    let y = 100 + Math.sin(i / 50) * 10;
    if (i === 8031) y = 98765; // single-point sharp diffraction peak
    if (i === 12864) y = -420; // single-point sharp negative dip
    dense.push([x, y]);
  }
  const spike = dense[8031], dip = dense[12864];
  const dec = decimatePolylinePoints(dense, 700);
  assert.ok(dec.length < 3000, `Expected < 3000 decimated points, got ${dec.length}`);
  assert.ok(dec.length > 700, `Expected > 700 decimated points, got ${dec.length}`);
  assert.deepEqual(dec[0], dense[0], "First point preserved");
  assert.deepEqual(dec.at(-1), dense.at(-1), "Last point preserved");
  assert.ok(dec.some(p => p[0] === spike[0] && p[1] === spike[1]), "Single-point sharp spike must be preserved");
  assert.ok(dec.some(p => p[0] === dip[0] && p[1] === dip[1]), "Single-point sharp dip must be preserved");
  for (let i = 1; i < dec.length; i++) assert.ok(dec[i][0] >= dec[i - 1][0], "Monotonic X ordering preserved");

  // 3) Cyclic voltammetry (non-monotonic X turnaround) preserves turnaround vertex & reverse-sweep spike
  const cyclic = [];
  for (let i = 0; i < 3000; i++) cyclic.push([i / 2999, Math.sin(i / 200)]);
  for (let i = 1; i <= 3000; i++) {
    const x = 1 - i / 3000;
    const y = i === 1500 ? -88.5 : -Math.cos(i / 200);
    cyclic.push([x, y]);
  }
  const turnaround = cyclic[2999];
  const reverseSpike = cyclic[2999 + 1500];
  const decCyclic = decimatePolylinePoints(cyclic, 400);
  assert.ok(decCyclic.length < 3500, `Expected cyclic decimation < 3500, got ${decCyclic.length}`);
  assert.ok(decCyclic.some(p => p[0] === turnaround[0] && p[1] === turnaround[1]), "Cyclic X turnaround vertex preserved");
  assert.ok(decCyclic.some(p => p[0] === reverseSpike[0] && p[1] === reverseSpike[1]), "Reverse-sweep spike preserved");

  // 4) Zoomed X range retains points in range + immediate boundary neighbors
  const zoomed = decimatePolylinePoints(dense, 700, {min: 40, max: 42});
  assert.ok(zoomed.length < dense.length);
  assert.ok(zoomed[0][0] < 40 && zoomed[1][0] >= 40, "Left boundary neighbor retained");
  assert.ok(zoomed.at(-1)[0] > 42 && zoomed.at(-2)[0] <= 42, "Right boundary neighbor retained");

  // 5) Filename sanitization & standalone SVG builder
  assert.equal(sanitizeExportFilename('Sample A/B:C*?"<>|  1'), "Sample_A_B_C_1");
  const prepared = prepareSeries([
    {slot: 0, label: "S1 <alpha>", points: [[10, 0], [20, 100], [30, 10]]},
    {slot: 1, label: "S2 & beta", points: [[10, 5], [20, 60], [30, 20]]}
  ], {stack: false});
  const sx = x => 64 + (x - 10) / 20 * 706;
  const sy = y => 266 - y / 100 * 240;
  const svg = buildStandalonePlotSvg({
    prepared, sx, sy, L: 64, R: 770, T: 26, B: 266, VW: 800, VH: 316,
    xTicks: niceTicks(10, 30, 4), yTicks: niceTicks(0, 100, 4),
    xLabel: "2θ (°)", yTitle: "Intensity (a.u.)", multiple: true, stack: false
  }, {title: "Plot <1> & 2", subtitle: "Zoomed 10–30"});
  assert.match(svg, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(svg, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /fill="#ffffff"/);
  assert.match(svg, /stroke="#246ac3"/);
  assert.match(svg, /stroke="#eb6834"/);
  assert.match(svg, /Plot &lt;1&gt; &amp; 2/);
  assert.match(svg, /S1 &lt;alpha&gt;/);
  assert.match(svg, /S2 &amp; beta/);
  assert.doesNotMatch(svg, /plot-hover|plot-brush|tabindex/);
}
console.log("Passed: peak-preserving decimation and standalone SVG export.");

{
  // Solvent / ligand alias canonicalization, search, filtering, amount preservation & chemical separation
  const {canonicalSolvent, configureCatalog, filterRecords, materialSummary, comparisonRows, compareConditionValues} = require("./web/app.js");
  configureCatalog({
    ...localCatalog,
    solvent_aliases: [
      {label: "ODE", aliases: ["octadecene", "1-octadecene", "1-ODE"]},
      {label: "OA", aliases: ["oleic acid", "oleicacid", "oleicacide"]}
    ]
  });
  try {
    assert.equal(canonicalSolvent("octadecene"), "ODE");
    assert.equal(canonicalSolvent(" 1-Octadecene "), "ODE");
    assert.equal(canonicalSolvent("Oleic Acid"), "OA");
    assert.equal(canonicalSolvent("oleicacide"), "OA");
    assert.equal(canonicalSolvent("octadecane"), "octadecane", "octadecane (alkane) must stay distinct from ODE (alkene)");

    const rOde = record("S1", {solvents: ["ODE"], solvent: "ODE", ligand: ""});
    const rOct = record("S2", {solvents: ["octadecene"], solvent: "octadecene", ligand: "", material_amounts: [{name: "octadecene", amount: 10, unit: "mL"}]});
    const rOa = record("S3", {solvents: ["oleicacide", "1-octadecene"], solvent: "oleicacide + 1-octadecene", ligand: "", material_amounts: [{name: "oleicacide", amount: 2, unit: "mmol"}]});
    const rAlkane = record("S4", {solvents: ["octadecane"], solvent: "octadecane", ligand: ""});
    const rDup = record("S5", {solvents: ["ODE", "octadecene"], solvent: "ODE + octadecene", ligand: "", material_amounts: [{name: "octadecene", amount: 5, unit: "mL"}]});
    const pool = [rOde, rOct, rOa, rAlkane, rDup];

    assert.deepEqual(filterRecords(pool, {solvent: "ODE"}).map(r => r.id), ["S1", "S2", "S3", "S5"]);
    assert.deepEqual(filterRecords(pool, {solvent: "octadecene"}).map(r => r.id), ["S1", "S2", "S3", "S5"]);
    assert.deepEqual(filterRecords(pool, {solvent: "octadecane"}).map(r => r.id), ["S4"]);
    assert.deepEqual(filterRecords(pool, {condition: {field: "solvent", value: "OA"}}).map(r => r.id), ["S3"]);
    assert.deepEqual(filterRecords(pool, {query: "oleic acid"}).map(r => r.id), ["S3"]);
    assert.deepEqual(filterRecords(pool, {query: "1-octadecene"}).map(r => r.id), ["S1", "S2", "S3", "S5"]);

    assert.equal(materialSummary(rOct), "ODE (10 mL)");
    assert.equal(materialSummary(rOa), "OA (2 mmol) + ODE");
    assert.equal(materialSummary(rDup), "ODE (5 mL)");
    assert.equal(comparisonRows([rOct, rOa]).find(row => row.label === "溶剂 / 配体").values[0], "ODE (10 mL)");
    assert.ok(compareConditionValues("ODE", "OA", "zh-CN", "solvent") < 0, "Solvent alias order respected");
  } finally {
    configureCatalog(localCatalog);
  }
}
console.log("Passed: solvent alias canonicalization, filtering, search, amounts and chemical separation.");
