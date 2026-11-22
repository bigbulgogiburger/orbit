import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { runInNewContext } from "node:vm";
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
      annotated: 'warning: [details] {"name":"orbit_sid","value":"annotated-fixture"} end',
      nested: 'error: {"message":"details: [\\\"Set-Cookie\\\",\\\"nested-fixture\\\"]"}',
      unstructured: "처리 중 orbit_sid received a value resembling loose-fixture here\n다음 줄",
      metrics: [{ name: "LayoutCount", value: 42 }],
    },
  };
  const output = redact(diagnostic);
  const encoded = JSON.stringify(output);
  for (const secret of ["synthetic-session", "abc", "synthetic-cookie", "a/b", "@!", "tuple-fixture", "two words", "login-fixture", "synthetic-encoded-cookie", "annotated-fixture", "nested-fixture", "loose-fixture"]) {
    assert.ok(!encoded.includes(secret), `fixture escaped redaction: ${secret}`);
  }
  assert.deepEqual(output.result.cookies[0], { name: "orbit_sid_18100", value: "<가림>", httpOnly: true });
  assert.deepEqual(output.result.metrics, diagnostic.result.metrics);
  assert.deepEqual(output.result.headerEntries, [["Set-Cookie", "<가림>"], ["Content-Type", "text/plain"]]);
  assert.match(output.result.headersText, /Content-Type: text\/plain/);
  assert.deepEqual(JSON.parse(output.result.encoded), { name: "preference", value: "<가림>" });
  assert.equal(output.result.annotated, 'warning: [details] {"name":"orbit_sid","value":"<가림>"} end');
  assert.equal(output.result.unstructured, "<가림>\n다음 줄");
  assert.equal(redact("  {\"ok\":true}  "), "  {\"ok\":true}  ");
});

test("RVE benchmark masks records in unfinished and non-JSON diagnostic wrappers", async () => {
  const { redact } = await import(moduleUrl("redact"));
  for (const [inside, secret] of [
    ['[info {"name":"preference","value":"wrapped-fixture"}]', "wrapped-fixture"],
    ['packet ({ "name":"preference","value":"paren-fixture" }, tail)', "paren-fixture"],
    ['[not closed {"name":"preference","value":"unclosed-fixture"}', "unclosed-fixture"],
    ['{error: {"name":"preference","value":"nested-fixture"}, {"session":"session info","value":"second-fixture"}}', "second-fixture"],
    ['field {"name":<cookie lookup>, "value":"loose-fixture"}', "loose-fixture"],
    ['result { "name": <entry>,\n"value":"multi-line-fixture" }', "multi-line-fixture"],
    ['record [info {"name":"preference","value":1234567}]', "1234567"],
  ]) {
    assert.ok(!redact(inside).includes(secret));
  }
  assert.deepEqual(redact({ name: "LayoutCount", value: 42 }), { name: "LayoutCount", value: 42 });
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
  const a11yByKey = {
    clean: { ok: true, tabComplete: true, tabTrapped: false, tabTargets: 2, tabStops: 2, tabStopsWithRing: 2, unlabeled: 0, buttonsNoName: 0 },
    invalid: {},
    interrupted: { ok: true, tabComplete: false, tabStops: 2, tabStopsWithRing: 2 },
    violation: { ok: true, tabComplete: false, tabStops: 2, tabStopsWithRing: 1 },
    legacy: { tabStops: 2, tabStopsWithRing: 2 },
    priorWalk: { tabComplete: true, tabTrapped: false, tabStops: 2, tabStopsWithRing: 2 },
  };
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
  assert.equal(byKey.interrupted.auto["8.3"], null);
  assert.equal(byKey.violation.auto["8.3"], false);
  assert.equal(byKey.legacy.auto["8.3"], null);
  assert.equal(byKey.priorWalk.auto["8.3"], null);
});

test("benchmark focus samples preserve violations and mark interrupted walks incomplete", async () => {
  const { scanFocus } = await import(moduleUrl("a11y-scan"));
  const ok = (out = "") => ({ ok: true, out });
  const failed = { ok: false, out: JSON.stringify({ ring: true }) };
  const fake = (replies: unknown[]) => (...args: string[]) => {
    assert.ok(replies.length, `unexpected command ${args[0]}`);
    return replies.shift();
  };
  const none = ok('{"none":true}');
  const ring = ok('{"id":1,"ring":true}');
  const twoTargets = ok('{"tabTargets":[1,2]}');
  const oneTarget = ok('{"tabTargets":[1]}');
  assert.deepEqual(scanFocus(fake([twoTargets, none, ok(), ring, failed]), 2),
    { tabComplete: false, tabTrapped: false, tabTargets: 2, tabStops: 1, tabStopsWithRing: 1 });
  assert.deepEqual(scanFocus(fake([twoTargets, none, ok(), ok('{"id":1,"ring":false}'), ok(), failed]), 2),
    { tabComplete: false, tabTrapped: false, tabTargets: 2, tabStops: 1, tabStopsWithRing: 0 });
  assert.deepEqual(scanFocus(fake([oneTarget, ok('{"id":2,"ring":true}'), ok(), none, ok(), ring, ok(), none, ok(), ring, oneTarget]), 4),
    { tabComplete: true, tabTrapped: false, tabTargets: 1, tabStops: 1, tabStopsWithRing: 1 });
});

test("RVE benchmark checks element identity and preserves a confirmed focus trap", async () => {
  const { scanFocus } = await import(moduleUrl("a11y-scan"));
  const { collectEvidence } = await import(moduleUrl("score-evidence"));
  const walk = (samples: unknown[]) => {
    let step = 0;
    return scanFocus((command: string, source: string) => {
      if (command === "press") { step++; return { ok: true }; }
      return { ok: true, out: JSON.stringify(source.includes("tabTargets") ? { tabTargets: [1, 2] } : samples[step]) };
    }, samples.length - 1);
  };
  const first = { id: 1, ring: true };
  const second = { id: 2, ring: true };
  const wrapped = walk([{ none: true }, first, second, first]);
  assert.equal(wrapped.tabStops, 2);
  assert.equal(wrapped.tabComplete, true);
  const trapped = walk([{ none: true }, first, first, second]);
  assert.equal(trapped.tabTrapped, true);
  assert.equal(trapped.tabStops, 1);
  assert.equal(walk([first, first]).tabStops, 0);
  const uncertain = walk([{ none: true }, { ring: true }]);
  assert.equal(uncertain.tabComplete, false);
  const { rows } = collectEvidence({}, {}, {}, { wrapped, trapped, uncertain });
  const result = Object.fromEntries(rows.map((row: { key: string; auto: Record<string, unknown> }) => [row.key, row.auto["8.3"]]));
  assert.deepEqual(result, { wrapped: true, trapped: false, uncertain: null });
});

test("RVF benchmark compares one-, two- and three-element cycles with the screen inventory", async () => {
  const { scanFocus } = await import(moduleUrl("a11y-scan"));
  const { collectEvidence } = await import(moduleUrl("score-evidence"));
  const walk = (ids: number[], targets: number[] | null, finalTargets = targets) => {
    let step = 0;
    return scanFocus((command: string, source: string) => {
      if (command === "press") { step++; return { ok: true }; }
      const id = ids[step];
      const sample = source.includes("tabTargets") ? { tabTargets: step === 0 ? targets : finalTargets }
        : id === 0 ? { none: true } : { id, ring: true };
      return { ok: true, out: JSON.stringify(sample) };
    }, ids.length - 1);
  };
  const walks = {
    one: walk([0, 1, 1], [1, 2]),
    two: walk([0, 1, 2, 1], [1, 2, 3]),
    three: walk([0, 1, 2, 3, 1], [1, 2, 3, 4]),
    complete: walk([0, 1, 2, 3, 0, 1], [1, 2, 3]),
    single: walk([1, 1], [1]),
    unknown: walk([0, 1, 2, 1], null),
    budget: walk([0, 1, 2], [1, 2, 3]),
    changed: walk([0, 1, 2, 1], [1, 2, 3], [1, 2, 4]),
    unexpected: walk([0, 1, 2, 1], [1, 3]),
  };
  assert.deepEqual([walks.one.tabTrapped, walks.two.tabTrapped, walks.three.tabTrapped], [true, true, true]);
  assert.deepEqual([walks.one.tabStops, walks.two.tabStops, walks.three.tabStops], [1, 2, 3]);
  assert.equal(walks.complete.tabComplete, true);
  assert.equal(walks.unknown.tabComplete, false);
  assert.equal(walks.budget.tabComplete, false);
  assert.equal(walks.changed.tabTargets, null);
  assert.equal(walks.unexpected.tabTargets, null);
  const { rows } = collectEvidence({}, {}, {}, walks);
  assert.deepEqual(Object.fromEntries(rows.map((row: { key: string; auto: Record<string, unknown> }) => [row.key, row.auto["8.3"]])),
    { one: false, two: false, three: false, complete: true, single: true, unknown: null, budget: null, changed: null, unexpected: null });
});

test("FX8 benchmark default focus budget covers 20 stops and preserves confirmed traps", async () => {
  const { scanFocus } = await import(moduleUrl("a11y-scan"));
  const { collectEvidence } = await import(moduleUrl("score-evidence"));
  const walk = (targets: number[] | null, stops: number[], missingRing?: number) => {
    let step = 0;
    return scanFocus((command: string, source: string) => {
      if (command === "press") { step++; return { ok: true }; }
      if (source.includes("tabTargets")) return { ok: true, out: JSON.stringify({ tabTargets: targets }) };
      const id = stops[step];
      assert.notEqual(id, undefined, `unexpected Tab at ${step}`);
      return { ok: true, out: JSON.stringify(id === 0 ? { none: true } : { id, ring: id !== missingRing }) };
    });
  };
  const targets = Array.from({ length: 20 }, (_, index) => index + 1);
  const fullCycle = [0, ...targets, 0, 1];
  const largeTargets = Array.from({ length: 513 }, (_, index) => index + 1);
  const complete = walk(targets, fullCycle);
  const hiddenRing = walk(targets, fullCycle, 19);
  const trapped = walk(targets, [0, 1, 2, 1]);
  const unknown = walk(null, [0, 1, 2, 1]);
  const capped = walk(largeTargets, [0, ...largeTargets.slice(0, 512)]);
  const capTargets = largeTargets.slice(0, 512);
  const cappedAtLastStop = walk(capTargets, [0, ...capTargets]);
  assert.deepEqual(complete, { tabComplete: true, tabTrapped: false, tabTargets: 20, tabStops: 20, tabStopsWithRing: 20 });
  assert.equal(hiddenRing.tabStopsWithRing, 19);
  assert.equal(trapped.tabTrapped, true);
  assert.equal(trapped.tabStops, 2);
  assert.equal(unknown.tabTargets, null);
  assert.equal(capped.tabStops, 512);
  assert.deepEqual(cappedAtLastStop, { tabComplete: false, tabTrapped: false, tabTargets: 512, tabStops: 512, tabStopsWithRing: 512 });
  const { rows } = collectEvidence({}, {}, {}, { complete, hiddenRing, trapped, unknown, capped, cappedAtLastStop });
  assert.deepEqual(Object.fromEntries(rows.map((row: { key: string; auto: Record<string, unknown> }) => [row.key, row.auto["8.3"]])),
    { complete: true, hiddenRing: false, trapped: false, unknown: null, capped: null, cappedAtLastStop: null });
});

test("RVF benchmark browser expressions share focus identities and exclude unavailable controls", async () => {
  const { scanFocus } = await import(moduleUrl("a11y-scan"));
  function button({ disabled = false, inert = false, hidden = false, tabIndex = 0 } = {}) {
    return {
      localName: "button", tagName: "BUTTON", tabIndex,
      closest: (selector: string) => selector === "[inert]" && inert,
      matches: (selector: string) => selector.startsWith(":disabled") ? disabled : selector.includes("button"),
      getClientRects: () => hidden ? [] : [{}],
      hasAttribute: (attribute: string) => attribute === "tabindex" && tabIndex !== 0,
    };
  }
  const first = button();
  const second = button();
  const unreachable = button();
  const hidden = button({ hidden: true });
  const unavailable = [button({ disabled: true }), button({ inert: true }), hidden, button({ tabIndex: -1 })];
  const style = { visibility: "visible", outlineStyle: "solid", outlineWidth: "2px", boxShadow: "none" };
  const walk = (extra: ReturnType<typeof button>[]) => {
    let step = 0;
    const stops = [null, first, second, first];
    const document = {
      activeElement: stops[0], hasFocus: () => true, querySelector: () => null,
      querySelectorAll: () => [...unavailable, first, second, ...extra],
    };
    const window = {};
    return scanFocus((command: string, source: string) => {
      if (command === "press") { document.activeElement = stops[++step]!; return { ok: true }; }
      return { ok: true, out: JSON.stringify(runInNewContext(source, { document, window, getComputedStyle: () => style })) };
    }, stops.length - 1);
  };
  assert.deepEqual(walk([]), { tabComplete: true, tabTrapped: false, tabTargets: 2, tabStops: 2, tabStopsWithRing: 2 });
  assert.deepEqual(walk([unreachable]), { tabComplete: false, tabTrapped: true, tabTargets: 3, tabStops: 2, tabStopsWithRing: 2 });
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
  assert.deepEqual(rows[0].unmeasured, ["7.3", "8.1", "8.2", "8.3", "8.4", "9.1", "9.3", "9.4"]);
  assert.deepEqual(rows[0].fails, ["7.4"]);
  assert.equal(rows[0].score[7], 2);
  assert.equal(rows[1].mean, null);
  assert.equal(rows[2].score[7], 1.3);
  assert.deepEqual(rows[2].fails, ["7.1", "7.4"]);
  const table = formatScoreTable(rows);
  assert.match(table, /못 잼 7\.3, 8\.1/);
  assert.match(table, /근거 없음.*못 잼/);
  assert.match(table.split("\n").at(-1), /2\.83$/);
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

test("benchmark browser proxy applies one HTTP policy to every request", async (t) => {
  const { browserProxyArgs, startBrowserProxy } = await import(moduleUrl("browser-proxy"));
  let hit = 0;
  const origin = http.createServer((req, res) => {
    hit++;
    assert.equal(req.headers.host, `localhost:${(origin.address() as AddressInfo).port}`);
    assert.equal(req.headers["proxy-authorization"], undefined);
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "https://example.invalid/" }).end();
    } else {
      res.writeHead(200, { "content-type": "text/plain" }).end("fixture");
    }
  });
  await new Promise<void>((resolve) => origin.listen(0, "127.0.0.1", resolve));
  t.after(() => { origin.close(); });
  const broker = (origin.address() as AddressInfo).port;
  const proxy = await startBrowserProxy({ broker, daemonStart: 18100, daemonEnd: 18102 });
  t.after(proxy.close);
  assert.deepEqual(browserProxyArgs(proxy.port).slice(0, 2), [
    `--proxy-server=http://127.0.0.1:${proxy.port}`, "--proxy-bypass-list=<-loopback>",
  ]);
  const request = (method: string, path: string) => new Promise<{ status: number | undefined; location?: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: proxy.port, path, method, headers: { "Proxy-Authorization": "Basic fixture" } }, (res) => {
      res.resume();
      resolve({ status: res.statusCode, location: res.headers.location });
    });
    req.on("connect", (res, socket) => { socket.destroy(); resolve({ status: res.statusCode }); });
    req.on("error", reject);
    req.end();
  });
  assert.equal((await request("GET", `http://localhost:${broker}/style.css`)).status, 200);
  assert.deepEqual(await request("GET", `http://localhost:${broker}/redirect`), { status: 302, location: "https://example.invalid/" });
  assert.equal((await request("GET", "https://example.invalid/")).status, 403);
  assert.equal((await request("GET", `http://127.0.0.1:${proxy.port}/popup`)).status, 403);
  assert.equal((await request("CONNECT", "example.invalid:443")).status, 403);
  assert.equal(hit, 2);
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
  const success = fromPage({ idle: 0, busyEnd: 112.5, textAt: 0 });
  assert.equal(success.ok, true);
  assert.equal(success.idleMs, 0);
  const failed = [
    timedOut,
    fromPage({}),
    fromPage({ idle: 1, textAt: null }),
    fromPage({ error: "no element" }),
    fromPage(null),
    actionMeasurement({ ok: true, out: "not JSON", err: "" }),
    actionMeasurement({ ok: false, out: '{"idle":1}', err: "driver refused" }),
  ];
  assert.equal([success, ...failed].filter((row) => !row.ok).length, failed.length);
});

test("RVE benchmark requires a verified deployment result, independent of card receipt", async () => {
  const { actionMeasurement, deploymentStatus, measureClick } = await import(moduleUrl("perf-action-result"));
  const response = (deployment: unknown) => ({ ok: true, out: JSON.stringify({ idle: 12, textAt: 7, deployment }) });
  assert.equal(actionMeasurement(response(undefined), true).ok, false);
  for (const label of ["적용됨", "보류", "결과 모름", "실패", "빌드 성공 · 앱 확인 대기", "빌드 성공 · 앱 확인 못 함"]) {
    assert.equal(actionMeasurement(response(deploymentStatus([label])), true).ok, false);
  }
  for (const label of ["빌드 성공 · 앱 자료 확인", "빌드 성공 · 앱은 확인 안 함"]) {
    assert.equal(actionMeasurement(response(deploymentStatus([label])), true).ok, true);
    assert.equal(actionMeasurement(response(deploymentStatus([label, "결과 모름"])), true).ok, false);
  }
  async function clicked(outcome: string, visible = true, move = false) {
    let now = 0;
    const body = { innerText: "" };
    const location = { hash: "#/approvals/deploy-fixture" };
    let clicks = 0;
    const sample = await runInNewContext(`(${measureClick})("1", "배포 성공 상태", ${deploymentStatus})`, {
      document: {
        body,
        querySelector: (selector: string) => selector.startsWith("[data-uat-ref") ? { click() {
          clicks++;
          body.innerText = "적용됨";
          if (move) location.hash = "#/approvals/another";
        } } : null,
        querySelectorAll: (selector: string) => {
          assert.equal(selector, "main [role=status] span");
          return clicks ? [{ innerText: outcome, getClientRects: () => visible ? [1] : [] }] : [];
        },
      },
      window: { location, __uat: { quiet: () => ({ inflight: 0, since: 500, lastMut: 10 }) } },
      performance: { now: () => now },
      setTimeout: (fn: () => void) => { now += 900; fn(); },
    });
    assert.equal(clicks, 1);
    return actionMeasurement({ ok: true, out: JSON.stringify(sample) }, true);
  }
  assert.equal((await clicked("보류")).ok, false);
  assert.equal((await clicked("빌드 성공 · 앱 자료 확인", false)).ok, false);
  assert.equal((await clicked("빌드 성공 · 앱 자료 확인", true, true)).ok, false);
  assert.equal((await clicked("빌드 성공 · 앱 자료 확인")).ok, true);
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
