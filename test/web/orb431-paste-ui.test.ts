import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { loose, ready, src, textOf, type Node } from "./home-render.ts";
import * as observe from "../../ui/src/lib/observe.ts";
import * as observeAdd from "../../ui/src/lib/observe-add.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as deployGuide from "../../ui/src/lib/deploy-guide.ts";
import * as deployRulesHelp from "../../ui/src/lib/deploy-rules-help.ts";
import * as deployText from "../../ui/src/lib/deploy-text.ts";
import * as folders from "../../ui/src/lib/folders.ts";
import * as goalWork from "../../ui/src/lib/goal-work.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as wizard from "../../ui/src/lib/deploy-wizard.ts";
import { ApiError } from "../../ui/src/lib/api.ts";

type StateSetter = (value: unknown | ((old: unknown) => unknown)) => void;
function mount(files: string[], entry: string, props: Record<string, unknown> = {}, options: {
  projects?: unknown[]; sources?: unknown[]; onPost?: (path: string, body: any) => unknown; onApi?: (method: string, path: string, body: any) => unknown;
  onGet?: (path: string) => unknown;
  overrides?: Record<string, unknown>;
  runEffects?: boolean;
  deferRoute?: boolean;
} = {}) {
  const contexts = new Map<string, { slots: unknown[]; index: number }>();
  const focused: string[] = [];
  const frames: (() => void)[] = [];
  const effects: (() => void)[] = [];
  const layoutEffects: (() => void)[] = [];
  const routes: (() => void)[] = [];
  let nextId = 0;
  let current = { slots: [] as unknown[], index: 0 };
  const react = {
    useState: (initial: unknown): [unknown, StateSetter] => {
      const { slots, index } = current;
      current.index++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
    },
    useRef: (initial: unknown) => react.useState(() => ({ current: initial }))[0],
    useEffect(run: () => (() => void) | void, deps: unknown[]) {
      if (!options.runEffects) return;
      const [before, set] = react.useState(undefined);
      const previous = before as { deps: unknown[]; cleanup?: () => void } | undefined;
      if (!previous || deps.some((value, i) => !Object.is(previous.deps[i], value))) {
        effects.push(() => { previous?.cleanup?.(); set({ deps, cleanup: run() }); });
      }
    },
    useLayoutEffect(run: () => void) { if (options.deferRoute) layoutEffects.push(run); },
    useId: () => react.useState(() => `field-${++nextId}`)[0],
    cloneElement: (node: Node, props: Node["props"]): Node => ({ ...node, props: { ...node.props, ...props } }),
  };
  const mocks: Record<string, unknown> = {
    react, "@/lib/observe": observe, "@/lib/observe-add": observeAdd, "@/lib/form-why": formWhy, "@/lib/plain": plain, "@/lib/empty": empty, "@/lib/goal-work": goalWork,
    "@/lib/deploy-guide": deployGuide, "@/lib/deploy-rules-help": deployRulesHelp, "@/lib/deploy-text": deployText, "@/lib/deploy-wizard": wizard,
    "@/lib/store": { useStore: () => null, bumpChange() {}, toast() {} }, "@/lib/folders": folders,
    "@/lib/api": { ApiError, enc: encodeURIComponent, post: async (path: string, body: unknown) => options.onPost?.(path, body),
      get: async (path: string) => options.onGet?.(path),
      api: async (method: string, path: string, body: unknown) => options.onApi?.(method, path, body) },
    "@/components/observe-metrics": { defaultMetrics: () => ({ enabled: true }), metricWizardErrors: () => ({}) },
    "@/hooks/use-directory": { useDir: () => ({ projects: options.projects ?? [{ id: "test", name: "test" }], agents: [{ id: "a", projectId: "test", name: "monitor", status: "active", role: "ops" }] }) },
    "@/hooks/use-api": { useApi: (path: string) => ready(path?.startsWith("/api/observe/sources") ? { sources: options.sources ?? [] } : undefined) },
    "@/hooks/use-route": { go: (href: string) => {
      const query = props.query as URLSearchParams | undefined;
      if (!query) return;
      const apply = () => {
        for (const key of Array.from(query.keys())) query.delete(key);
        for (const [key, value] of new URLSearchParams(href.split("?")[1])) query.set(key, value);
      };
      if (options.deferRoute) routes.push(apply);
      else apply();
    } },
    "@/components/common": { ...loose, Field: "Field", Why: "Why", StateBadge: "StateBadge", ActionButton: "ActionButton", fieldAria: (id: string, options: { error?: string; required?: boolean } = {}) => ({
      id, "aria-invalid": !!options.error, "aria-required": !!options.required,
    }) },
    cn: { cn: () => "" },
    ...options.overrides,
  };
  const aliases = Object.fromEntries(files.map((file) => ["@/" + file.replace(/\.(ts|tsx)$/, ""), file]));
  const modules = new Map<string, Record<string, any>>();
  const location = { hash: "" };
  const load = (file: string) => {
    if (modules.has(file)) return modules.get(file)!;
    const module = { exports: {} as Record<string, any> };
    const code = src(file) + (file === files[0] ? `\nexport { ${entry} as testEntry };` : "");
    runInNewContext(transformSync(code, { loader: file.endsWith(".tsx") ? "tsx" : "ts", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
      module, exports: module.exports, Fragment: "Fragment", URL, URLSearchParams, console, location,
      window: { scrollTo() {} },
      HTMLElement: class {},
      document: { getElementById: (id: string) => nodes.some(n => n.props.id === id) ? { focus: () => focused.push(id) } : null },
      history: { replaceState() {} }, setInterval, clearInterval, setTimeout, clearTimeout, Date,
      requestAnimationFrame(callback: () => void) { frames.push(callback); },
      jsx: (type: Node["type"], props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children }),
      require: (name: string) => {
        const key = name.startsWith("./") ? "@/" + file.slice(0, file.lastIndexOf("/") + 1) + name.slice(2).replace(/\.tsx?$/, "") : name;
        return mocks[key] ?? (aliases[key] ? load(aliases[key]) : loose);
      },
    });
    modules.set(file, module.exports);
    return module.exports;
  };
  const nodes: Node[] = [];
  const render = () => {
    nodes.length = 0;
    const walk = (node: unknown, path: string) => {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, path + "." + i));
      if (!node || typeof node !== "object" || !("children" in node)) return;
      const n = node as Node;
      if (typeof n.type === "function") {
        if (n.props.key !== undefined) path += "." + n.props.key;
        if (!contexts.has(path)) contexts.set(path, { slots: [], index: 0 });
        current = contexts.get(path)!;
        current.index = 0;
        return walk(n.type({ ...n.props, children: n.children }), path + ".render");
      }
      nodes.push(n);
      if (n.props.ref && !n.props.ref.current && (n.type === "Input" || n.type === "Textarea")) n.props.ref.current = { value: "", focus() {} };
      walk(n.children, path);
    };
    walk({ type: load(files[0]!).testEntry, props, children: [] }, "root");
    for (const effect of layoutEffects.splice(0)) effect();
    for (const effect of effects.splice(0)) effect();
    for (const frame of frames.splice(0)) frame();
  };
  const field = (label: string) => {
    const group = nodes.find(n => n.type === "Field" && n.props.label === label);
    assert.ok(group, "field exists: " + label);
    const input = nodes.find(n => n.props.id === group.props.htmlFor);
    assert.ok(input, "input exists: " + label);
    return input.props;
  };
  const paste = (label: string, text: string) => {
    let stopped = false;
    field(label).onPaste({ currentTarget: field(label).ref?.current ?? { value: "" }, clipboardData: { getData: () => text }, preventDefault: () => { stopped = true; } });
    assert.equal(stopped, true, "handled paste must suppress raw insertion");
    render();
  };
  const change = (label: string, value: string) => {
    field(label).onChange({ target: { value }, currentTarget: { value } });
    render();
  };
  const focus = (label: string) => field(label).onFocus();
  const blur = (label: string) => {
    const input = field(label);
    input.onBlur({ currentTarget: { value: input.value } });
    render();
  };
  const undo = () => {
    const button = nodes.find(n => n.type === "Button" && n.children.includes("되돌리기"));
    assert.ok(button);
    button.props.onClick();
    render();
  };
  const click = (label: string) => {
    const button = nodes.find(n => n.type === "Button" && n.children.includes(label));
    assert.ok(button, "button exists: " + label);
    assert.ok(!button.props.disabled, "button is active: " + label);
    button.props.onClick();
    render();
  };
  const commitRoute = () => { for (const apply of routes.splice(0)) apply(); render(); };
  const settle = async () => { await new Promise<void>(resolve => setImmediate(resolve)); render(); };
  render();
  return { nodes, field, paste, change, focus, blur, undo, click, settle, render, commitRoute, location, focused };
}

const common = ["lib/route.ts", "lib/paste-connect.ts", "lib/connect-paste-fields.ts", "components/connect-paste.tsx"];
const jenkins = ["components/deploy-wizard.tsx", "components/connect-wizard.tsx", "components/step-test.tsx", "components/connected.tsx", "components/param-table.tsx", ...common];
const existingTarget = { id: "old", transport: { kind: "https" }, parameters: {} };
const wizardParts = ["lib/server-wizard.ts", "lib/connect-steps.ts", "components/connect-wizard.tsx", "components/server-fields.tsx", "components/step-test.tsx", "components/fingerprint-match.tsx", ...common];
const monitorFiles = ["pages/observe-wizard.tsx", "components/connected.tsx", ...wizardParts];
const execSource = { id: "source", projectId: "test", name: "monitor", hostKey: { fingerprint: "SHA256:" + "E".repeat(43) },
  pendingHost: null, connection: { kind: "ssh", target: { host: "example.internal", user: "deploy", auth: { kind: "agent" } } } };
function mountExec(onPost: (path: string, body: any) => unknown, deferRoute = false) {
  const ui = mount(["pages/exec-add.tsx", ...wizardParts], "SshLocation", {
    query: new URLSearchParams("kind=ssh&project=test&source=source"),
  }, { sources: [execSource], onPost, deferRoute });
  ui.change("실행 환경 이름", "remote-test");
  ui.change("원격 저장소 경로", "/srv/test");
  ui.click("시험하기");
  return ui;
}

test("S4 fix6 a registered server focuses the Git path only after the settings route commits", async () => {
  const writes: { path: string; body: any }[] = [];
  const ui = mountExec((path, body) => {
    writes.push({ path, body });
    return { connected: true, git: body.remoteRoot === "/srv/checked-out", hasCommit: null, commitShort: null, ms: 15 };
  }, true);
  ui.commitRoute();
  await ui.settle();
  const failed = ui.nodes.find(n => n.type === "li" && textOf(n).includes("이 경로에 git 저장소가 없어요."));
  assert.equal(failed?.props["data-state"], "fail");
  assert.match(textOf(failed), /서버에서 이 저장소를 받아 둔 폴더를 적어 주세요.*git clone/);
  assert.match(textOf(failed), /경로 고치기/);
  assert.ok(!ui.nodes.some(n => n.type === "Button" && n.children.includes("실행 환경 저장")));
  assert.deepEqual(writes.map(w => w.path), ["/api/exec-locations/ssh-preview"]);
  ui.click("경로 고치기");
  assert.ok(ui.nodes.some(n => n.type === "li" && textOf(n).includes("이 경로에 git 저장소가 없어요.")));
  assert.ok(!ui.nodes.some(n => n.type === "Field" && n.props.label === "원격 저장소 경로"));
  assert.deepEqual(ui.focused, []);
  ui.commitRoute();
  assert.equal(ui.focused.at(-1), ui.field("원격 저장소 경로").id);
  assert.equal(ui.field("원격 저장소 경로").value, "/srv/test");
  assert.equal(writes.length, 1);
  ui.render();
  assert.equal(ui.focused.length, 1);
  ui.change("원격 저장소 경로", "/srv/checked-out");
  ui.click("시험하기");
  await ui.settle();
  ui.commitRoute();
  assert.equal(writes[1]?.body.sourceId, execSource.id);
  assert.equal(writes[1]?.body.remoteRoot, "/srv/checked-out");
  assert.ok(ui.nodes.some(n => n.type === "Button" && n.children.includes("실행 환경 저장") && !n.props.disabled));
});

test("S4 fix6 the direct SSH path uses the same focus after the settings route commits", async () => {
  const writes: string[] = [];
  const ui = mount(["pages/exec-add.tsx", ...wizardParts], "SshLocation", { query: new URLSearchParams("kind=ssh&project=test") }, {
    deferRoute: true,
    onPost: path => {
      writes.push(path);
      return path.endsWith("/ssh-host") ? { algorithm: "ED25519", fingerprint: execSource.hostKey.fingerprint }
        : { connected: true, git: false, hasCommit: null, commitShort: null, ms: 15 };
    },
  });
  ui.change("호스트", "fixture.invalid");
  ui.change("실행 환경 이름", "remote-test");
  ui.change("원격 저장소 경로", "/srv/test");
  ui.click("시험하기");
  ui.commitRoute();
  await ui.settle();
  ui.click("맞아요, 계속");
  await ui.settle();
  ui.click("경로 고치기");
  assert.deepEqual(ui.focused, []);
  ui.commitRoute();
  assert.equal(ui.focused.at(-1), ui.field("원격 저장소 경로").id);
  assert.deepEqual(writes, ["/api/exec-locations/ssh-host", "/api/exec-locations/ssh-preview"]);
});

test("S4 missing remote commit is blocked in its row but can be saved and retested", async () => {
  const writes: { path: string; body: any }[] = [];
  let present = false;
  const ui = mountExec((path, body) => {
    writes.push({ path, body });
    return path.endsWith("/ssh-preview")
      ? { connected: true, git: true, hasCommit: present, commitShort: present ? "e4f7678" : null, ms: 9 }
      : { id: "remote-test" };
  });
  const row = () => ui.nodes.find(n => n.type === "li" && textOf(n).includes("같은 커밋"));
  const warning = "저장은 되지만, 이 커밋을 서버가 받기 전에는 이 환경에서 실행이 시작되지 않아요.";
  await ui.settle();
  assert.equal(row()?.props["data-state"], "fail");
  assert.match(ui.nodes.map(textOf).join(" "), /저장할 수 있어요.*이 커밋을 서버가 받으면 실행할 수 있어요/);
  assert.match(textOf(row()), /이 커밋이 원격 저장소에 없어요\.\s*서버에서 git fetch 를 한 뒤 다시 시험해 주세요\./);
  const save = ui.nodes.find(n => n.type === "Button" && n.children.includes("실행 환경 저장"));
  assert.ok(save && !save.props.disabled);
  assert.ok(save.props["aria-describedby"]);
  assert.equal(textOf(ui.nodes.find(n => n.props.id === save.props["aria-describedby"] && n.type === "p")), warning);
  ui.click("다시 시험");
  await ui.settle();
  assert.equal(row()?.props["data-state"], "fail");
  ui.click("실행 환경 저장");
  await ui.settle();
  assert.deepEqual(writes.map(w => w.path), ["/api/exec-locations/ssh-preview", "/api/exec-locations/ssh-preview", "/api/exec-locations"]);
  assert.equal(writes[2]?.body.config.sourceId, execSource.id);
  assert.equal(Object.hasOwn(writes[0]!.body, "commitShort"), false);

  const recheck = mountExec(() => ({ connected: true, git: true, hasCommit: present, commitShort: present ? "e4f7678" : null, ms: 9 }));
  await recheck.settle();
  present = true;
  recheck.click("다시 시험");
  await recheck.settle();
  const verified = recheck.nodes.find(n => n.type === "li" && textOf(n).includes("같은 커밋"));
  assert.equal(verified?.props["data-state"], "ok");
  assert.match(textOf(verified), /같은 커밋 · e4f7678 을 찾았어요/);
  assert.doesNotMatch(JSON.stringify(recheck.nodes), /이 환경에서 실행이 시작되지 않아요/);
});

test("S4 an unverified commit permits saving while connection and repository failures still block saving", async () => {
  for (const [connected, git] of [[true, true], [true, false], [false, false]]) {
    const ui = mountExec(() => ({ connected, git, hasCommit: null, commitShort: null, ms: 9 }));
    await ui.settle();
    const save = ui.nodes.find(n => n.type === "Button" && n.children.includes("실행 환경 저장"));
    assert.equal(!!save && !save.props.disabled, connected && git);
    const record = ui.nodes.find(n => n.type === "li" && textOf(n).includes("같은 커밋"));
    assert.equal(record?.props["data-state"], git ? "unknown" : "skip");
  }
});

test("S4 a direct SSH preview sends the selected project only after fingerprint confirmation", async () => {
  const writes: { path: string; body: any }[] = [];
  const fingerprint = execSource.hostKey.fingerprint;
  const ui = mount(["pages/exec-add.tsx", ...wizardParts], "SshLocation", {
    query: new URLSearchParams("kind=ssh&project=test"),
  }, { onPost: (path, body) => {
    writes.push({ path, body });
    if (path.endsWith("/ssh-host")) return { algorithm: "ED25519", fingerprint };
    return { connected: true, git: true, hasCommit: true, commitShort: "e4f7678", ms: 9 };
  } });
  ui.change("호스트", "example.internal");
  ui.change("실행 환경 이름", "direct-test");
  ui.change("원격 저장소 경로", "/srv/test");
  ui.click("시험하기");
  await ui.settle();
  assert.deepEqual(writes.map(w => w.path), ["/api/exec-locations/ssh-host"]);
  assert.equal(Object.hasOwn(writes[0]!.body, "projectId"), false);
  ui.click("맞아요, 계속");
  await ui.settle();
  assert.equal(writes[1]?.path, "/api/exec-locations/ssh-preview");
  assert.equal(writes[1]?.body.projectId, "test");
  assert.equal(writes[1]?.body.fingerprint, fingerprint);
  ui.click("실행 환경 저장");
  await ui.settle();
  assert.equal(writes[2]?.path, "/api/exec-locations");
  assert.equal(Object.hasOwn(writes[2]!.body.config, "projectId"), false);
});

test("S4 fix3 a direct SSH login failure offers monitoring and local SSH settings inside the failed row", async () => {
  const ui = mount(["pages/exec-add.tsx", ...wizardParts], "SshLocation", { query: new URLSearchParams("kind=ssh&project=test") }, {
    onPost: path => path.endsWith("/ssh-host") ? { algorithm: "ED25519", fingerprint: execSource.hostKey.fingerprint }
      : { connected: false, git: false, hasCommit: null, commitShort: null, ms: 9 },
  });
  ui.change("호스트", "fixture.invalid");
  ui.change("실행 환경 이름", "direct-test");
  ui.change("원격 저장소 경로", "/srv/test");
  ui.click("시험하기");
  await ui.settle();
  ui.click("맞아요, 계속");
  await ui.settle();
  const row = ui.nodes.find(n => n.type === "li" && n.props["data-state"] === "fail" && textOf(n).includes("접속"));
  assert.match(textOf(row), /모니터링에서 서버 붙이기.*이 PC의 SSH 설정 안내.*IdentityFile/);
  assert.ok(ui.nodes.some(n => n.type === "a" && n.props.href === "#/observe/new?step=1&project=test"));
});

const pasteLabel = "가지고 있는 것을 붙여 넣어 주세요 (선택)";
const stepReply = (confirmed: boolean, read = false) => ({ steps: ["resolve", "tcp", "hostkey", "auth", "read"].map((step, i) => ({
  step, ms: 5, problemNext: null,
  state: i < 2 || confirmed && (i < 4 || read) ? "ok" : i === 2 ? "blocked" : "skipped",
  reason: i < 2 || confirmed && (i < 4 || read) ? "ok" : confirmed ? "read-not-requested" : "host-unconfirmed",
  ...(i === 2 ? { hostKey: { algorithm: "ED25519", fingerprint: "SHA256:" + "E".repeat(43) } } : {}),
})) });

test("S4 fix3 draft rows distinguish account and port and require confirmation before deletion", () => {
  const draft = (user: string, port: number) => ({ id: user, setupPending: true, name: "fixture.invalid", connection: {
    kind: "ssh", target: { host: "fixture.invalid", user, port, auth: { kind: "agent" } },
  } });
  for (const [user, port] of [["reader", 22], ["deploy", 2200]] as const) {
    const row = mount(["pages/observe.tsx"], "PendingSource", { s: draft(user, port), isOwner: true, reload() {} });
    const visible = row.nodes.map(textOf).join(" ");
    assert.ok(visible.includes(`${user}@fixture.invalid:${port}`));
    assert.ok(row.nodes.some(n => n.type === "StateBadge" && n.props.table[n.props.k]?.text === "붙이는 중"));
    assert.ok(row.nodes.some(n => n.type === "a" && textOf(n) === "이어서 붙이기" && String(n.props.href).includes(user)));
    assert.ok(row.nodes.some(n => n.type === "ActionButton" && textOf(n) === "지우기" && n.props.confirmTitle));
  }
});

test("S4 fix3 fingerprint panel keeps the full value only inside its disclosure", () => {
  const value = "SHA256:ABCDEFabcdef" + "x".repeat(25) + "klmnop";
  const ui = mount(["components/fingerprint-match.tsx", ...common], "FingerprintMatch", { algorithm: "ED25519", fingerprint: value });
  const disclosure = ui.nodes.find(n => n.type === "details");
  assert.ok(textOf(disclosure).includes(value));
  assert.equal(disclosure?.props.open, undefined);
  assert.match(src("pages/observe-wizard.tsx"), /fingerprintPreview\(fingerprint\)/);
  assert.doesNotMatch(src("pages/observe-wizard.tsx"), /\{algorithm\} · \{fingerprint\}/);
  assert.match(src("pages/observe-wizard.tsx"), /<AgentChip id=\{result\.agentId\}[^>]*wrapName/);
  assert.match(src("components/common.tsx"), /wrapName \? "\[overflow-wrap:anywhere\]" : "truncate"/);
});

test("S4 fix3 recovery focuses the failing input and keeps the reason until another test starts", async () => {
  const draft = { id: "src", projectId: "test", name: "fixture", agentId: "a", setupPending: true, secretPresent: {},
    connection: { kind: "ssh", target: { host: "fixture.invalid", user: "runner", port: 22,
      auth: { kind: "key-file", path: "/fixture/monitor.pem" } }, log: { kind: "journalctl", service: "orbit-setup" } } };
  for (const [index, reason, action, field, message, replacement] of [
    [0, "resolve-failed", "주소 고치기", "서버 주소", "이 주소를 찾지 못했어요.", "fixed.invalid"],
    [1, "tcp-failed", "포트 고치기", "포트", "SSH 포트에 닿지 않았어요.", "2200"],
    [3, "auth-rejected", "로그인 정보 고치기", "사용자 이름", "서버가 이 로그인 정보를 받지 않았어요.", "deploy"],
    [3, "key-unreadable", "키 파일 경로 고치기", "키 파일 경로", "키 파일을 읽을 권한을 확인해 주세요.", "/fixture/fixed.pem"],
  ] as const) {
    let blocked = true;
    const ui = mount(monitorFiles, "ObserveWizard", { initial: draft, query: new URLSearchParams("step=2&source=src") }, {
      onPost: () => {
        const result = stepReply(true);
        if (blocked) {
          Object.assign(result.steps[index]!, { state: "blocked", reason });
          for (const row of result.steps.slice(index + 1)) Object.assign(row, { state: "skipped", reason: "previous-blocked", hostKey: undefined });
        }
        return result;
      },
      onApi: () => draft,
    });
    ui.click("연결 시험하기");
    await ui.settle();
    ui.click(action);
    assert.equal(ui.focused.at(-1), ui.field(field).id);
    assert.equal(ui.nodes.find(n => n.type === "Field" && n.props.label === field)?.props.error, message);
    ui.change(field, replacement);
    assert.equal(ui.nodes.find(n => n.type === "Field" && n.props.label === field)?.props.error, message);
    blocked = false;
    ui.click("연결 시험하기");
    await ui.settle();
    assert.ok(!ui.nodes.map(textOf).join(" ").includes(message));
  }
});

test("S4 FIN F5 a missing key keeps the common locations next to the input error", async () => {
  const errorMessage = "이 PC 에서 키 파일을 찾지 못했어요";
  const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1"), vault: { ok: true } }, {
    onPost: () => { throw new ApiError(409, { code: "HOLD", message: errorMessage, detail: { field: "path", reason: "key-missing" } }); },
  });
  ui.paste(pasteLabel, "ssh -i /fixture/missing.pem reader@fixture.invalid");
  ui.click("연결 시험하기");
  await ui.settle();
  const input = ui.field("키 파일 경로");
  const group = ui.nodes.find(n => n.type === "Field" && n.props.htmlFor === input.id);
  assert.equal(group?.props.error, errorMessage);
  assert.match(textOf(group), /~\/\.ssh\/나 \.pem 파일을 내려받은 폴더/);
  const describedBy = input["aria-describedby"]?.split(" ");
  assert.deepEqual(describedBy, [`${input.id}-error`, `${input.id}-help`]);
  assert.ok(ui.nodes.some(n => n.props.id === `${input.id}-help` && textOf(n).includes("~/.ssh/")));
  assert.equal(ui.focused.at(-1), input.id);
});

test("S4 the host key row shows both scans and offers SSH tool settings on the third timeout", async () => {
  const draft = { id: "src", projectId: "test", name: "fixture", agentId: "a", setupPending: true,
    connection: { kind: "ssh", target: { host: "fixture.invalid", user: "runner", port: 22, auth: { kind: "agent" } }, log: { kind: "journalctl" } } };
  const timedOut = stepReply(false);
  Object.assign(timedOut.steps[2]!, { reason: "hostkey-timeout", hostKey: undefined });
  let settleFirst!: (value: typeof timedOut) => void;
  const first = new Promise<typeof timedOut>(resolve => { settleFirst = resolve; });
  let calls = 0;
  let retrying = false;
  const ui = mount(monitorFiles, "ObserveWizard", { initial: draft, query: new URLSearchParams("step=2&source=src") }, {
    onGet: () => retrying ? { step: "hostkey", ms: 6100, retrying: true } : { step: "hostkey", ms: 4000 },
    onPost: () => ++calls === 1 ? first : timedOut,
  });
  try {
    ui.click("연결 시험하기");
    await new Promise(resolve => setTimeout(resolve, 800));
    const row = ui.nodes.find(n => n.type === "li" && textOf(n).includes("서버 확인"));
    ui.render();
    const waiting = ui.nodes.find(n => n.type === "li" && n.props["data-state"] === "run");
    assert.ok(row);
    assert.match(textOf(waiting), /서버 확인.*4\.0초.*서버가 보내는 값을 기다리는 중이에요/);
    retrying = true;
    await new Promise(resolve => setTimeout(resolve, 800));
    ui.render();
    const retry = ui.nodes.find(n => n.type === "li" && n.props["data-state"] === "run");
    assert.match(textOf(retry), /서버 확인.*6\.1초.*서버가 천천히 답해요\. 조금 더 기다려요\./);
  } finally { settleFirst(timedOut); await ui.settle(); }
  assert.match(ui.nodes.map(textOf).join(" "), /서버가 값을 보내기 전에 시간이 다 됐어요/);
  for (let attempt = 1; attempt < 3; attempt++) {
    assert.ok(!ui.nodes.some(n => n.type === "Button" && textOf(n) === "SSH 실행 파일 정하기"));
    ui.click("다시 시험");
    await ui.settle();
  }
  ui.click("SSH 실행 파일 정하기");
  assert.equal(ui.focused.at(-1), ui.field("SSH 실행 파일").id);
  assert.ok(ui.nodes.some(n => n.type === "details" && n.props.open === true && textOf(n).includes("SSH 실행 파일 정하기")));
});
test("ORB-431 monitoring paste fills empty fields, preserves manual fields, undoes and clears switched log errors", async () => {
  const wrote: { path: string; body: any }[] = [];
  const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1"), vault: { ok: true } }, {
    onPost: (path, body) => {
      wrote.push({ path, body });
      return path.endsWith("/probe") ? stepReply(true) : { id: "src", name: "fixture", projectId: "test", connection: body.connection };
    },
  });
  ui.click("칸에 직접 쓸게요");
  ui.change("사용자 이름", "manual");
  ui.paste(pasteLabel, "ssh -i /home/dev/key.pem -p 2200 deploy@example.internal");
  assert.equal(ui.field("서버 주소").value, "example.internal");
  assert.equal(ui.field("포트").value, "2200");
  assert.equal(ui.field("사용자 이름").value, "manual");
  assert.match(JSON.stringify(ui.nodes), /이렇게 알아들었어요/);
  assert.match(JSON.stringify(ui.nodes), /사용자 이름.*값.*달라/);
  ui.undo();
  assert.equal(ui.field("서버 주소").value, "");
  assert.equal(ui.field("포트").value, "22");
  assert.equal(ui.field("사용자 이름").value, "manual");
  ui.change("연결 방식", "alias");
  ui.paste(pasteLabel, "Host jumpbox\n HostName j.example");
  assert.equal(ui.field("Host 별칭").value, "jumpbox");
  const fp = "SHA256:" + "E".repeat(43);
  const fingerprint = "3072 SHA256:" + "R".repeat(43) + " host (RSA)\n256 " + fp + " host (ED25519)";
  ui.paste(pasteLabel, fingerprint);
  assert.match(JSON.stringify(ui.nodes), /서버 지문도 같이 붙여 넣었어요/);
  ui.undo();
  assert.doesNotMatch(JSON.stringify(ui.nodes), /서버 지문도 같이 붙여 넣었어요/);
  ui.paste(pasteLabel, "-----BEGIN RSA PRIVATE KEY-----\nprivate-fixture\n-----END RSA PRIVATE KEY-----");
  assert.equal(ui.field(pasteLabel).value, "");
  assert.match(JSON.stringify(ui.nodes), /키 내용은 여기에 붙이지 마세요/);
  assert.doesNotMatch(JSON.stringify(ui.nodes), /private-fixture/);
  ui.paste(pasteLabel, fingerprint);
  ui.click("연결 시험하기");
  await ui.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(wrote.find(w => w.path.endsWith("/probe"))?.body)), { steps: true, read: false, expectedFingerprint: fp });
  assert.equal(wrote.filter(w => w.path.endsWith("/confirm-host")).length, 0);
  ui.click("읽어 보기");
  assert.match(JSON.stringify(ui.nodes), /읽을 대상을 넣어 주세요/);
  ui.change("로그 읽기", "docker-logs");
  assert.doesNotMatch(JSON.stringify(ui.nodes), /읽을 대상을 넣어 주세요/);
  assert.ok(ui.field("컨테이너 이름"));
});

test("S4 manual confirmation sends one confirmation and never echoes the received key into expectedFingerprint", async () => {
  const writes: { path: string; body: any }[] = [];
  let verified = false;
  const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1"), vault: { ok: true } }, {
    projects: [{ id: "test", name: "서울" }],
    onPost: (path, body) => {
      writes.push({ path, body });
      if (path.endsWith("/probe")) return stepReply(verified, body.read);
      if (path.endsWith("/confirm-host")) { verified = true; return {}; }
      return { id: "src", name: "fixture", projectId: "test", connection: body.connection };
    },
    onApi: () => ({}),
  });
  ui.paste(pasteLabel, "ssh -i /home/dev/key.pem deploy@example.internal");
  ui.click("연결 시험하기");
  await ui.settle();
  assert.deepEqual(writes.map(w => w.path), ["/api/observe/sources", "/api/observe/sources/src/probe"]);
  assert.equal(writes[1]!.body.read, false);
  assert.ok(!Object.hasOwn(writes[1]!.body, "expectedFingerprint"));
  const blocked = ui.nodes.find(n => n.type === "Button" && n.children.includes("읽을 것 고르기"));
  assert.equal(blocked?.props.disabled, true);
  ui.click("맞아요, 계속");
  await ui.settle();
  assert.deepEqual(writes.slice(2).map(w => w.path), ["/api/observe/sources/src/confirm-host", "/api/observe/sources/src/probe"]);
  assert.equal(writes[2]!.body.fingerprint, "SHA256:" + "E".repeat(43));
  assert.ok(!Object.hasOwn(writes[3]!.body, "expectedFingerprint"));
  assert.ok(ui.nodes.some(n => n.type === "Why" && n.props.why === "프로젝트는 서울이에요."));
  ui.change("서비스 이름", "shop");
  ui.change("진단 시작", "on");
  assert.match(JSON.stringify(ui.nodes), /진단하면 가린 로그 일부가 모델\(Claude Code·Codex 등\)을 거쳐 그 모델 제공자에게 가요/);
  assert.match(JSON.stringify(ui.nodes), /무인 실행 조건을 확인해 주세요/);
  ui.click("읽어 보기");
  await ui.settle();
  assert.equal(writes.at(-1)?.body.read, true);
});

test("FIN4 leaving monitor setup defaults to keeping the draft, with deletion marked destructive", () => {
  const draft = { ...execSource, setupPending: true, agentId: "a" };
  const ui = mount(monitorFiles, "ObserveWizard", { initial: draft, query: new URLSearchParams("step=2&source=source") });
  ui.click("나중에 하기");
  const title = ui.nodes.find(n => n.type === "AlertDialogTitle");
  assert.equal(textOf(title), "붙이던 서버를 남겨 둘까요?");
  const footer = ui.nodes.find(n => n.type === "AlertDialogFooter");
  assert.equal(footer?.props.className, "flex-col");
  assert.deepEqual(footer?.children.map(textOf), ["남겨 두기", "계속 붙이기", "지우기"]);
  const keep = ui.nodes.find(n => n.type === "Button" && textOf(n) === "남겨 두기");
  const remove = ui.nodes.find(n => n.type === "Button" && textOf(n) === "지우기");
  assert.equal(keep?.props.variant ?? "default", "default");
  assert.equal(remove?.props.variant, "destructive");
  let focused = false;
  let prevented = false;
  keep!.props.ref.current = { focus() { focused = true; } };
  const dialog = ui.nodes.find(n => n.type === "AlertDialogContent");
  dialog?.props.onOpenAutoFocus?.({ preventDefault() { prevented = true; } });
  assert.ok(prevented && focused);
});

test("S4 fix5 a pasted matching fingerprint finishes the read and recovers a delayed save", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const fp = "SHA256:" + "E".repeat(43);
  const writes: { path: string; body: any }[] = [];
  let resolveOldSave!: (value: unknown) => void;
  const oldSave = new Promise<unknown>(resolve => { resolveOldSave = resolve; });
  let saves = 0;
  const finished = { id: "src", name: "fixture", agentId: "a", projectId: "test", hostKey: { fingerprint: fp }, lastReadAt: new Date(1).toISOString(),
    metricsEnabled: true, sample: { cpu: 10, memory: 20, disk: 30 } };
  const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1"), vault: { ok: true } }, {
    onPost: (path, body) => {
      writes.push({ path, body });
      if (path.endsWith("/probe")) return stepReply(true, body.read);
      if (path.endsWith("/finish-setup")) return ++saves === 1 ? oldSave : finished;
      return { id: "src", name: "fixture", projectId: "test", connection: body.connection };
    },
    onApi: () => ({}),
    onGet: path => path.endsWith("/probe") ? { step: "save-metrics", ms: 650 } : { sources: [] },
  });
  const text = () => ui.nodes.map(textOf).join(" ");
  ui.paste(pasteLabel, `ssh -i /fixture/mock.pem deploy@fixture.invalid\n256 ${fp} (ED25519)`);
  ui.click("연결 시험하기");
  await ui.settle();
  assert.equal(writes[1]!.body.expectedFingerprint, fp);
  assert.equal(writes[1]!.body.read, false);
  ui.change("서비스 이름", "shop");
  ui.click("읽어 보기");
  await ui.settle();
  assert.equal(writes[2]!.body.read, true);
  assert.equal(writes.some(w => w.path.endsWith("/confirm-host")), false);
  assert.match(text(), /로그를 읽었어요/);
  ui.click("연결 저장");
  t.mock.timers.tick(1000);
  await ui.settle();
  assert.match(text(), /CPU·메모리·디스크 수치를 기다리고 있어요/);
  assert.match(text(), /1\.0초/);
  assert.doesNotMatch(text(), /로그를 읽었어요|로그를 읽고 있어요/);
  assert.equal(ui.nodes.find(n => n.type === "Button" && n.children.includes("연결 저장"))?.props.disabled, true);
  t.mock.timers.tick(75_000);
  await ui.settle();
  assert.match(text(), /시간 안에.*마치지 못했어요/);
  resolveOldSave(finished);
  await ui.settle();
  assert.doesNotMatch(text(), /연결을 마쳤어요/, "a late reply does not jump away from the retry");
  ui.click("다시 읽기");
  await ui.settle();
  assert.match(text(), /fixture 연결을 마쳤어요/);
  assert.match(text(), /CPU 10%.*메모리 20%.*디스크 30%/);
});

test("S4 FIN D2-3 metric key change reports the successful log and sends the user back to server confirmation", async () => {
  const fp = "SHA256:" + "E".repeat(43);
  const writes: { path: string; body: any }[] = [];
  let changed = false;
  const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1"), vault: { ok: true } }, {
    onPost: (path, body) => {
      writes.push({ path, body });
      if (path.endsWith("/finish-setup")) {
        changed = true;
        throw new ApiError(409, { code: "HOLD", message: "로그는 읽었어요. CPU · 메모리 · 디스크 수치는 읽지 못했어요.",
          detail: { reason: "metrics-host-changed", next: "host-changed" } });
      }
      if (path.endsWith("/probe")) {
        const reply = stepReply(!changed, body.read);
        if (changed) Object.assign(reply.steps[2]!, { reason: "host-changed", hostKey: { algorithm: "ED25519", fingerprint: "SHA256:" + "R".repeat(43) } });
        return reply;
      }
      return { id: "src", name: "fixture", projectId: "test", connection: body.connection };
    },
    onApi: () => ({}),
  });
  ui.paste(pasteLabel, `ssh -i /fixture/mock.pem deploy@fixture.invalid\n256 ${fp} (ED25519)`);
  ui.click("연결 시험하기");
  await ui.settle();
  ui.change("서비스 이름", "shop");
  ui.click("읽어 보기");
  await ui.settle();
  ui.click("연결 저장");
  await ui.settle();
  const shown = () => ui.nodes.map(textOf).join(" ");
  assert.match(shown(), /로그는 읽었어요\. CPU · 메모리 · 디스크 수치는 읽지 못했어요\./);
  assert.match(shown(), /저장한 지문과 달라요/);
  assert.doesNotMatch(shown(), /연결을 마쳤어요|서버에서 읽기 결과를 받지 못했어요/);
  ui.click("서버 다시 확인");
  await ui.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(writes.at(-1)?.body)), { steps: true, read: false });
  assert.equal(writes.filter(w => w.path.endsWith("/finish-setup")).length, 1);
  assert.equal(writes.filter(w => w.path.endsWith("/confirm-host")).length, 0);
  assert.match(shown(), /로그인 · 건너뜀/);
  assert.ok(!ui.nodes.some(n => n.type === "Button" && n.children.includes("연결 저장")));
});

test("S4 FIN3 copy shows the budget link without advancing a blocked SSH wizard", async () => {
  const steps = ["resolve", "tcp", "hostkey", "auth", "read"].map(step => step === "resolve"
    ? { step, state: "blocked", reason: "admission-blocked", admission: "BUDGET_HARD", ms: 0, problemNext: "retry" }
    : { step, state: "skipped", reason: "previous-blocked", ms: 0, problemNext: null });
  const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1"), vault: { ok: true } }, {
    onPost: (path, body) => path.endsWith("/probe") ? { steps } : { id: "src", name: "fixture", projectId: "test", connection: body.connection },
  });
  ui.paste(pasteLabel, "ssh -i /fixture/mock.pem deploy@fixture.invalid");
  ui.click("연결 시험하기");
  await ui.settle();
  const shown = ui.nodes.map(textOf).join(" ");
  assert.match(shown, /연결을 시험하지 못했어요\./);
  assert.match(shown, /예산 한도에 닿았어요\./);
  const link = ui.nodes.find(n => n.type === "a" && n.children.includes("예산 보기"));
  assert.equal(link?.props.href, "#/budget");
  assert.equal(link?.props.target, "_blank");
  assert.equal(ui.nodes.find(n => n.type === "Button" && n.children.includes("읽을 것 고르기"))?.props.disabled, true);
});

test("S4 FIN3 D4-2 keeps created and updated issues visible after a partial save and retry", async t => {
  const created = "이슈 1건을 만들었어요";
  const updated = "이미 있는 이슈 1건에 횟수를 더했어요";
  for (const scenario of [
    { label: "created issue, no new errors on retry", first: [1, 0], retry: [0, 0], retryIds: [], partial: created, completion: created },
    { label: "new issue and one more occurrence on retry", first: [1, 0], retry: [1, 1], retryIds: ["work-new", "work-first"], partial: created, completion: "이슈 2건을 만들었어요" },
    { label: "updated issue, no new errors on retry", first: [0, 1], retry: [0, 0], retryIds: [], partial: updated, completion: updated },
    { label: "updated issue counted again and a new issue on retry", first: [0, 1], retry: [1, 1], retryIds: ["work-new", "work-first"], partial: updated,
      completion: "이슈 1건을 만들고, " + updated },
  ]) await t.test(scenario.label, async () => {
    const fp = "SHA256:" + "E".repeat(43);
    let saves = 0;
    const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1"), vault: { ok: true } }, {
      onPost: (path, body) => {
        if (path.endsWith("/probe")) return stepReply(true, body.read);
        if (path.endsWith("/finish-setup")) {
          if (++saves === 1) throw new ApiError(409, { code: "HOLD", message: "로그는 읽었어요. CPU · 메모리 · 디스크 수치는 읽지 못했어요.",
            detail: { reason: "metrics-host-changed", next: "host-changed", created: scenario.first[0], updated: scenario.first[1], issueIds: ["work-first"] } });
          return { id: "src", name: "fixture", agentId: "a", projectId: "test", hostKey: { fingerprint: fp },
            lastReadAt: new Date(1).toISOString(), readResult: { created: scenario.retry[0], updated: scenario.retry[1], lines: 5, more: false, issueIds: scenario.retryIds } };
        }
        return { id: "src", name: "fixture", projectId: "test", connection: body.connection };
      },
      onApi: () => ({}),
    });
    const shown = () => ui.nodes.map(textOf).join(" ");
    const issueLink = () => ui.nodes.find(n => n.type === "a" && n.children.includes("이슈 보기"));
    ui.paste(pasteLabel, `ssh -i /fixture/mock.pem deploy@fixture.invalid\n256 ${fp} (ED25519)`);
    ui.click("연결 시험하기");
    await ui.settle();
    ui.change("서비스 이름", "shop");
    ui.click("읽어 보기");
    await ui.settle();
    ui.click("연결 저장");
    await ui.settle();
    assert.match(shown(), /수치는 읽지 못했어요/);
    assert.doesNotMatch(shown(), /연결을 마쳤어요/);
    assert.ok(shown().includes(scenario.partial), "partial save shows the persisted issue count");
    assert.equal(issueLink()?.props.href, "#/work/work-first");
    assert.equal(issueLink()?.props.target, "_blank", "opening the issue keeps the setup draft in this tab");
    ui.click("서버 다시 확인");
    await ui.settle();
    ui.click("읽어 보기");
    await ui.settle();
    ui.click("연결 저장");
    await ui.settle();
    assert.match(shown(), /연결을 마쳤어요/);
    assert.ok(shown().includes(scenario.completion), "completion includes earlier issues once");
    assert.doesNotMatch(shown(), /새 에러가 없어요/);
    if (!scenario.completion.includes(updated)) assert.doesNotMatch(shown(), /횟수를 더했어요/);
    assert.equal(issueLink()?.props.href, scenario.retryIds.length === 0 ? "#/work/work-first" : "#/work?project=test&monitoring=1&sourceId=src");
  });
});

test("RF2 clears SSH credentials during a pending create, patch or vault write and asks for them again on failure", async () => {
  for (const stage of ["POST", "PATCH", "PUT"]) {
    const kind = stage === "PATCH" ? "key-content" : "password";
    const label = kind === "password" ? "SSH 비밀번호" : "개인 키 내용";
    const secret = kind === "password" ? "fixture-ssh-password" : "fixture-key-content";
    const draft = { id: "src", name: "fixture", projectId: "test", setupPending: true,
      connection: { kind: "ssh", target: { host: "fixture.invalid", user: "reader", port: 22, auth: { kind } }, log: { kind: "journalctl" } } };
    let pendingStage = "";
    let rejectWrite!: (error: Error) => void;
    const wait = new Promise<never>((_, reject) => { rejectWrite = reject; });
    const ui = mount(monitorFiles, "ObserveWizard", {
      query: new URLSearchParams("step=1"), vault: { ok: true }, ...(stage === "PATCH" ? { initial: draft } : {}),
    }, {
      onPost: (path, body) => {
        assert.equal(path, "/api/observe/sources");
        assert.ok(!JSON.stringify(body).includes(secret));
        if (stage === "POST") pendingStage = "POST";
        return stage === "POST" ? wait : draft;
      },
      onApi: (method, path, body) => {
        assert.equal(method, stage);
        if (method === "PUT") {
          assert.ok(path.endsWith("/secret"));
          assert.equal(body.value, secret);
        } else assert.ok(!JSON.stringify(body).includes(secret));
        pendingStage = method;
        return wait;
      },
    });
    if (stage !== "PATCH") {
      ui.click("칸에 직접 쓸게요");
      ui.change("서버 주소", "fixture.invalid");
      ui.change("사용자 이름", "reader");
      ui.change("로그인 방법", kind);
    }
    ui.change(label, secret);
    ui.click("연결 시험하기");
    await ui.settle();
    try {
      assert.equal(pendingStage, stage, "the request is still pending");
      assert.equal(ui.field(label).value, "", stage);
    }
    finally {
      rejectWrite(new Error("fixture write failed"));
      await ui.settle();
    }
    assert.equal(ui.field(label).value, "", stage);
    assert.match(ui.nodes.map(textOf).join(" "), /다시 넣어 주세요/, stage);
  }
});

test("RF2 retesting the server with a new key discards the old fingerprint comparison", async () => {
  const a = "SHA256:" + "E".repeat(43);
  const b = "SHA256:" + "B".repeat(43);
  let fingerprint = a;
  const confirmed: string[] = [];
  const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1"), vault: { ok: true } }, {
    onPost: (path, body) => {
      if (path.endsWith("/confirm-host")) { confirmed.push(body.fingerprint); return {}; }
      if (path.endsWith("/probe")) {
        const reply = stepReply(confirmed.length > 0);
        reply.steps[2]!.hostKey!.fingerprint = fingerprint;
        return reply;
      }
      return { id: "src", name: "fixture", projectId: "test", connection: body.connection };
    },
  });
  ui.paste(pasteLabel, "ssh -i /fixture/key.pem reader@fixture.invalid");
  ui.click("연결 시험하기");
  await ui.settle();
  const field = "서버 관리자나 AWS에서 받은 지문";
  ui.paste(field, a);
  const visible = () => ui.nodes.map(textOf).join(" ");
  assert.match(visible(), /붙여 넣은 값과 서버가 보낸 값이 같아요/);
  ui.click("이전");
  fingerprint = b;
  ui.click("연결 시험하기");
  await ui.settle();
  assert.equal(ui.field(field).value, "");
  assert.doesNotMatch(visible(), /같아요/);
  assert.match(visible(), new RegExp(b));
  assert.deepEqual(confirmed, []);
  ui.click("맞아요, 계속");
  await ui.settle();
  assert.deepEqual(confirmed, [b]);
  ui.click("이전");
  assert.match(visible(), /처음 붙을 때 확인했어요/);
  assert.doesNotMatch(visible(), /붙여 넣은 값과 같아요/);
});

test("ORB-412 SSH wizard returns focus to the user error and makes no write for duplicate credentials", () => {
  const password = "fixture-password-as-user";
  let writes = 0;
  const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1"), vault: { ok: true } },
    { onPost: () => { writes++; }, onApi: () => { writes++; } });
  ui.click("칸에 직접 쓸게요");
  ui.change("서버 주소", "example.invalid");
  ui.change("로그인 방법", "password");
  ui.change("사용자 이름", password);
  ui.change("SSH 비밀번호", password);
  ui.click("연결 시험하기");
  assert.equal(writes, 0);
  assert.equal(ui.field("사용자 이름").value, "");
  assert.equal(ui.field("SSH 비밀번호").value, "");
  assert.match(JSON.stringify(ui.nodes), /사용자 이름과 SSH 비밀번호가 같아요/);
  assert.doesNotMatch(JSON.stringify(ui.nodes), new RegExp(password));
});

test("ORB-367 required fields have local validation and project selection explains the disabled monitor agent", () => {
  const ui = mount(monitorFiles, "ObserveWizard", { query: new URLSearchParams("step=1") },
    { projects: [{ id: "test", name: "test" }, { id: "other", name: "other" }] });
  assert.equal(ui.field("맡을 에이전트").disabled, true);
  assert.match(JSON.stringify(ui.nodes), /프로젝트를 먼저 골라 주세요/);
  ui.click("칸에 직접 쓸게요");
  ui.click("연결 시험하기");
  assert.equal(ui.field("서버 주소")["aria-required"], true);
  assert.equal(ui.field("서버 주소")["aria-invalid"], true);
  assert.equal(ui.field("맡을 에이전트")["aria-invalid"], true);
  assert.match(JSON.stringify(ui.nodes), /서버 주소를 넣어 주세요/);
  assert.match(JSON.stringify(ui.nodes), /맡을 에이전트를 골라 주세요/);
});

test("ORB-431 Jenkins paste strips credentials, leaves manual job intact and undoes safely", () => {
  const ui = mount(["components/deploy.tsx", ...common], "TargetEditor", { projectId: "test", target: existingTarget });
  ui.change("고정 job", "manual");
  ui.paste("Jenkins 주소", "https://credential-user:credential-token@jenkins.example/ci/job/app/build");
  assert.equal(ui.field("Jenkins 주소").value, "https://jenkins.example/ci");
  assert.equal(ui.field("고정 job").value, "manual");
  assert.match(JSON.stringify(ui.nodes), /주소에 든 로그인 정보는 지웠어요/);
  assert.doesNotMatch(JSON.stringify(ui.nodes), /credential-(user|token)/);
  ui.undo();
  assert.equal(ui.field("Jenkins 주소").value, "");
  assert.equal(ui.field("고정 job").value, "manual");
});

test("ORB-431 SSH execution form applies and undoes a host block", () => {
  const ui = mount(["pages/exec-add.tsx", ...wizardParts], "SshLocation", { query: new URLSearchParams("kind=ssh") });
  ui.paste("호스트", "Host build\n HostName build.example\n User runner\n Port 2200");
  assert.equal(ui.field("호스트").value, "build.example");
  assert.equal(ui.field("사용자").value, "runner");
  assert.equal(ui.field("포트").value, "2200");
  ui.undo();
  assert.equal(ui.field("호스트").value, "");
  assert.equal(ui.field("사용자").value, "");
  assert.equal(ui.field("포트").value, "");
});

test("ORB-431 blur normalizes a typed Jenkins job URL and undo preserves later edits", () => {
  const ui = mount(["components/deploy.tsx", ...common], "TargetEditor", { projectId: "test", target: existingTarget });
  ui.focus("Jenkins 주소");
  ui.change("Jenkins 주소", "https://jenkins.example/ci/job/folder/job/app/configure");
  ui.blur("Jenkins 주소");
  assert.equal(ui.field("Jenkins 주소").value, "https://jenkins.example/ci");
  assert.equal(ui.field("고정 job").value, "folder/app");
  ui.change("고정 job", "manual");
  ui.undo();
  assert.equal(ui.field("Jenkins 주소").value, "");
  assert.equal(ui.field("고정 job").value, "manual");
});

test("S5 wizard handles a credential-bearing job URL and one click runs draft → vault → read-only test", async () => {
  const calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const props = { projectId: "test", requestedStep: "1", back: "#/projects/test" };
  const io = async (method: string, path: string, body: Record<string, unknown>) => {
    calls.push({ method, path, body });
    if (method === "PUT") return { version: Number(body.version) + 1 };
    if (path.endsWith("/verify")) return {
      checks: [], verification: { configHash: "fingerprint", parameters: [{ name: "PASSWORD", type: "secret" }], steps: ["reach", "auth", "job", "parameters"].map(step => ({ step, state: "ok", reason: "ok" })) },
    };
    return { ...body, id: "target", version: 1, parameters: {}, artifact: null };
  };
  const ui = mount(jenkins, "DeployWizard", props, { overrides: { "@/lib/api": { enc: encodeURIComponent, api: io, post: (path: string, body: Record<string, unknown>) => io("POST", path, body) } } });
  const button = (label: string) => ui.nodes.find(n => n.type === "Button" && n.children.includes(label))!;
  ui.paste("job 주소 붙여 넣기", "https://url-user:url-token@ci.example/job/a/job/b/?private=value");
  assert.equal(ui.field("Jenkins 주소").value, "https://ci.example");
  assert.equal(ui.field("job").value, "a/b");
  assert.match(JSON.stringify(ui.nodes), /주소에 든 로그인 정보는 지웠어요/);
  assert.doesNotMatch(JSON.stringify(ui.nodes), /url-user|url-token|private=value/);
  ui.change("대상 이름", "staging");
  button("로그인 정보 넣기").props.onClick();
  assert.match(ui.location.hash, /step=2/);
  props.requestedStep = "2";
  ui.render();
  ui.paste("Jenkins 사용자 이름", " deploy-user ");
  ui.paste("API 토큰", " \r\n vault-only-credential \n ");
  const field = ui.field("API 토큰");
  assert.equal(field.type, "password");
  const testButton = button("연결 시험");
  assert.equal(testButton.props.disabled, false);
  testButton.props.onClick();
  testButton.props.onClick(); // A queued duplicate click must not re-create the target.
  assert.equal(field.ref.current.value, "");
  await new Promise<void>(resolve => setImmediate(resolve));
  ui.render();
  assert.deepEqual(calls.map(c => [c.method, c.path]), [["POST", "/api/deploy/targets"], ["PUT", "/api/deploy/targets/target/secret"], ["PUT", "/api/deploy/targets/target/secret"], ["POST", "/api/deploy/targets/target/verify"]]);
  assert.deepEqual({ ...calls[2]!.body }, { field: "token", value: "vault-only-credential", version: 2 });
  assert.deepEqual({ ...calls[3]!.body }, { version: 3, preview: true });
  assert.doesNotMatch(JSON.stringify(ui.nodes), /vault-only-credential|deploy-user/);
  assert.equal(ui.nodes.filter(n => n.props["data-state"] === "ok").length, 4);
  assert.ok(button("보낼 값 정하기"));
  props.requestedStep = "3";
  ui.render();
  const secret = ui.nodes.find(n => n.props.role === "row" && JSON.stringify(n).includes("PASSWORD"));
  assert.ok(secret);
  assert.doesNotMatch(JSON.stringify(secret), /"type":"(Input|select|Textarea)"/);
});

test("FIN4 Jenkins completion distinguishes reserved-only jobs, jobs with rules, and app check opt-out", async t => {
  for (const ruleCount of [0, 1]) await t.test(`${ruleCount} user rules`, async () => {
    const props = { projectId: "test", requestedStep: "1", back: "#/projects/test" };
    let target: Record<string, unknown>;
    const io = async (method: string, path: string, body: Record<string, unknown>) => {
      if (method === "PUT") return { version: Number(body.version) + 1 };
      if (method === "PATCH") return target = { ...target, ...body };
      if (path.endsWith("/verify")) return body.preview ? {
        checks: [{ id: "artifact", status: "off", required: false }],
        verification: { configHash: "proof", parameters: [{ name: "NOTE", type: "string" }],
          steps: ["reach", "auth", "job", "parameters"].map(step => ({ step, state: "ok" })) },
      } : target;
      return target = { ...body, id: "target", version: 1, parameters: {}, artifact: null };
    };
    const ui = mount(jenkins, "DeployWizard", props, { overrides: { "@/lib/api": {
      enc: encodeURIComponent, api: io, post: (path: string, body: Record<string, unknown>) => io("POST", path, body),
    } } });
    ui.paste("job 주소 붙여 넣기", "https://ci.example/job/release/");
    ui.change("대상 이름", "staging");
    props.requestedStep = "2";
    ui.render();
    ui.paste("Jenkins 사용자 이름", "fixture-user");
    ui.paste("API 토큰", "fixture-token");
    ui.click("연결 시험");
    await ui.settle();
    props.requestedStep = "3";
    ui.render();
    if (ruleCount) {
      ui.change("보낼 매개변수 규칙(JSON)", '{"NOTE":{"kind":"string","max":80}}');
      ui.change("앱 확인 파일", "orbit-deploy.json");
    }
    ui.click("배포 대상 저장");
    await ui.settle();
    assert.match(ui.location.hash, /step=4/);
    const rows = ui.nodes.find(n => n.type === "dl");
    const row = (label: string) => {
      const found = rows?.children.flat().find(n => textOf(n).includes(label));
      assert.ok(found, label);
      return textOf(found);
    };
    if (ruleCount) {
      assert.match(row("job"), /release · 매개변수 1개의 규칙을 정했어요\./);
      assert.match(row("앱 확인"), /예정 .*orbit-deploy\.json/);
    } else {
      assert.match(row("job"), /release · 보낼 값은 ORBIT_COMMIT과 ORBIT_DEPLOYMENT_ID 둘이에요\./);
      // #436 가 6: 줄 이름이 이미 「앱 확인」이고 표지가 「안 씀」이라 「앱 확인 안 함」을 되풀이하지 않고, 무엇을 확인하는지 말한다
      assert.match(row("앱 확인"), /안 씀 .*쓰지 않아요\. 빌드가 성공했는지만 확인해요\./);
      assert.doesNotMatch(row("앱 확인"), /앱 확인 안 함/);
      assert.doesNotMatch(row("앱 확인"), /미확인/);
    }
  });
});

test("S5 vault failure clears the input and stops before verify without showing raw errors", async () => {
  const props = { projectId: "test", requestedStep: "1", back: "#/projects/test" };
  const calls: string[] = [];
  const ui = mount(jenkins, "DeployWizard", props, { overrides: { "@/lib/api": {
    ApiError, enc: encodeURIComponent,
    async post(path: string, body: Record<string, unknown>) {
      calls.push(path);
      return { ...body, id: "target", version: 1, parameters: {}, artifact: null };
    },
    async api(_method: string, path: string, body: Record<string, unknown>) {
      calls.push(path);
      if (body.field === "token") throw new ApiError(409, { code: "HOLD", message: "VAULT_UNAVAILABLE: fake-private-token" });
      return { version: 2 };
    },
  } } });
  ui.paste("job 주소 붙여 넣기", "https://ci.example/job/example/");
  ui.change("대상 이름", "staging");
  props.requestedStep = "2";
  ui.render();
  ui.paste("Jenkins 사용자 이름", "fixture-user");
  ui.paste("API 토큰", "fake-private-token");
  ui.nodes.find(n => n.type === "Button" && n.children.includes("연결 시험"))!.props.onClick();
  await new Promise<void>(resolve => setImmediate(resolve));
  ui.render();
  assert.deepEqual(calls, ["/api/deploy/targets", "/api/deploy/targets/target/secret", "/api/deploy/targets/target/secret"]);
  assert.match(JSON.stringify(ui.nodes), /시크릿 저장소를 쓸 수 없어요/);
  assert.doesNotMatch(JSON.stringify(ui.nodes), /fake-private-token|보낼 값 정하기/);
  assert.equal(ui.field("API 토큰").ref.current.value, "");
  assert.equal(ui.nodes.filter(n => n.props["data-state"] === "ok").length, 0);
  assert.equal(ui.nodes.filter(n => n.props["data-state"] === "fail").length, 1);
});

test("RF1 F3 missing job recovery opens step one and focuses the job path", async () => {
  for (const [step, reason, label, field] of [
    ["job", "job-not-found", "job 주소 고치기", "job"],
    ["reach", "unreachable", "주소 고치기", "Jenkins 주소"],
  ]) {
    const props = { projectId: "test", requestedStep: "2", back: "#/projects/test", initialTarget: {
      ...existingTarget, name: "staging", endpoint: "https://ci.example", job: "old",
      version: 3, credentialRevision: 2, configHash: null, secrets: { username: true, token: true },
    } };
    let tested = 0;
    const ui = mount(jenkins, "DeployWizard", props, { runEffects: true, onPost: () => {
      tested++;
      throw new ApiError(409, { code: "HOLD", message: "시험을 마치지 못했어요.", detail: { steps: [{ step, state: "blocked", reason }] } });
    } });
    ui.click("연결 시험");
    await ui.settle();
    assert.ok(ui.nodes.some(n => n.type === "Button" && textOf(n) === "다시 시험"));
    ui.click(label!);
    assert.match(ui.location.hash, /step=1/);
    props.requestedStep = "1";
    ui.render();
    assert.equal(ui.focused.at(-1), ui.field(field!).id);
    assert.equal(tested, 1);
  }
});
