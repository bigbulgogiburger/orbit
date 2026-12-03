import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { ApiError } from "../../ui/src/lib/api.ts";
import { connectPasteForTest } from "../helpers/connect-paste.ts";
import { fieldAria } from "../helpers/field-mock.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const connectPaste = connectPasteForTest(req);
const project = { id: "project", name: "운영 프로젝트", mode: "sm", archived: false, repos: [{ id: "repo" }] };
const source = { id: "source", projectId: project.id, agentId: "ops", name: "정상 SSH 소스", status: "ok", catchingUp: true,
  lastReadAt: new Date().toISOString(), problem: null, pendingHost: null, hostKey: { fingerprint: "fixture" },
  connection: { kind: "ssh", target: { alias: "fixture" }, log: { kind: "tail", path: "/logs/app", lines: 100 } } };
const listed = { sources: [source], skipped: 1 };
const brains = { data: { brains: [] }, error: null, reload() {} };
const part = ({ children, title, description }: Record<string, unknown>) => React.createElement("div", {}, title, description, children);
const parts = new Proxy({
  fieldAria,
  SELECT_CLASS: "fixture-select",
  // ORB-510 R13: 배포 칸 고르기는 공용 NativeSelect - 안쪽은 그대로 select · option 이다.
  NativeSelect: ({ className: _className, ...props }: Record<string, unknown>) => React.createElement("select", props),
  NativeSelectOption: (props: Record<string, unknown>) => React.createElement("option", props),
  StateBadge: ({ k, table }: { k: string; table: Record<string, { text: string }> }) => React.createElement("span", {}, table[k]?.text),
  Why: () => null,
} as Record<string, unknown>, { get: (o, key: string) => o[key] ?? part });

function render(file: string, name: string, props: Record<string, unknown>, role = "owner") {
  const path = new URL(`../../ui/src/${file}`, import.meta.url);
  const extra = name === "TargetEditor" ? "\nexport { TargetEditor };" : "";
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(transformSync(readFileSync(path, "utf8") + extra, { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
    module, exports: module.exports, URLSearchParams,
    require(key: string) {
      if (key === "@/hooks/use-api") return { useNow: () => Date.now(), useApi: (url: string | null) => ({ reload() {}, error: null, data:
        url?.startsWith("/api/observe/sources") ? listed : url?.startsWith("/api/deploy/targets")
          ? { targets: [], defaultTargetId: null, canApprove: true, canConfigure: true }
          : url === "/api/brains" ? brains.data : undefined }) };
      if (key === "@/hooks/use-directory") return { useDir: () => ({ ready: true, projects: [project], agents: [], projectOf: () => project, personName: () => "owner" }) };
      if (key === "@/hooks/use-permit") return { usePermit: () => ({ why: () => null }) };
      if (key === "@/lib/store") return { sessionStore: {}, useStore: () => ({ person: { id: "owner", role } }), bumpChange() {}, openCreate() {} };
      if (key === "@/lib/api") return { ApiError, enc: encodeURIComponent };
      if (key === "@/pages/observe-template") return { CLOUD_NAMES: {}, CLOUD_CLI: {}, CliNotice: () => null };
      if (key === "@/components/connect-paste") return connectPaste;
      if (key.startsWith("@/components/")) return parts;
      if (key.startsWith("@/lib/")) return req(new URL(`../../ui/src/${key.slice(2)}.ts`, import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1"));
      if (key === "lucide-react") return new Proxy({}, { get: () => () => null });
      return req(key);
    },
  });
  return renderToStaticMarkup(React.createElement(module.exports[name], props));
}

test("ORB-352 monitoring renders healthy sources, progress and one skipped-source notice", () => {
  const html = render("pages/observe.tsx", "ObservePage", {}, "viewer");
  assert.match(html, /정상 SSH 소스/);
  assert.match(html, /밀린 로그 따라잡는 중/);
  assert.equal((html.match(/설정을 읽지 못한 소스/g) ?? []).length, 1);
});

test("ORB-352 deployment SSH selector dereferences only healthy connections", () => {
  const html = render("components/deploy.tsx", "TargetEditor", { projectId: project.id, reload() {}, target: {
    id: "target", name: "배포", endpoint: "http://127.0.0.1:8080", job: "app", transport: { kind: "ssh-tunnel", sourceId: source.id }, parameters: {},
  } });
  assert.match(html, /정상 SSH 소스/);
  assert.match(html, /value="source"/);
});

test("ORB-352 deployment panel and operations setup show a skipped-source notice without crashing", () => {
  for (const [file, name, props] of [
    ["components/deploy.tsx", "DeployPanel", { projectId: project.id, settings: true }],
    ["components/first-setup.tsx", "OperatingSetup", { brains }],
  ] as const) {
    const html = render(file, name, props);
    assert.equal((html.match(/설정을 읽지 못한 소스/g) ?? []).length, 1, name);
  }
});
