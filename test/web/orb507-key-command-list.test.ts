import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { sshFailureCopy } from "../../ui/src/lib/connect-steps.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const ui = new URL("../../ui/src/", import.meta.url);
const compile = (file: string) => transformSync(readFileSync(new URL(file, ui), "utf8"), { loader: "tsx", format: "cjs", jsx: "automatic" }).code;
const page = compile("pages/observe.tsx");
const keyPath = "C:\\keys\\app monitor.pem";
const source = {
  id: "src-1", projectId: "p1", agentId: "agt-1", name: "app", status: "unreadable",
  lastReadAt: null, hostKey: { fingerprint: "SHA256:fixture" }, pendingHost: null, problemNext: "settings", problemCode: null,
  // Pinned to the response from the real failed read in orb507-list-reason.test.ts.
  problem: "못 읽음 - 다른 계정도 키 파일을 읽을 수 있어서 SSH가 거절했어요. 이 PC의 내 계정만 키 파일을 읽을 수 있게 권한을 바꿔 주세요.",
  problemReason: "key-permissions",
  connection: { kind: "ssh", target: { host: "fixture.internal", auth: { kind: "key-file", path: keyPath } },
    log: { kind: "journalctl", service: "app" } },
};

function render(row: unknown, role = "owner") {
  const clipboard: string[] = [];
  let copy: (() => void) | undefined;
  const wrap = ({ children }: { children?: unknown }) => React.createElement("div", null, children);
  const Button = ({ children, onClick }: { children?: unknown; onClick?: () => void }) => {
    if (children === "명령 복사") copy = onClick;
    return React.createElement("button", null, children);
  };
  const parts = new Proxy({
    Button,
    fieldAria: () => ({}),
    IdChip: ({ id }: { id: string }) => React.createElement("code", null, id),
    Notice: ({ children, action }: { children?: unknown; action?: unknown }) => React.createElement("aside", null, children, action),
  } as Record<string, unknown>, {
    get: (obj, key: string) => obj[key] ?? wrap,
  });
  function load(code: string) {
    const module = { exports: {} as Record<string, unknown> };
    runInNewContext(code, {
      module, exports: module.exports, window: { location: { hash: "" } },
      navigator: { clipboard: { writeText: async (text: string) => { clipboard.push(text); } } },
      require(key: string) {
        if (key === "@/hooks/use-api") return { useNow: Date.now, useApi: (url: string) => ({
          data: url === "/api/observe/sources" ? { sources: [row] } : undefined,
        }) };
        if (key === "@/hooks/use-permit") return { usePermit: () => ({ why: () => null }) };
        if (key === "@/lib/store") return { sessionStore: {}, useStore: () => ({ person: { id: "owner", role }, platform: "win32" }) };
        if (key === "@/lib/api") return { enc: encodeURIComponent };
        if (key === "@/components/key-command") return load(compile("components/key-command.tsx"));
        if (key === "@/components/observe-metrics") return {
          MetricSummary: () => null, MetricSettings: () => null,
          useObserveSettings: (value: unknown) => ({ value, dirty: false }),
        };
        if (key === "@/pages/observe-template") return { CliNotice: () => null };
        if (key.startsWith("@/components/")) return parts;
        if (key.startsWith("@/lib/")) return req(fileURLToPath(new URL(key.slice(2) + ".ts", ui)));
        if (key === "lucide-react") return new Proxy({}, { get: () => () => null });
        return req(key);
      },
    });
    return module.exports;
  }
  const html: string = renderToStaticMarkup(React.createElement(load(page).ObservePage));
  return { html, clipboard, copy };
}

test("ORB-507 the source list renders and copies the wizard's exact Windows key command", () => {
  const { html, clipboard, copy } = render(source);
  assert.match(html, /data-testid="key-permission-command"/);
  assert.match(html, /C:\\keys\\app monitor\.pem/);
  assert.match(html, /icacls \$p \/inheritance:r \/grant:r[\s\S]*\/remove:g/);
  assert.match(html, /<button>명령 복사<\/button>/);
  assert.ok(copy, "the copy button is wired");
  copy();
  const command = sshFailureCopy("key-permissions", undefined, { platform: "win32", path: keyPath })?.command;
  assert.ok(command);
  assert.deepEqual(clipboard, [command]);
});

test("ORB-507 the list gives key guidance without a command for stored keys and aliases", () => {
  for (const target of [
    { host: "fixture.internal", auth: { kind: "key-content", path: keyPath } },
    { alias: "fixture" },
    { host: "fixture.internal", auth: { kind: "key-file" } },
  ]) {
    const { html } = render({ ...source, connection: { ...source.connection, target } });
    assert.match(html, /다른 계정도 키 파일을 읽을 수 있어서 SSH가 거절했어요/);
    assert.doesNotMatch(html, /key-permission-command|명령 복사|icacls/);
  }
});

test("ORB-507 legacy text alone cannot select the key permission command", () => {
  const { html } = render({ ...source, problemReason: null, problem: "못 읽음 - 키 파일을 다른 계정도 읽을 수 있어요." });
  assert.doesNotMatch(html, /명령 복사|icacls/);
});

test("ORB-506 the source list gives journal permission guidance and an owner path to settings", () => {
  const row = { ...source, problemReason: "log-permission-denied", problem: "못 읽음 - SSH 계정에 시스템 로그를 읽을 권한이 없어요." };
  const { html } = render(row);
  assert.match(html, /systemd-journal.*sudo/);
  assert.match(html, /<button[^>]*>연결 설정 열기<\/button>/);
  assert.doesNotMatch(html, /명령 복사|icacls|지금 다시 읽기/);
  const viewer = render(row, "viewer").html;
  assert.match(viewer, /전체 owner.*연결 설정 확인/);
  assert.doesNotMatch(viewer, /연결 설정 열기/);
});
