import assert from "node:assert/strict";
import test from "node:test";
import { checkTemplate, fillSlots, parseOutput, templateHash } from "../../src/observe/template.ts";
import type { TemplateSpec } from "../../src/observe/types.ts";

const spec = (): TemplateSpec => ({ cli: "aws", program: { exe: "aws.exe", prefix: [] }, args: ["logs", "filter-log-events", "--start-time", { slot: "start" }, "--filter-pattern", { slot: "filter" }], slots: { start: { format: "epoch-ms" }, filter: { max: 20, fallback: "ERROR" } }, parse: { mode: "json", items: "events", time: "at", timeFormat: "iso", message: "text", next: "nextToken" }, env: [] });
test("D2 fixed read verb and deterministic canonical hash", () => {
  const s = spec(); assert.equal(checkTemplate(s).ok, true);
  assert.equal(templateHash(s), templateHash(Object.fromEntries(Object.entries(s).reverse()) as TemplateSpec));
});
test("D2 unknown and write verbs stay closed", () => {
  for (const verb of ["delete-log-group", "put-log-events", "unknown"]) { const s = spec(); s.args[1] = verb; assert.equal(checkTemplate(s).ok, false); }
});
test("D2 cmd and bat entrypoints are refused", () => {
  for (const exe of ["az.cmd", "aws.bat", "C:\\CLI\\gcloud.CMD"]) { const s = spec(); s.program.exe = exe; assert.equal(checkTemplate(s).ok, false); }
});
test("D2 isolated Python pins only known Azure and GCP entrypoints", () => {
  const s = spec(); s.cli = "az"; s.args = ["monitor", "log-analytics", "query"]; s.slots = {}; s.program = { exe: "python.exe", prefix: ["-m", "azure.cli"] };
  assert.equal(checkTemplate(s).ok, false); s.program.prefix.unshift("-I"); assert.equal(checkTemplate(s).ok, true);
  s.program.prefix = ["-I", "-c", "print(1)"]; assert.equal(checkTemplate(s).ok, false);
  s.cli = "gcloud"; s.args = ["logging", "read"]; s.program.prefix = ["-I", "C:\\sdk\\lib\\gcloud.py"]; assert.equal(checkTemplate(s).ok, true);
});
test("D2 endpoint, debug, file and arbitrary executable tokens are refused", () => {
  for (const arg of ["--debug", "--endpoint-url=x", "--output-file", "@secret.json", "file://secret", "--cli-input-json", "--flag"]) { const s = spec(); s.args.push(arg); assert.equal(checkTemplate(s).ok, false, arg); }
  const s = spec(); s.program = { exe: "node.exe", prefix: ["-e", "bad"] }; assert.equal(checkTemplate(s).ok, false);
});
test("D2 slot is only a long-option value", () => {
  const s = spec(); s.args = ["logs", { slot: "filter" }]; assert.equal(checkTemplate(s).ok, false);
});
test("D2 a slot may only narrow or window the fixed read, never choose what is read", () => {
  // A diagnosis brain fills the filter slot. Behind a target option it would pick the log group, project or whole query.
  for (const flag of ["--log-group-name", "--log-stream-names", "--region", "--limit"]) {
    const s = spec(); s.args = ["logs", "filter-log-events", "--start-time", { slot: "start" }, flag, { slot: "filter" }]; assert.equal(checkTemplate(s).ok, false, flag);
  }
  const t = spec(); t.args = ["logs", "filter-log-events", "--log-group-name", { slot: "start" }, "--filter-pattern", { slot: "filter" }]; assert.equal(checkTemplate(t).ok, false, "time slot behind a target option");
  const az = spec(); az.cli = "az"; az.program = { exe: "python.exe", prefix: ["-I", "-m", "azure.cli"] };
  az.args = ["monitor", "log-analytics", "query", "--workspace", "w", "--analytics-query", { slot: "filter" }]; az.slots = { filter: { max: 20, fallback: "AppTraces" } };
  assert.equal(checkTemplate(az).ok, false, "brain-chosen KQL query");
  const gc = spec(); gc.cli = "gcloud"; gc.program = { exe: "python.exe", prefix: ["-I", "C:\\sdk\\lib\\gcloud.py"] };
  gc.args = ["logging", "read", "logName=projects/p/logs/app", "--project", { slot: "filter" }]; gc.slots = { filter: { max: 20, fallback: "p" } };
  assert.equal(checkTemplate(gc).ok, false, "brain-chosen project");
  gc.args = ["logging", "read", "logName=projects/p/logs/app", "--project", "p", "--filter", { slot: "filter" }]; assert.equal(checkTemplate(gc).ok, false, "logging read has no --filter; LOG_FILTER is positional");
  gc.args = ["logging", "read", "logName=projects/p/logs/app", "--project", "p"]; gc.slots = {}; assert.equal(checkTemplate(gc).ok, true, "fixed positional filter");
});
test("D2 leading dash filter is HOLD (D6 mutation target)", () => {
  assert.throws(() => fillSlots(spec(), { start: 1000, filter: "--debug" }), /칸 값 거절/);
});
test("D2 filter size, control and character limits are HOLD", () => {
  for (const filter of ["x".repeat(21), "ERROR\nnext", "bad;command", "bad`command"]) assert.throws(() => fillSlots(spec(), { start: 1000, filter }), /칸 값 거절/);
});
test("D2 times are rewritten by Orbit in each pinned format", () => {
  const s = spec(); assert.equal(fillSlots(s, { start: "2026-01-01T00:00:00Z" })[3], "1767225600000");
  s.slots.start!.format = "epoch-s"; assert.equal(fillSlots(s, { start: 1234 })[3], "1");
  s.slots.start!.format = "iso"; assert.equal(fillSlots(s, { start: 1000 })[3], "1970-01-01T00:00:01.000Z");
  for (const start of ["--debug", "x", -1, Infinity]) assert.throws(() => fillSlots(s, { start }), /칸 값 거절/);
});
test("D2 JSON numeric paths and deterministic ids", () => {
  const s = spec(); s.parse = { mode: "json", items: "tables.0.rows", time: "0", timeFormat: "epoch-s", message: "1" };
  const output = parseOutput(s, JSON.stringify({ tables: [{ rows: [[1, "ERROR x"]] }] }));
  assert.equal(output[0]!.at, "1970-01-01T00:00:01.000Z"); assert.equal(output[0]!.id.length, 64);
});
test("D2 parse failures cannot become empty success", () => {
  for (const raw of ["invalid", "{}", '{"events":{}}', '{"events":[{"at":"bad","text":"ERROR"}]}', '{"events":[{"at":"2026-01-01T00:00:00Z"}]}']) assert.throws(() => parseOutput(spec(), raw), /못 읽음/);
});
test("D2 lines and event limits are bounded", () => {
  const s = spec(); s.parse = { mode: "lines" }; assert.equal(parseOutput(s, "a\nb\n").length, 2);
  assert.throws(() => parseOutput(s, "a\n".repeat(1001)), /못 읽음/);
});
test("D2 NCP and NHN unknown verbs remain empty; credential env is exact", () => {
  for (const cli of ["ncloud", "nhncloud"] as const) { const s = spec(); s.cli = cli; s.program.exe = cli + ".exe"; assert.equal(checkTemplate(s).ok, false); }
  for (const name of ["GH_TOKEN", "ORBIT_SESSION", "OPENAI_API_KEY", "AWS_CONFIG_FILE"]) { const s = spec(); s.env = [{ name, field: "secret-key" }]; assert.equal(checkTemplate(s).ok, false); }
});

test("fix1 file and URL values are refused in dynamic slots, fallback and static args", () => {
  for (const value of ["file:///private", "FiLeB://private", "http://private", " HTTPS://private", "  @private", "@private"]) {
    const s = spec(); s.slots.filter!.max = 256;
    assert.throws(() => fillSlots(s, { start: 1000, filter: value }), /칸 값 거절/, value);
    s.slots.filter!.fallback = value; assert.equal(checkTemplate(s).ok, false, value);
    s.slots.filter!.fallback = "ERROR"; s.args.push("--log-group-name", value);
    assert.equal(checkTemplate(s).ok, false, value);
  }
});
test("fix1 malformed internal types fail the initial shape check", () => {
  for (const edit of [
    { program: {} }, { program: { exe: 1, prefix: [] } }, { program: { exe: "aws.exe", prefix: [null] } },
    { args: ["logs", null] }, { args: [{ slot: 1 }] }, { args: [{ slot: ["filter"] }] }, { slots: { filter: {} } },
    { parse: { mode: "json" } }, { env: [{ name: 1, field: "secret-key" }] },
  ]) {
    const result = checkTemplate({ ...spec(), ...edit });
    assert.equal(result.ok, false); assert.equal(result.items[0]!.rule, "shape", JSON.stringify(edit));
  }
});
test("fix1 AWS requires the matching next path and binds it to the hash", () => {
  const s = spec(); const without = structuredClone(s);
  if (without.parse.mode === "json") delete without.parse.next;
  assert.equal(checkTemplate(without).ok, false);
  assert.notEqual(templateHash(s), templateHash(without));
  s.parse = { ...s.parse, mode: "json", next: "nextForwardToken" } as TemplateSpec["parse"];
  assert.equal(checkTemplate(s).ok, false);
  s.args[1] = "get-log-events"; assert.equal(checkTemplate(s).ok, false);
  s.args.push("--start-from-head"); assert.equal(checkTemplate(s).ok, true);
  s.parse = { mode: "lines" }; assert.equal(checkTemplate(s).ok, false);
});
test("fix1 next page is HOLD even for empty events and unsafe next paths are refused", () => {
  const s = spec();
  for (const nextToken of ["more", 1, {}, []]) assert.throws(() => parseOutput(s, JSON.stringify({ events: [], nextToken })), /못 읽음/);
  for (const next of ["__proto__.next", "constructor", "events[0]", ""]) {
    const bad = { ...s, parse: { ...s.parse, next } }; assert.equal(checkTemplate(bad).ok, false, next);
  }
});
test("fix1 optional nested next path works for other CLIs and missing/empty means complete", () => {
  const s = spec(); s.cli = "gcloud"; s.program.exe = "gcloud.exe";
  s.args = ["logging", "read"]; s.slots = {};
  s.parse = { mode: "json", items: "events", time: "at", timeFormat: "iso", message: "text", next: "page.next" };
  assert.equal(checkTemplate(s).ok, true);
  for (const page of [{}, { next: null }, { next: "" }]) assert.deepEqual(parseOutput(s, JSON.stringify({ events: [], page })), []);
  assert.throws(() => parseOutput(s, JSON.stringify({ events: [], page: { next: "more" } })), /남은 페이지/);
});
test("D2 reject: network (UNC) and device paths are refused for the executable and the python entry (Codex delta9)", () => {
  for (const exe of ["\\\\attacker.invalid\\share\\aws.exe", "//attacker.invalid/share/aws.exe", "\\/attacker.invalid/share/aws.exe", "\\\\?\\UNC\\attacker.invalid\\share\\aws.exe"]) {
    const s = spec(); s.program.exe = exe; const c = checkTemplate(s);
    assert.equal(c.ok, false, exe); assert.match(c.items.find(i => i.rule === "program")!.reason, /UNC/);
  }
  const gc = spec(); gc.cli = "gcloud"; gc.args = ["logging", "read"]; gc.program = { exe: "python.exe", prefix: ["-I", "\\\\attacker.invalid\\share\\lib\\gcloud.py"] };
  assert.equal(checkTemplate(gc).ok, false);
  const local = spec(); local.program.exe = process.platform === "win32" ? "C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe" : "/usr/local/bin/aws"; assert.equal(checkTemplate(local).ok, true, "a local absolute path still passes");
});
