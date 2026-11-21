import assert from "node:assert/strict";
import test from "node:test";

const moduleUrl = (name: string) => new URL(`../../e2e/bench/bin/${name}.mjs`, import.meta.url).href;

test("benchmark diagnostic output masks nested cookies, headers and login links", async () => {
  const { redact } = await import(moduleUrl("redact"));
  const diagnostic = {
    ok: true,
    result: {
      cookies: [
        { name: "orbit_sid_18100", value: "synthetic-session", httpOnly: true },
        { name: "preference", value: "abc" },
      ],
      headers: { "SET-COOKIE": ["another=synthetic-cookie"], Cookie: "preference=abc", "X-CSRF-Token": "a/b" },
      headerPairs: [{ name: "x-orbit-csrf", value: "@!" }],
      headerEntries: [["Set-Cookie", "preference=tuple-fixture"], ["Content-Type", "text/plain"]],
      headersText: 'Set-Cookie: another="two words"; HttpOnly\r\nCookie: preference=abc\r\nX-Orbit-CSRF: @!\r\nContent-Type: text/plain',
      loginUrl: "http://localhost:18100/login?t=login-fixture",
      encoded: JSON.stringify({ name: "preference", value: "synthetic-encoded-cookie" }),
      metrics: [{ name: "LayoutCount", value: 42 }],
    },
  };
  const output = redact(diagnostic);
  const encoded = JSON.stringify(output);
  for (const secret of ["synthetic-session", "abc", "synthetic-cookie", "a/b", "@!", "tuple-fixture", "two words", "login-fixture", "synthetic-encoded-cookie"]) {
    assert.ok(!encoded.includes(secret), `fixture escaped redaction: ${secret}`);
  }
  assert.deepEqual(output.result.cookies[0], { name: "orbit_sid_18100", value: "<가림>", httpOnly: true });
  assert.deepEqual(output.result.metrics, diagnostic.result.metrics);
  assert.deepEqual(output.result.headerEntries, [["Set-Cookie", "<가림>"], ["Content-Type", "text/plain"]]);
  assert.match(output.result.headersText, /Content-Type: text\/plain/);
  assert.deepEqual(JSON.parse(output.result.encoded), { name: "preference", value: "<가림>" });
  assert.equal(redact("  {\"ok\":true}  "), "  {\"ok\":true}  ");
});

test("benchmark score evidence distinguishes missing inputs from clean scans", async () => {
  const { collectEvidence } = await import(moduleUrl("score-evidence"));
  const desktop = { lowContrast: [], tinyCount: 0, tiny: [], fontSizes: {} };
  const narrow = { overflowX: false, truncated: [], overlaps: [], smallTargets: [] };
  const cleanScans = { "1280-light": desktop, "1280-dark": desktop, "360-light": narrow, "360-dark": narrow };
  const reduced = { "1280-light": desktop, "360-dark": narrow };
  const scanFiles = { partial: { scans: reduced }, clean: { scans: cleanScans }, invalid: { scans: { "360-light": {} } } };
  const textByKey = { clean: "화면 제목", invalid: " \n", lintless: "화면 제목" };
  const lintByKey = { clean: {}, invalid: {} };
  const a11yByKey = { clean: { tabStops: 2, tabStopsWithRing: 2, unlabeled: 0, buttonsNoName: 0 }, invalid: {} };
  const { rows } = collectEvidence(scanFiles, textByKey, lintByKey, a11yByKey);
  const byKey = Object.fromEntries(rows.map((row: { key: string }) => [row.key, row]));
  const checks = (key: string, ids: string[]) => ids.map((id) => byKey[key].auto[id]);
  assert.deepEqual(checks("partial", ["7.3", "7.4", "8.1", "8.2", "9.1", "9.3", "9.4"]), [null, null, null, true, null, null, null]);
  assert.deepEqual(checks("invalid", ["7.3", "7.4", "8.3", "8.4", "9.1", "9.3", "9.4"]), Array(7).fill(null));
  assert.deepEqual(checks("lintless", ["7.3", "7.4", "8.1"]), [true, null, null]);
  assert.ok(Object.values(byKey.clean.auto).every((value) => value === true));
  assert.equal(byKey.partial.repeatedSentences, null);
  assert.equal(byKey.partial.w360.overlaps, null);
  assert.equal(byKey.partial.lint.긴줄표, null);
});

test("benchmark score table displays unknown checks and excludes them from averages", async () => {
  const { scoreRows, formatScoreTable } = await import(moduleUrl("score-table"));
  const evidence = [{ key: "clean", auto: { "7.3": true, "7.4": false, "9.1": true } }, { key: "partial", auto: { "7.3": null, "7.4": false } }];
  const pages = {
    "일부 확인": { keys: ["clean", "partial", "absent"], d1: "1?--", d7: "1-" },
    "근거 없음": { keys: ["absent"] },
    "점검 완료": { keys: ["clean"], d7: "0-" },
  };
  const rows = scoreRows(pages, evidence);
  assert.deepEqual(rows[0].unmeasured, ["7.3", "7.4", "8.1", "8.2", "8.3", "8.4", "9.1", "9.3", "9.4"]);
  assert.deepEqual(rows[0].fails, []);
  assert.equal(rows[0].score[7], 4);
  assert.equal(rows[1].mean, null);
  assert.equal(rows[2].score[7], 1.3);
  assert.deepEqual(rows[2].fails, ["7.1", "7.4"]);
  const table = formatScoreTable(rows);
  assert.match(table, /못 잼 7\.3, 7\.4/);
  assert.match(table, /근거 없음.*못 잼/);
  assert.match(table.split("\n").at(-1), /3\.33$/);
  assert.doesNotMatch(formatScoreTable(scoreRows({ "근거 없음": { keys: ["absent"] } })), /NaN/);
});

test("benchmark navigation allows only configured Orbit and login broker addresses", async () => {
  const { documentRequestCommand, navigationUrl } = await import(moduleUrl("navigation"));
  const ports = { broker: 18080, daemonStart: 18100, daemonEnd: 18102, driver: 18081 };
  for (const url of [
    "http://127.0.0.1:18100/#/projects",
    "http://localhost:18102/#/work",
    "http://localhost:18080/login/sample",
  ]) assert.equal(navigationUrl(url, ports), url);
  for (const url of [
    "https://example.invalid:18100/",
    "http://localhost.example.invalid:18100/",
    "http://127.0.0.2:18100/",
    "http://2130706433:18100/",
    "http://localhost:18081/",
    "http://127.0.0.1:18103/",
    "http://localhost/",
    "http://localhost:18100@elsewhere.invalid/",
    "http://user@localhost:18100/",
    "http://[::1]:18100/",
    "https://localhost:18100/",
    "file:///index.html",
    "data:text/plain,sample",
    "about:blank",
    "/#/work",
    undefined,
  ]) {
    assert.throws(() => navigationUrl(url, ports), /127\.0\.0\.1.*localhost.*포트/);
  }
  const broker = documentRequestCommand({ requestId: "broker", request: { url: "http://localhost:18080/login/sample" } }, ports);
  assert.deepEqual(broker, { method: "Fetch.continueRequest", params: { requestId: "broker" } });
  const redirected = documentRequestCommand({ requestId: "redirect", request: { url: "https://example.invalid/" } }, ports);
  assert.equal(redirected.method, "Fetch.failRequest");
  assert.equal(redirected.params.errorReason, "BlockedByClient");
  assert.match(redirected.reason, /설정된 Orbit/);
});

test("benchmark action measurements count timeout and missing completion as failures", async () => {
  const { actionMeasurement } = await import(moduleUrl("perf-action-result"));
  const fromPage = (sample: unknown) => actionMeasurement({ ok: true, out: JSON.stringify(sample), err: "" });
  const timedOut = fromPage({ timeout: true, busyEnd: 17.9, textAt: null, idle: null });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.timeout, true);
  assert.equal(timedOut.idleMs, null);
  assert.equal(timedOut.busyEndMs, 18);
  assert.match(timedOut.error, /26초/);
  const success = fromPage({ idle: 0, busyEnd: 112.5, textAt: null });
  assert.equal(success.ok, true);
  assert.equal(success.idleMs, 0);
  const failed = [
    timedOut,
    fromPage({}),
    fromPage({ error: "no element" }),
    fromPage(null),
    actionMeasurement({ ok: true, out: "not JSON", err: "" }),
    actionMeasurement({ ok: false, out: '{"idle":1}', err: "driver refused" }),
  ];
  assert.equal([success, ...failed].filter((row) => !row.ok).length, failed.length);
});

test("benchmark round refuses a mismatched build before any home is prepared", async () => {
  const { assertHomeBuild, homesToRegister } = await import(moduleUrl("round-build"));
  const fresh = { home: "sample-j1a" };
  const resumed = { home: "sample-j1b" };
  const lanes = [fresh, resumed];
  const registered = { build: "base", port: 18100 };
  const registry = { [resumed.home]: registered };
  assert.deepEqual(homesToRegister(lanes, registry, "base"), [fresh]);
  assert.throws(() => homesToRegister(lanes, registry, "after"), /sample-j1b.*base.*after.*새 회차/);
  assert.equal(assertHomeBuild(resumed.home, registered, "base"), registered);
  assert.throws(() => assertHomeBuild(resumed.home, registered, "after"), /base.*after/);
  assert.deepEqual(registry, { [resumed.home]: { build: "base", port: 18100 } });
});

test("benchmark round verifies that the requested build started the running daemon", async () => {
  const { freshDaemonPid, assertPreparedDaemon } = await import(moduleUrl("round-build"));
  const url = "http://127.0.0.1:18100";
  const spawnResult = { status: 0, stdout: JSON.stringify({ url, pid: 42, login: "/login?t=fixture" }) };
  assert.equal(freshDaemonPid(spawnResult, url), 42);
  assert.equal(freshDaemonPid({ status: 0, stdout: JSON.stringify({ url, pid: 42, already: true }) }, url), null);
  assert.equal(freshDaemonPid(spawnResult, "http://127.0.0.1:18101"), null);
  assert.equal(freshDaemonPid({ ...spawnResult, status: 1 }, url), null);
  assert.equal(freshDaemonPid({ ...spawnResult, stdout: "already running" }, url), null);
  const registration = { build: "after", port: 18100 };
  const status = { running: true, pid: 42, port: 18100 };
  assert.doesNotThrow(() => assertPreparedDaemon("sample", registration, "after", 42, status));
  assert.throws(() => assertPreparedDaemon("sample", { ...registration, build: "base" }, "after", 42, status), /base.*after/);
  for (const wrongStatus of [{ ...status, pid: 43 }, { ...status, running: false }, { ...status, port: 18101 }]) {
    assert.throws(() => assertPreparedDaemon("sample", registration, "after", 42, wrongStatus), /데몬을 확인하지 못했습니다/);
  }
});

test("benchmark CLI capture masks local paths before recording output", async () => {
  const { maskLocalPaths } = await import(moduleUrl("redact"));
  const profile = "Q:/Profiles/Bench Person";
  const workDir = profile + "/Work (test)+";
  const homeDir = workDir + "/homes/example";
  const paths = { workDir, homeDir, profiles: [profile, "/var/cli/profile"] };
  const escaped = JSON.stringify(homeDir.replaceAll("/", "\\"));
  const out = [
    "설정 폴더: " + homeDir,
    "[stderr] " + workDir.toLowerCase().replaceAll("/", "\\") + "\\runs\\cli",
    "사용자 캐시: " + profile + "/.cache",
    "다른 프로필: /var/cli/profile/.config",
    '{"home":' + escaped + '}',
    "별도 폴더: /var/cli/profile-other",
  ].join("\n");
  const captured = maskLocalPaths(out, paths);
  assert.equal(captured, [
    "설정 폴더: <홈 폴더>",
    "[stderr] <작업 폴더>\\runs\\cli",
    "사용자 캐시: <사용자 폴더>/.cache",
    "다른 프로필: <사용자 폴더>/.config",
    '{"home":"<홈 폴더>"}',
    "별도 폴더: /var/cli/profile-other",
  ].join("\n"));
});
