import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { loose, ready, src, type Node } from "./home-render.ts";
import * as observe from "../../ui/src/lib/observe.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as deployGuide from "../../ui/src/lib/deploy-guide.ts";
import * as folders from "../../ui/src/lib/folders.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as plain from "../../ui/src/lib/plain.ts";

type StateSetter = (value: unknown | ((old: unknown) => unknown)) => void;
function mount(files: string[], entry: string, props: Record<string, unknown> = {}) {
  const contexts = new Map<string, { slots: unknown[]; index: number }>();
  let current = { slots: [] as unknown[], index: 0 };
  const react = {
    useState: (initial: unknown): [unknown, StateSetter] => {
      const { slots, index } = current;
      current.index++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
    },
    useRef: (initial: unknown) => react.useState(() => ({ current: initial }))[0],
    useEffect() {},
    useId: () => "field-",
    cloneElement: (node: Node, props: Node["props"]): Node => ({ ...node, props: { ...node.props, ...props } }),
  };
  const mocks: Record<string, unknown> = {
    react, "@/lib/observe": observe, "@/lib/form-why": formWhy, "@/lib/plain": plain, "@/lib/empty": empty,
    "@/lib/deploy-guide": deployGuide, "@/lib/store": { useStore: () => null }, "@/lib/folders": folders,
    "@/lib/api": { enc: encodeURIComponent },
    "@/components/observe-metrics": { defaultMetrics: () => ({ enabled: true }) },
    "@/hooks/use-directory": { useDir: () => ({ projects: [{ id: "test", name: "test" }], agents: [{ id: "a", projectId: "test", name: "monitor", status: "active", role: "ops" }] }) },
    "@/hooks/use-api": { useApi: () => ready(undefined) },
    "@/components/common": { ...loose, Field: "Field", fieldAria: (id: string) => ({ id }) },
    cn: { cn: () => "" },
  };
  const aliases = Object.fromEntries(files.map((file) => ["@/" + file.replace(/\.(ts|tsx)$/, ""), file]));
  const modules = new Map<string, Record<string, any>>();
  const load = (file: string) => {
    if (modules.has(file)) return modules.get(file)!;
    const module = { exports: {} as Record<string, any> };
    const code = src(file) + (file === files[0] ? "\nexport { " + entry + " };" : "");
    runInNewContext(transformSync(code, { loader: file.endsWith(".tsx") ? "tsx" : "ts", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
      module, exports: module.exports, Fragment: "Fragment", URL, console,
      requestAnimationFrame() {},
      jsx: (type: Node["type"], props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children }),
      require: (name: string) => {
        const key = name.startsWith("./") ? "@/" + file.slice(0, file.lastIndexOf("/") + 1) + name.slice(2) : name;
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
        if (!contexts.has(path)) contexts.set(path, { slots: [], index: 0 });
        current = contexts.get(path)!;
        current.index = 0;
        return walk(n.type({ ...n.props, children: n.children }), path + ".render");
      }
      nodes.push(n);
      walk(n.children, path);
    };
    walk({ type: load(files[0]!)[entry], props, children: [] }, "root");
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
    field(label).onPaste({ clipboardData: { getData: () => text }, preventDefault: () => { stopped = true; } });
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
  const advance = () => {
    nodes.find(n => n.type === "form")!.props.onSubmit({ preventDefault() {} });
    render();
  };
  render();
  return { nodes, field, paste, change, focus, blur, undo, advance, render };
}

const common = ["lib/paste-connect.ts", "lib/connect-paste-fields.ts", "components/connect-paste.tsx"];
test("ORB-431 monitoring paste fills empty fields, preserves manual fields, undoes and clears switched log errors", () => {
  const ui = mount(["pages/observe.tsx", ...common], "AddSource", { onNotice() {} });
  ui.nodes.find(n => n.type === "Button" && n.children.includes(" 소스 추가"))!.props.onClick();
  ui.render();
  ui.change("소스 이름", "fixture");
  ui.advance();
  ui.change("사용자 이름", "manual");
  ui.paste("서버 주소", "ssh -i /home/dev/key.pem -p 2200 deploy@example.internal");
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
  ui.paste("Host 별칭", "Host jumpbox\n HostName j.example");
  assert.equal(ui.field("Host 별칭").value, "jumpbox");
  ui.advance();
  assert.match(JSON.stringify(ui.nodes), /서비스 이름을 넣어 주세요/);
  ui.change("로그 읽기", "docker-logs");
  assert.doesNotMatch(JSON.stringify(ui.nodes), /서비스 이름을 넣어 주세요/);
  ui.change("컨테이너 이름", "app");
  ui.advance();
  const fp = "SHA256:" + "E".repeat(43);
  ui.paste("알고 있는 서버 지문 (선택)", "3072 SHA256:" + "R".repeat(43) + " host (RSA)\n256 " + fp + " host (ED25519)");
  assert.equal(ui.field("알고 있는 서버 지문 (선택)").value, fp);
  ui.undo();
  assert.equal(ui.field("알고 있는 서버 지문 (선택)").value, "");
  ui.paste("알고 있는 서버 지문 (선택)", "-----BEGIN RSA PRIVATE KEY-----\nprivate-fixture\n-----END RSA PRIVATE KEY-----");
  assert.equal(ui.field("알고 있는 서버 지문 (선택)").value, "");
  assert.match(JSON.stringify(ui.nodes), /키 내용은 여기에 붙이지 마세요/);
  assert.doesNotMatch(JSON.stringify(ui.nodes), /private-fixture/);
});

test("ORB-431 Jenkins paste strips credentials, leaves manual job intact and undoes safely", () => {
  const ui = mount(["components/deploy.tsx", ...common], "TargetEditor", { projectId: "test" });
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
  const ui = mount(["pages/exec.tsx", "components/spec-form.tsx", ...common], "AddLocation");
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
  const ui = mount(["components/deploy.tsx", ...common], "TargetEditor", { projectId: "test" });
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
