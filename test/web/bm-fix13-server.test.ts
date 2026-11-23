import assert from "node:assert/strict";
import childProcess, { ChildProcess, type SpawnOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import { PassThrough } from "node:stream";
import test, { after, type TestContext } from "node:test";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, addRepo, attachRepo, createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { checkoutWork, createWork, finishCheckout } from "../../src/org/work.ts";
import { toplevel } from "../../src/runner/git.ts";
import { attentionAsync, type ReadCard } from "../../src/web/attention.ts";
import { cardState } from "../../src/web/gitcards.ts";
import { commit, initRepo, policyText } from "../runner/helpers.ts";
import { cleanup, client, clock, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function changesWorld(files: Record<string, string>, before: Record<string, string> = {}) {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const repo = initRepo({ "base.txt": "base\n", ...before });
  const project = createProject(app, { name: "변경" }, "test");
  attachRepo(app, { repoDir: repo.dir, projectId: project.id, actor: "test" });
  const head = commit(repo.dir, files);
  const ws = await serve(app);
  const own = client(ws, await login(app, ws, owner.id));
  const url = `/api/projects/${project.id}/repos/${repo.head}/changes`;
  const query = `?base=${repo.head}&head=${head}`;
  return { app, repo, own, url: url + query, patch: (path: string) => `${url}/patch${query}&path=${encodeURIComponent(path)}` };
}

test("RV1-1: 요약과 개별 patch에서 등록하지 않은 비밀 대입과 개인 키를 가린다", async () => {
  const values = ["fixture-password-value", "fixture-secret-value", "fixture-key-body"];
  const h = await changesWorld({
    "config.txt": ["visible=ordinary", `password=${values[0]}`, `secret: ${values[1]}`,
      "-----BEGIN PRIVATE KEY-----", values[2], "-----END PRIVATE KEY-----", "retained=ordinary", ""].join("\n"),
    "incomplete.txt": "-----BEGIN PRIVATE KEY-----\nfixture-incomplete-key-body\n",
  });
  const summary = await h.own.get(h.url);
  const one = await h.own.get(h.patch("config.txt"));
  assert.equal(summary.status, 200);
  assert.equal(one.status, 200);
  const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
  const inline = files.find((f) => f.path === "config.txt")?.patch?.text;
  const patch = (one.json as { text: string }).text;
  assert.equal(inline, patch);
  for (const value of values) assert.equal(summary.text.includes(value) || one.text.includes(value), false, "테스트 비밀 값이 응답에 남았다");
  assert.match(patch, /password=\[가림\]/);
  assert.match(patch, /secret: \[가림\]/);
  assert.match(patch, /\[가림: 개인 키\]/);
  assert.match(patch, /\+visible=ordinary\n[\s\S]*\+retained=ordinary/);
  const incomplete = files.find((f) => f.path === "incomplete.txt");
  assert.ok(incomplete);
  assert.equal(incomplete.patch, undefined);
  const refused = await h.own.get(h.patch(incomplete.path));
  assert.equal(refused.status, 503);
  assert.equal(summary.text.includes("fixture-incomplete-key-body") || refused.text.includes("fixture-incomplete-key-body"), false);
});

test("ORB-394: both committed blobs protect private-key lines outside diff context", async () => {
  const previous = "old-synthetic-private-line";
  const next = "new-synthetic-private-line";
  const context = "unchanged-synthetic-private-line";
  const key = (line: string) => ["-----BEGIN PRIVATE KEY-----", ...Array<string>(6).fill(context), line,
    ...Array<string>(6).fill(context), "-----END PRIVATE KEY-----", "", ""].join("\n");
  const h = await changesWorld({ "private.txt": key(next), "plain.txt": "public after\n" }, {
    "private.txt": key(previous), "plain.txt": "public before\n",
  });
  const summary = await h.own.get(h.url);
  const sensitive = await h.own.get(h.patch("private.txt"));
  const plain = await h.own.get(h.patch("plain.txt"));
  assert.equal(summary.status, 200);
  assert.equal(sensitive.status, 200);
  assert.equal(plain.status, 200);
  for (const value of [previous, next, context]) {
    assert.equal(summary.text.includes(value), false, "summary must not disclose private lines");
    assert.equal(sensitive.text.includes(value), false, "file patch must not disclose private lines");
  }
  const { files } = summary.json as { files: { path: string; added: number; deleted: number; patch?: { text: string } }[] };
  const privateFile = files.find(f => f.path === "private.txt");
  assert.equal(privateFile?.added, 1);
  assert.equal(privateFile.deleted, 1);
  assert.equal(privateFile.patch?.text, (sensitive.json as { text: string }).text);
  assert.match(privateFile.patch?.text ?? "", /\[가림: 개인 키\]/);
  assert.match(files.find(f => f.path === "plain.txt")?.patch?.text ?? "", /-public before\n\+public after/);
  assert.match((plain.json as { text: string }).text, /-public before\n\+public after/);
});

test("ORB-394: overlapping masking rules withhold the patch safely", async () => {
  const outside = "mask9-qa";
  const marker = "-----BEGIN PRIVATE KEY-----";
  const h = await changesWorld({ "mixed.txt": [outside, marker, "synthetic-key-body", "-----END PRIVATE KEY-----", ""].join("\n") });
  h.app.env.ORBIT_FIX13_TOKEN = `${outside}\n+${marker}`;
  const summary = await h.own.get(h.url);
  assert.equal(summary.status, 200);
  assert.equal(summary.text.includes(outside), false);
  const patch = await h.own.get(h.patch("mixed.txt"));
  assert.equal(patch.status, 503);
  assert.equal(patch.text.includes(outside), false);
});

async function assertMaskedSettings(fixtures: readonly (readonly [string, string, string, string, string?, string?, boolean?])[]) {
  const oldValue = "fixture old continuation";
  const newValue = "fixture new continuation";
  const context = "fixture hidden context";
  const file = (header: string, indent: string, ordinary: string, value: string, close?: string, suffix = "") => [header,
    ...Array<string>(7).fill(`${indent}${context}${suffix}`), `${indent}${value}${suffix}`,
    `${indent}${context}${suffix}`, ...(close === undefined ? [] : [close]), ordinary, ""].join("\n");
  const h = await changesWorld(
    Object.fromEntries(fixtures.map(([path, header, indent, ordinary, close, suffix]) => [path, file(header, indent, ordinary, newValue, close, suffix)])),
    Object.fromEntries(fixtures.map(([path, header, indent, ordinary, close, suffix]) => [path, file(header, indent, ordinary, oldValue, close, suffix)])),
  );
  const summary = await h.own.get(h.url);
  assert.equal(summary.status, 200);
  const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
  for (const [path, header, , ordinary, , , ordinaryVisible = true] of fixtures) {
    const response = await h.own.get(h.patch(path));
    assert.equal(response.status, 200);
    const patch = (response.json as { text: string }).text;
    assert.equal(files.find(f => f.path === path)?.patch?.text, patch);
    assert.ok(!patch.includes(header), "the assignment starts before the displayed context");
    for (const value of [oldValue, newValue, context]) {
      assert.ok(!summary.text.includes(value) && !response.text.includes(value), "no fixture value may appear in either response");
    }
    assert.match(patch, /\[가림[^\]]*\]/);
    assert.equal(patch.includes(ordinary.split("\n")[0]!), ordinaryVisible);
  }
}

test("RVA394-config: diff and both responses mask indented secret block values", async () => {
  await assertMaskedSettings([
    ["settings.yml", `service:\n  - 'api_key': |2-`, "      ", "    display: ordinary"],
    ["folded.yaml", "security_token: >+ # folded", "  ", "display: ordinary"],
    ["settings.conf", "service_password =", "\t", "display = ordinary"],
    ["oauth.yml", "clientSecret: >", "  ", "display: ordinary"],
    ["dotted.conf", "service.password =", "  ", "display: ordinary"],
  ]);
});

test("FX2-config: both responses mask normalized and unrecognized setting blocks", async () => {
  await assertMaskedSettings([
    ["quoted.yml", '"Database Password": |', "  ", "display: ordinary"],
    ["escaped.yml", String.raw`"Cloud.Access\u0020Token": >`, "  ", "display: ordinary"],
    ["ini.conf", "Database - PassWord =", "  ", "display = ordinary"],
    ["ambiguous.yaml", "? [structured, key]\n: |", "  ", "display: ordinary"],
  ]);
});

test("FX2-config: a quoted dotenv value can continue without indentation", async () => {
  await assertMaskedSettings([["settings.env", 'export STORAGE_API_KEY="', "", "DISPLAY=ordinary", '"']]);
});

test("RVE-config: a setting closes only at a proven boundary", async () => {
  await assertMaskedSettings([
    ["basic.toml", 'db.password = """', "", 'display = "ordinary"', '"""'],
    ["literal.toml", "db.password = '''", "", 'display = "ordinary"', "'''"],
    ["continued.properties", "database.password = " + "\\", "", "display=ordinary", "closing line", "\\"],
    ["nested.json", '{\n"database password": [', '"', '"display":"ordinary"\n}', '"closing record"],', '",'],
    ["opaque.settings", "service_password = <<CUSTOM", "", "display ordinary", undefined, undefined, false],
  ]);
});

test("RVE-config: a missing close stays masked through EOF", async () => {
  await assertMaskedSettings([
    ["unfinished.toml", 'database.password = """', "", "same_indent=ordinary", undefined, undefined, false],
    ["unknown.backup", "database.password: |", "", "same_indent: ordinary", undefined, undefined, false],
  ]);
});

test("RVF-config: deeper INI lines stay private after both kinds of value", async () => {
  await assertMaskedSettings([
    ["continued.ini", "[private]\nservice_password = initial \\", "  ", "[public]", "fixture hidden context"],
    ["plain.ini", "[private]\nservice_password = initial", "\t", "display=ordinary"],
  ]);
});

test("RVF-config: the indentation floor also applies across file formats", async () => {
  await assertMaskedSettings([
    ["block.yaml", "service:\n  password: |", "    ", "  display: ordinary"],
    ["quoted.toml", 'service.password = """\n"""', "  ", "[public]", "invalid name = fixture hidden context"],
    ["app.properties", "db.password=initial \\\nfirst part", "  ", "display=ordinary"],
    ["unknown.backup", 'database.password = "\n"', "  ", "unconfirmed ordinary", undefined, undefined, false],
  ]);
});

test("RVF-union: an added indentation range preserves a later format-specific range", async () => {
  await assertMaskedSettings([
    ["overlaid.toml", 'service.password = """\n"""\nbad/name = """', "  ", "[private]", undefined, undefined, false],
  ]);
});

test("FX7-TOML: only a confirmed table outside the secret block restores public settings", async () => {
  const fixtures = [
    { path: "quoted-table.toml", table: '["quoted table"]', closed: true, visible: true },
    { path: "dotted-table.toml", table: String.raw`[ a . "b\u0020\"c" . 'literal#part' ]`, closed: true, visible: true },
    { path: "array-table.toml", table: "\t[[arr]] # a new table", closed: true, visible: true },
    { path: "unfinished-table.toml", table: "[x]", closed: false, visible: false },
    { path: "invalid-table.toml", table: String.raw`["bad\q"]` + "\n" + String.raw`["bad\uD800"]`, closed: true, visible: false },
  ];
  const content = (version: string) => Object.fromEntries(fixtures.map(({ path, table, closed }) => [path,
    ['password = """', `${version} synthetic secret`, ...(closed ? ['"""'] : []), table, `  display = "${version} display"`, ""].join("\n"),
  ]));
  const h = await changesWorld(content("new"), content("old"));
  const summary = await h.own.get(h.url);
  assert.equal(summary.status, 200);
  const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
  for (const { path, table, visible } of fixtures) {
    const response = await h.own.get(h.patch(path));
    assert.equal(response.status, 200);
    const patch = (response.json as { text: string }).text;
    assert.equal(files.find(f => f.path === path)?.patch?.text, patch, path);
    assert.match(patch, /\[가림: 설정 비밀\]/);
    assert.ok(!patch.includes("synthetic secret"), path);
    for (const line of table.split("\n")) assert.equal(patch.includes(line), visible, `table visibility: ${path}`);
    for (const line of ['-  display = "old display"', '+  display = "new display"']) {
      assert.equal(patch.includes(line), visible, `setting visibility: ${path}`);
    }
  }
});

test("FX9-TOML: string contents cannot establish TOML boundaries", async (t) => {
  const fixtures = [
    { name: "dotted basic key", header: '  service . "password" = """', close: '  """' },
    { name: "dotted literal key", header: "  service . 'password' = '''", close: "  '''" },
    { name: "no key on the opening line", header: '  notes = [\n    """', close: '    """\n  ]' },
    { name: "non-secret key", header: '  a."b".c = """', close: '  """' },
    { name: "same-indent non-secret key", header: 'notes = """', close: '"""' },
    { name: "standalone dotted secret key", header: `a."b".'password' = """`, close: '"""', standalone: true },
  ];
  const content = (header: string, close: string, standalone: boolean, version: string) => [
    ...(standalone ? [] : ['password = """', "first synthetic secret", '"""']),
    header, "  [x]", `  ${version} synthetic body`, `password = '${version} synthetic setting'`,
    close, '  ["public"]', `  display = "${version} display"`, "",
  ].join("\n");
  for (const { name, header, close, standalone = false } of fixtures) await t.test(name, async () => {
    const path = "settings.toml";
    const h = await changesWorld({ [path]: content(header, close, standalone, "new") }, { [path]: content(header, close, standalone, "old") });
    const summary = await h.own.get(h.url);
    const response = await h.own.get(h.patch(path));
    assert.equal(summary.status, 200);
    assert.equal(response.status, 200);
    const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
    const patch = (response.json as { text: string }).text;
    assert.equal(files.find(f => f.path === path)?.patch?.text, patch);
    for (const result of [summary, response]) {
      for (const value of ["first synthetic secret", "  [x]", "old synthetic body", "new synthetic body"]) {
        assert.equal(result.text.includes(value), false, "string contents must stay masked");
      }
    }
    assert.doesNotMatch(patch, /password = /, "a setting-shaped body line is not an assignment");
    assert.match(patch, /-\s*display = "old display"\n\+\s*display = "new display"/);
  });
});

test("FX9-TOML: dotted quoted secret keys and same-line triple quotes", async () => {
  const path = "settings.toml";
  const content = (version: string) => [
    `a."b".'password' = """${version} synthetic value"""`,
    'display = """x[{""" # """ [{', "note = '''x[{''' # ''' [{", `same_scope = "${version} before table"`,
    '  ["public"]', `  label = "${version} label"`, "",
  ].join("\n");
  const h = await changesWorld({ [path]: content("new") }, { [path]: content("old") });
  const summary = await h.own.get(h.url);
  const response = await h.own.get(h.patch(path));
  assert.equal(summary.status, 200);
  assert.equal(response.status, 200);
  const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
  const patch = (response.json as { text: string }).text;
  assert.equal(files.find(f => f.path === path)?.patch?.text, patch);
  for (const result of [summary, response]) assert.equal(result.text.includes("synthetic value"), false);
  assert.match(patch, /-same_scope = "old before table"\n\+same_scope = "new before table"/);
  assert.match(patch, /-\s*label = "old label"\n\+\s*label = "new label"/);
});

test("FX9-TOML follow-up: a one-line secret leaves port and host visible in the same table", async () => {
  const path = "settings.toml";
  const h = await changesWorld({ [path]: '[database]\npassword = "y"\nport = 2\nhost = "k"\n' },
    { [path]: '[database]\npassword = "x"\nport = 1\nhost = "h"\n' });
  const summary = await h.own.get(h.url);
  const response = await h.own.get(h.patch(path));
  assert.equal(summary.status, 200);
  assert.equal(response.status, 200);
  const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
  const patch = (response.json as { text: string }).text;
  assert.equal(files.find(f => f.path === path)?.patch?.text, patch);
  assert.match(patch, /password = \[가림\]/);
  assert.doesNotMatch(patch, /password = "[xy]"/);
  for (const line of ["-port = 1", "+port = 2", '-host = "h"', '+host = "k"']) assert.ok(patch.includes(line), line);
});

test("FX10-TOML: a valueless dotted assignment cannot end the secret block", async () => {
  const paths = ["empty.toml", "comment.toml"];
  const content = (version: string) => Object.fromEntries(paths.map((path, i) => [path, [
    "password =", 'service . "display" = ' + (i === 0 ? "" : "  # no value"),
    `  ${version} fixture body`, "",
  ].join("\n")]));
  const h = await changesWorld(content("new"), content("old"));
  const summary = await h.own.get(h.url);
  assert.equal(summary.status, 200);
  const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
  for (const path of paths) {
    const response = await h.own.get(h.patch(path));
    assert.equal(response.status, 200);
    const patch = (response.json as { text: string }).text;
    assert.equal(files.find(f => f.path === path)?.patch?.text, patch);
    assert.doesNotMatch(summary.text, /(?:old|new) fixture body/);
    assert.doesNotMatch(response.text, /(?:old|new) fixture body/);
    assert.match(patch, /^-\[가림: 설정 비밀\]\n\+\[가림: 설정 비밀\]$/m);
  }
});

test("FX11-TOML: a multiline assignment ends the preceding explicit secret block", async (t) => {
  for (const [name, opener, closer] of [
    ["array", "items = [", "]"],
    ["string", 'notes = """', '"""'],
  ] as const) await t.test(name, async () => {
    const path = "settings.toml";
    const content = (port: number) => [
      "password =", "  synthetic secret body", opener, 'display = "synthetic nested body"', closer, `port = ${port}`, "",
    ].join("\n");
    const h = await changesWorld({ [path]: content(2) }, { [path]: content(1) });
    const summary = await h.own.get(h.url);
    const response = await h.own.get(h.patch(path));
    assert.equal(summary.status, 200);
    assert.equal(response.status, 200);
    const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
    const patch = (response.json as { text: string }).text;
    assert.equal(files.find(f => f.path === path)?.patch?.text, patch);
    assert.doesNotMatch(patch, /synthetic (?:secret|nested) body/);
    assert.match(patch, /^-port = 1\n\+port = 2$/m);
  });
});

test("FX9-TOML follow-up: lines inside arrays and inline tables cannot end the guard", async () => {
  const path = "settings.toml";
  const content = (version: string) => [
    "[database]", 'service.password = "fixture"', "notes = [", "[1]", `key = "${version} synthetic array value"`,
    'password = "x"', "]", `port = "${version} port"`, 'service.token = "fixture"',
    "details = {", `key = "${version} synthetic inline value"`, 'password = "x"', "}",
    `host = "${version} host"`, "",
  ].join("\n");
  const h = await changesWorld({ [path]: content("new") }, { [path]: content("old") });
  const summary = await h.own.get(h.url);
  const response = await h.own.get(h.patch(path));
  assert.equal(summary.status, 200);
  assert.equal(response.status, 200);
  const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
  const patch = (response.json as { text: string }).text;
  assert.equal(files.find(f => f.path === path)?.patch?.text, patch);
  assert.doesNotMatch(patch, /\[1\]|^[ +\-](?:key|password) = |synthetic (?:array|inline) value/m);
  assert.match(patch, /-port = "old port"\n\+port = "new port"/);
  assert.match(patch, /-host = "old host"\n\+host = "new host"/);
});

test("RVA394-large: small hunks stay available above the blob limit and unknown context is masked", async () => {
  const oldValue = "old fixture hidden after the scan limit";
  const newValue = "new fixture hidden after the scan limit";
  const oldKey = "fx7_old_password";
  const newKey = "fx7_new_password";
  const filler = `  ${"x".repeat(1021)}\n`.repeat(32 * 1024 + 4);
  const content = (publicLine: string, value: string, key: string) =>
    `display: ${publicLine}\none: 1\ntwo: 2\nthree: 3\nfour: 4\npassword: |\n${filler}  ${value}\n  ${key} = "fixture value"\n  last continuation\n`;
  const path = "large.yaml";
  const h = await changesWorld({ [path]: content("new public first line", newValue, newKey) },
    { [path]: content("old public first line", oldValue, oldKey) });
  const summary = await h.own.get(h.url);
  const response = await h.own.get(h.patch(path));
  assert.equal(summary.status, 200);
  assert.equal(response.status, 200, "a small diff in a large file must remain expandable");
  const patch = response.json as { text: string; truncated: boolean };
  const { files } = summary.json as { files: { path: string; patch?: { text: string } }[] };
  assert.equal(files.find(f => f.path === path)?.patch?.text, patch.text);
  assert.match(patch.text, /-display: old public first line\n\+display: new public first line/);
  assert.equal(patch.truncated, false);
  for (const result of [summary, response]) {
    for (const value of [oldValue, newValue, "last continuation", oldKey, newKey]) {
      assert.equal(result.text.includes(value), false, `unverified line fragment leaked: ${value}`);
    }
  }
  for (const change of ["-", "+"]) assert.ok(patch.text.includes(`${change}[가림: 문맥 미확인]`));
});

test("RVA394-large TXT: small hunks in large plain text keep public lines and mask unknown context", async () => {
  const oldValue = "old fixture hidden after the scan limit";
  const newValue = "new fixture hidden after the scan limit";
  const filler = `  ${"x".repeat(1021)}\n`.repeat(32 * 1024 + 4);
  const content = (publicLine: string, secretLine: string) =>
    `${publicLine}\none\ntwo\nthree\nfour\npassword: |\n${filler}  ${secretLine}\n  last continuation\n`;
  const path = "large.txt";
  const h = await changesWorld({ [path]: content("new public first line", newValue) },
    { [path]: content("old public first line", oldValue) });
  const summary = await h.own.get(h.url);
  const response = await h.own.get(h.patch(path));
  assert.equal(summary.status, 200);
  assert.equal(response.status, 200, "a small diff in a large file must remain expandable");
  const patch = response.json as { text: string; truncated: boolean };
  const { files } = summary.json as { files: { path: string; patch?: { text: string; truncated: boolean } }[] };
  const inline = files.find(f => f.path === path)?.patch;
  assert.equal(inline?.text, patch.text);
  assert.match(patch.text, /-old public first line\n\+new public first line/);
  assert.equal(inline?.truncated, false);
  assert.equal(patch.truncated, false);
  for (const value of [oldValue, newValue, "last continuation"]) {
    assert.ok(!summary.text.includes(value) && !response.text.includes(value), "unverified lines must be masked");
  }
  for (const change of ["-", "+"]) assert.ok(patch.text.includes(`${change}[가림: 문맥 미확인]`));
});

test("RV1-1: 가린 이름의 개별 patch는 원래 이름으로 요청해도 본문과 이름을 보내지 않는다", async () => {
  const secret = "fixture-hidden-name-value";
  const path = `config-${secret}.txt`;
  const content = "fixture-hidden-file-content";
  const h = await changesWorld({ [path]: `${content}\n`, "ordinary.txt": "ordinary\n" });
  h.app.env.ORBIT_FIX13_TOKEN = secret;
  const hidden = await h.own.get(h.patch(path));
  const absent = await h.own.get(h.patch("absent.txt"));
  assert.equal(hidden.status, 404);
  assert.deepEqual(hidden.json, absent.json);
  assert.equal(hidden.text.includes(secret) || hidden.text.includes(content), false);
  assert.equal((await h.own.get(h.patch("ordinary.txt"))).status, 200);
});

function mockGitRead(t: TestContext, read: (args: readonly string[], options: SpawnOptions) => ChildProcess | undefined): void {
  const real = childProcess.spawn;
  const mock = t.mock.method(childProcess, "spawn", (command: string, args: readonly string[], options: SpawnOptions) => {
    // runArgv 는 Windows 에서 확인한 실행 파일의 절대 경로를 쓴다.
    const exe = basename(command).toLowerCase();
    return (exe === "git" || exe === "git.exe" ? read(args, options) : undefined) ?? real(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

function gitReply(stdout: string, beforeClose?: () => void, exitCode = 0): ChildProcess {
  const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
  setImmediate(() => {
    beforeClose?.();
    child.stdout.end(stdout);
    child.stderr.end();
    child.emit("close", exitCode);
  });
  return child;
}

test("RVA394-config-source: unreadable blob never makes a patch visible", async (t) => {
  const path = "settings.yml";
  const value = "fixture value with unreadable source";
  const h = await changesWorld({ [path]: `token: |\n  ${value}\n` });
  mockGitRead(t, (args) => args.includes("cat-file") ? gitReply("", undefined, 1) : undefined);
  const summary = await h.own.get(h.url);
  const patch = await h.own.get(h.patch(path));
  assert.equal(summary.status, 200);
  const { files } = summary.json as { files: { path: string; patch?: unknown }[] };
  const file = files.find(f => f.path === path);
  assert.ok(file);
  assert.equal(file.patch, undefined);
  assert.equal(patch.status, 503);
  assert.ok(!summary.text.includes(value) && !patch.text.includes(value));
});

test("RV5 MAJOR: Git 최상위 확인, 최초 루트 확인, 마지막 루트 확인의 15초 상한은 503", async (t) => {
  const h = await changesWorld({ "plain.txt": "visible\n" });
  const top = toplevel(h.repo.dir);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let delayAt: "top" | "first root" | "last root" = "top";
  let roots = 0;
  mockGitRead(t, (args) => {
    const advance = () => t.mock.timers.tick(15_000);
    if (delayAt === "top" && args.includes("--show-toplevel")) return gitReply(`${top}\n`, advance);
    if (args.includes("--max-parents=0") && ++roots === (delayAt === "first root" ? 1 : 2)) return gitReply(`${h.repo.head} 0\n`, advance);
    return undefined;
  });
  for (const phase of ["top", "first root", "last root"] as const) {
    delayAt = phase;
    roots = 0;
    const response = await h.own.get(phase === "first root" ? h.patch("plain.txt") : h.url);
    assert.equal(response.status, 503, phase);
    assert.equal((response.json as { error?: { code: string } }).error?.code, "UNAVAILABLE");
  }
});

test("ORB-397: decision card reads hold when repository identity takes 15 seconds", async (t) => {
  const h = await changesWorld({ "plain.txt": "visible\n" }, { ".orbit/policy.json": policyText() });
  const top = toplevel(h.repo.dir);
  assert.equal((await cardState(h.app, top)).available, true);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let phase: "top" | "root" = "top";
  mockGitRead(t, (args) => {
    const advance = () => t.mock.timers.tick(15_000);
    if (phase === "top" && args.includes("--show-toplevel")) return gitReply(`${top}\n`, advance);
    if (phase === "root" && args.includes("--max-parents=0")) return gitReply(`${h.repo.head} 0\n`, advance);
    return undefined;
  });
  for (const current of ["top", "root"] as const) {
    await t.test(current, async () => {
      phase = current;
      const state = await cardState(h.app, top);
      assert.equal(state.available, false);
      assert.equal(state.code, "UNAVAILABLE");
      assert.match(state.reason ?? "", /저장소를 확인하지 못했어요/);
      assert.equal(state.view, undefined);
      assert.equal(state.cardId, undefined);
    });
  }
});

test("RV1-2: 읽기가 끝난 뒤 Git의 루트 응답이 다르면 요약과 개별 patch 모두 403", async (t) => {
  const h = await changesWorld({ "plain.txt": "visible\n" });
  const top = toplevel(h.repo.dir);
  const reads: string[] = [];
  mockGitRead(t, (args, options) => {
    if (!["--numstat", "--patch", "--max-parents=0"].some((arg) => args.includes(arg))) return undefined;
    assert.equal(options.cwd, top);
    if (args.includes("--numstat")) reads.push("list");
    else if (args.includes("--patch")) reads.push("patch");
    else {
      reads.push("root");
      if (reads.includes("patch")) return gitReply(`${"f".repeat(40)} 0\n`);
    }
    return undefined;
  });
  for (const url of [h.url, h.patch("plain.txt")]) {
    reads.length = 0;
    const response = await h.own.get(url);
    assert.equal(response.status, 403);
    assert.equal((response.json as { error?: { code: string } }).error?.code, "FORBIDDEN");
    assert.deepEqual(reads, ["root", "list", "patch", "root"]);
    assert.equal(response.text.includes("plain.txt") || response.text.includes("visible"), false);
  }
});

test("RV1-7: 여섯째 후보의 읽기 거절은 대기열을 깨지 않고 표시 범위 안에서는 미확인 항목이 된다", async () => {
  const c = clock();
  const app = memApp({ now: c.now });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: initRepo({ "base.txt": "base\n" }).dir, name: "후보", actor: "test" });
  const repo = project.repos[0]!;
  const agent = createAgent(app, { name: "worker", role: "builder", projectId: project.id }, "test");
  const base = "a".repeat(40);
  const watchHead = "b".repeat(40);
  const headOf = (i: number) => i.toString().repeat(40);
  for (let i = 1; i <= 6; i++) {
    c.advance(1000);
    const issue = createWork(app, { projectId: project.id, title: `후보 ${i}`, assigneeAgentId: agent.id }, "test");
    const run = startRun(app, { kind: "delegate", projectId: project.id, agentId: agent.id, workItemId: issue.id,
      refs: { repoRoot: repo.rootCommit, commit: headOf(i), base, cardIds: [`card-${i}`] } });
    assert.ok(checkoutWork(app, issue.id, run.id, agent.id));
    finishCheckout(app, issue.id, run.id, "in_review", "test");
    endRun(app, run.id, { status: "succeeded", outcome: "candidate", summary: "후보" });
  }
  const watch = startRun(app, { kind: "watch", projectId: project.id, refs: { root: repo.rootCommit, commit: watchHead, base } });
  endRun(app, watch.id, { status: "succeeded", outcome: "card", summary: "감시" });
  let watchDuplicatesCandidate = false;
  const read: ReadCard = async (_path, head) => {
    if (head === undefined) return { available: true, head: base, base, cardId: "default" };
    if (head === headOf(1)) throw new Error("fixture worker rejection");
    if (head === watchHead) return { available: true, cardId: watchDuplicatesCandidate ? "card-6" : "watch" };
    return { available: true, cardId: `card-${head[0]}` };
  };
  const first = await attentionAsync(app, owner, read);
  assert.equal(first.counts.decide, 6, "감시 1건 + 후보 5건");
  assert.equal(first.counts.gap, 0);
  watchDuplicatesCandidate = true;
  const second = await attentionAsync(app, owner, read);
  assert.equal(second.counts.decide, 5);
  assert.equal(second.counts.gap, 1);
  const gap = second.items.find((item) => item.kind === "gap");
  const href = `#/projects/${project.id}/repos/${repo.rootCommit}?head=${headOf(1)}&base=${base}`;
  assert.ok(gap);
  assert.equal(gap.href, href);
  assert.match(gap.why, /변경을 읽지 못했어요/);
  assert.doesNotMatch(gap.why, /fixture worker rejection/);
});

test("ORB-411: 코드·문서 파일은 식이 키 자리에 와도 끝까지 가리지 않고, 비밀 이름 줄·개인 키·모르는 확장자는 계속 가린다", async () => {
  const code = [
    '"use strict";',
    "function subtotal(items) {",
    "  return items.reduce((sum, it) => sum + it.price * it.qty, 0);",
    "}",
    'const body = fetch(url, { method: "POST" });',
    "export const onEvent: (e: Event) => void = () => {};",
    "items.map((x) =>",
    "  x.id);",
    ...Array<string>(4).fill("// filler"),
  ];
  const tail = (last: string) => [...code, last, ""].join("\n");
  const secretBody = "fixture-code-secret-body";
  const keyBody = "fixture-code-private-key-body";
  const withSecret = (last: string) => ["const apiToken = `", secretBody, "`;", "const visible = 1;", last, ""].join("\n");
  const withKey = (last: string) => ['const pem = "', "-----BEGIN PRIVATE KEY-----", keyBody, "-----END PRIVATE KEY-----", '";', last, ""].join("\n");
  const prose = (last: string) => ["# 메모", "`items.map((x) => x.id)` 는 화살표예요.", 'fetch(url, { method: "POST" }) 도 보여요.', "", last, ""].join("\n");
  const h = await changesWorld({
    "src/cart.js": tail("module.exports = { subtotal, shippingFee };"),
    "src/api.ts": tail("export { body, shippingFee };"),
    "docs/notes.md": prose("새 줄이에요."),
    "src/secret.js": withSecret("module.exports = { a, b };"),
    "src/key.ts": withKey("export { pem, b };"),
    "notes.backup": tail("module.exports = { subtotal, shippingFee };"),
  }, {
    "src/cart.js": tail("module.exports = { subtotal };"),
    "src/api.ts": tail("export { body };"),
    "docs/notes.md": prose("옛 줄이에요."),
    "src/secret.js": withSecret("module.exports = { a };"),
    "src/key.ts": withKey("export { pem };"),
    "notes.backup": tail("module.exports = { subtotal };"),
  });
  const read = async (path: string) => {
    const response = await h.own.get(h.patch(path));
    assert.equal(response.status, 200, path);
    return (response.json as { text: string }).text;
  };
  for (const [path, added] of [["src/cart.js", "+module.exports = { subtotal, shippingFee };"], ["src/api.ts", "+export { body, shippingFee };"], ["docs/notes.md", "+새 줄이에요."]] as const) {
    const patch = await read(path);
    assert.ok(patch.includes(added), `${path}: 바뀐 줄이 보여야 해요`);
    assert.ok(!patch.includes("[가림:"), `${path}: 비밀이 없는 코드·문서 줄은 가리지 않아요`);
  }
  const secret = await read("src/secret.js");
  assert.ok(secret.includes("+module.exports = { a, b };"));
  assert.ok(!secret.includes(secretBody), "비밀 이름 대입의 여러 줄 값은 코드 파일에서도 가려요");
  assert.match(secret, /\[가림: 설정 비밀\]/);
  const key = await read("src/key.ts");
  assert.ok(!key.includes(keyBody), "개인 키는 코드 파일에서도 가려요");
  assert.match(key, /\[가림: 개인 키\]/);
  const unknown = await read("notes.backup");
  assert.ok(!unknown.includes("shippingFee"), "모르는 확장자는 지금처럼 키를 못 읽는 줄 아래를 가려요");
  assert.match(unknown, /\[가림: 문맥 미확인\]/);
  const summary = await h.own.get(h.url);
  assert.ok(!summary.text.includes(secretBody) && !summary.text.includes(keyBody));
});

test("ORB-411(RVK): 설정 형식 이름·비밀 이름으로 끝나는 식·따옴표 해시 키는 코드 파일에서도 가리고, 가린 줄 수를 서버가 센다", async () => {
  const v = (side: string) => ({
    "deploy/.ENV.JS": ['APP_VALUES[0]="', `fixture-env-js-${side}`, '"', "DISPLAY=ordinary", ""].join("\n"),
    "src/config.js": ["function configure(config) {", "  config.accounts[0].password = `", `fixture-indexed-${side}`, "`;", "}", ""].join("\n"),
    "src/rocket.php": ["<?php", "$config = [", "  'password' => \"", `fixture-php-${side}`, "\",", "];", ""].join("\n"),
    "src/arrow.js": ["tokens.forEach(token => {", "  if (user.password === input) {", "    run();", "  }", "});", `const step = "${side}";`, ""].join("\n"),
    "settings.env": [`PASSWORD=fixture-env-${side}`, "DISPLAY=ordinary", ""].join("\n"),
    "docs/literal.md": ["# 가림 표기", "", side === "after" ? "[가림: 예시]" : "예시 없음", ""].join("\n"),
  });
  const h = await changesWorld(v("after"), v("before"));
  const read = async (path: string) => {
    const response = await h.own.get(h.patch(path));
    assert.equal(response.status, 200, path);
    return response.json as { text: string; masked?: number };
  };
  for (const path of ["deploy/.ENV.JS", "src/config.js", "src/rocket.php", "settings.env"]) {
    const patch = await read(path);
    for (const side of ["before", "after"]) assert.ok(!patch.text.includes(`-${side}`), `${path}: ${side} 값이 보이면 안 돼요`);
    assert.ok((patch.masked ?? 0) >= 2, `${path}: 바뀐 두 줄을 가렸다고 세야 해요 (${patch.masked})`);
  }
  assert.match((await read("settings.env")).text, / DISPLAY=ordinary/);
  const arrow = await read("src/arrow.js");
  // 화살표·비교 줄은 여러 줄 비밀 블록을 열지 않아요 - 아래 문맥과 바뀐 줄이 보여요
  // (그 줄이 @@ 머리의 함수 문맥에 들어가면 줄 단위 값 가리개가 값만 가려요 - 본문 줄이 아니라 세지 않아요)
  assert.ok(arrow.text.includes('+const step = "after";') && arrow.text.includes("     run();"));
  assert.ok(!/\[가림: /.test(arrow.text), "줄 전체 가림(문맥 미확인·설정 비밀)은 없어요");
  assert.equal(arrow.masked, undefined);
  const literal = await read("docs/literal.md");
  assert.ok(literal.text.includes("+[가림: 예시]"));
  assert.equal(literal.masked, undefined, "원문에 든 '[가림' 글자는 서버가 가린 줄이 아니에요");
});

test("ORB-411(RVM-6): 코드 파일의 복합 대입(??= ||= +=)도 비밀 이름이면 여러 줄·한 줄 값을 가리고, 평범한 이름은 보인다", async () => {
  const v = (side: string) => ({
    "src/env.ts": ["process.env.JENKINS_TOKEN ??= `", `fixture-compound-${side}`, "`;", "const ready = true;", ""].join("\n"),
    "src/mix.ts": [`settings.apiToken ||= "fixture-or-${side}";`, ""].join("\n"),
    "src/add.ts": ["secret.password += `", `fixture-plus-${side}`, "`;", ""].join("\n"),
    "src/plain.ts": ["message += `", `plain-text-${side}`, "`;", ""].join("\n"),
    // RVN-2: PHP 문자열 이어 붙이기 대입 · RVN-4: 중첩 제네릭을 닫는 >> 는 시프트 대입이 아니에요
    "src/config.php": ["<?php", "$config->password .= \"", `fixture-php-concat-${side}`, "\";", ""].join("\n"),
    "src/labels.ts": ["import type { Token } from \"./lexer\";", `type CacheLabel<T extends Set<Token>> = \`cache-${side}-\${string}\`;`, ""].join("\n"),
  });
  const h = await changesWorld(v("after"), v("before"));
  const read = async (path: string) => {
    const response = await h.own.get(h.patch(path));
    assert.equal(response.status, 200, path);
    return response.json as { text: string; masked?: number };
  };
  for (const path of ["src/env.ts", "src/mix.ts", "src/add.ts", "src/config.php"]) {
    const patch = await read(path);
    for (const side of ["before", "after"]) assert.ok(!patch.text.includes(`-${side}`), `${path}: ${side} 값이 보이면 안 돼요`);
    assert.ok((patch.masked ?? 0) >= 2, `${path}: 바뀐 두 줄을 가렸다고 세야 해요 (${patch.masked})`);
  }
  const plain = await read("src/plain.ts");
  assert.ok(plain.text.includes("+plain-text-after") && plain.text.includes("-plain-text-before"), "비밀 이름이 아닌 복합 대입은 보여요");
  assert.equal(plain.masked, undefined);
  const labels = await read("src/labels.ts");
  assert.ok(labels.text.includes("+type CacheLabel<T extends Set<Token>> = `cache-after-${string}`;"), "제네릭 타입 선언을 비밀 대입으로 가렸어요");
  assert.equal(labels.masked, undefined);
});

test("ORB-411(RVK-9): 작은 변경의 요약 응답에 실린 patch 도 코드 파일 비밀은 가리고 평범한 코드는 보인다", async () => {
  const secret = (last: string) => ["const apiToken = `", "fixture-inline-secret-body", "`;", "const visible = 1;", last, ""].join("\n");
  const cart = (last: string) => ["function subtotal(items) {", "  return items.reduce((sum, it) => sum + it.price, 0);", "}", last, ""].join("\n");
  const h = await changesWorld({ "src/secret.js": secret("module.exports = { a, b };"), "src/cart.js": cart("module.exports = { subtotal, fee };") },
    { "src/secret.js": secret("module.exports = { a };"), "src/cart.js": cart("module.exports = { subtotal };") });
  const summary = await h.own.get(h.url);
  assert.equal(summary.status, 200);
  const { files } = summary.json as { files: { path: string; patch?: { text: string; masked?: number } }[] };
  const inline = files.find(f => f.path === "src/secret.js")?.patch;
  assert.ok(inline, "작은 변경은 요약에 patch 를 싣는다");
  assert.ok(!summary.text.includes("fixture-inline-secret-body"));
  assert.match(inline.text, /\[가림: 설정 비밀\]/);
  assert.ok((inline.masked ?? 0) > 0);
  const code = files.find(f => f.path === "src/cart.js")?.patch;
  assert.ok(code, "작은 변경은 평범한 코드 파일의 patch 도 싣는다");
  assert.ok(code.text.includes("+module.exports = { subtotal, fee };") && code.text.includes("sum + it.price"));
  assert.equal(code.masked, undefined);
});
