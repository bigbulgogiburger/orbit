// ORB-525 일관성 - 고르기 상자는 꺾쇠 NativeSelect 하나 · 결정 대기 표지 한 꼴 · 배포 대상 추가 1단계 「나중에 하기」 자리
// ORB-524 접기(이 레인 파일 자리) - 프로젝트 상세 「이슈」 줄 · 모니터링 소스 칸의 이슈 링크 · 홈 막힘 모니터링 줄.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { SHARED_STATUS } from "../../ui/src/lib/labels.ts";
import { att, home } from "./home-render.ts";

const uiRoot = new URL("../../ui/src/", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, uiRoot), "utf8").replaceAll("\r\n", "\n");
const tsxFiles = (dir = ""): string[] => readdirSync(new URL(dir || ".", uiRoot), { withFileTypes: true }).flatMap((e) => {
  const rel = `${dir}${e.name}`;
  return e.isDirectory() ? tsxFiles(`${rel}/`) : rel.endsWith(".tsx") ? [rel] : [];
});
/** 여는 태그 하나 - {…} 안의 '>'(화살표 함수)는 넘긴다. */
function openTag(s: string, start: number): string {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}") depth--;
    else if (s[i] === ">" && depth === 0) return s.slice(start, i + 1);
  }
  return s.slice(start);
}
/** 태그로서의 맨 select - 주석 속 '<select>' 글자도 태그 꼴이면 잡는다(줄바꿈 꼴 포함). */
const BARE_SELECT = /<select[\s>]/g;

test("R7 화면 소스의 맨 <select> 는 0곳 - 공용 부품 native-select.tsx 안쪽만", () => {
  const files = tsxFiles();
  assert.ok(files.length > 50, `화면 소스를 다 못 읽었다: ${files.length}`);
  const hits = files.filter((f) => f !== "components/ui/native-select.tsx")
    .flatMap((f) => [...read(f).matchAll(BARE_SELECT)].map((m) => `${f}@${m.index}`));
  assert.deepEqual(hits, [], "맨 select 가 남았다 - NativeSelect 를 써 주세요");
  // 검사기가 실제로 select 를 알아보는지(부품 안쪽은 하나)
  assert.equal([...read("components/ui/native-select.tsx").matchAll(BARE_SELECT)].length, 1);
});

test("R7 SELECT_CLASS 는 정의도 쓰는 곳도 없다", () => {
  const hits = tsxFiles().filter((f) => /\bSELECT_CLASS\b/.test(read(f)));
  assert.deepEqual(hits, []);
});

test("R7 바꾼 15곳(가이드 표의 파일:줄 목록)은 NativeSelect + NativeSelectOption, 칸 폭은 w-full", () => {
  const want: Record<string, string[]> = {
    "components/deploy-wizard.tsx": ['id + "transport"', 'id + "source"', 'id + "repo"', 'id + "after"'],
    "components/param-table.tsx": ["`${name} 보낼 값`}", "`${name} 늘 보낼 값`}"],
    "pages/brains.tsx": ["`windows-sandbox-${b.name}`"],
    "pages/org.tsx": ['id="agent-reports-to"', '"agent-brain"', 'id="agent-review-brain"', 'id="orb-brain"'],
    "pages/projects.tsx": ["`member-${m.personId}`", '"member-person"', '"member-role"', "fieldAria(id, { help: true })"],
  };
  let seen = 0;
  for (const [file, marks] of Object.entries(want)) {
    const s = read(file);
    assert.match(s, /import \{ NativeSelect, NativeSelectOption \} from "@\/components\/ui\/native-select";/, `${file}: 공용 부품 import`);
    assert.doesNotMatch(s, /<option\b/, `${file}: 맨 option 이 남았다`);
    const tags = [...s.matchAll(/<NativeSelect\b/g)].map((m) => openTag(s, m.index));
    assert.equal(tags.length, marks.length, `${file}: 고르기 상자 수`);
    for (const mark of marks) {
      const tag = tags.find((t) => t.includes(mark));
      assert.ok(tag, `${file}: ${mark} 고르기 상자가 NativeSelect 가 아니다`);
      assert.match(tag!, /className="w-full"/, `${file}: ${mark} 칸 폭`);
      seen++;
    }
  }
  assert.equal(seen, 15, "바꾸기 전 맨 select 는 15곳이었다(주석 · 부품 안쪽 제외)");
  // D7 표지 - 보고 대상 고르기는 이 글자로 시작한다
  assert.match(read("pages/org.tsx"), /<NativeSelect id="agent-reports-to" className="w-full"/);
});

const decision = att("decide", "#/approvals/c1", "정할 카드");
const applying = att("apply", "#/approvals/c2", "접수된 카드");
const attention = (items: unknown[]) => ({ items, summary: { running: 0 } });

test("R5 결정 대기 표지는 공용 표 한 꼴 - 특별 클래스(둥근 테두리 · 보라 바탕) 없이 SHARED_STATUS.open", () => {
  const nodes = home({ dir: { attention: attention([decision, applying]) } });
  const queueBadges = nodes.filter((n) => n.type === "StateBadge" && n.props.table?.open === SHARED_STATUS.open && n.props.table?.gap);
  const open = queueBadges.filter((n) => n.props.k === "open");
  assert.ok(open.length >= 2, "결정 줄 표지와 머리 개수 표지가 그려져야 한다");
  for (const b of queueBadges) assert.equal(b.props.className, undefined, `${b.props.k}: 특별 클래스가 붙었다`);
  assert.deepEqual([SHARED_STATUS.open.sym, SHARED_STATUS.open.tone], ["◆", "info"]);
  assert.deepEqual(open.filter((n) => n.props.text).map((n) => n.props.text), ["결정 대기 1"]);
  const css = read("index.css");
  assert.doesNotMatch(css, /\.queue-badge\b/, "쓰지 않는 queue-badge 규칙이 남았다");
  assert.match(css, /\.queue-action \{ min-height: 32px; \}/, ".queue-action 은 남는다");
});

test("R8 배포 대상 추가 1단계 「나중에 하기」는 아래 버튼 줄 왼쪽(back) - 맨 위 줄에는 완료 링크와 안내 글만", () => {
  const s = read("components/deploy-wizard.tsx");
  const step1 = /\{step === 1 && <ConnectWizard\b([\s\S]*?)>\n/.exec(s)?.[1] ?? "";
  assert.match(step1, /back=\{\{ label: "나중에 하기", disabled: busy, onClick: \(\) => \{ location\.hash = back; \} \}\}/);
  const top = s.slice(s.indexOf('<div ref={heading}'), s.indexOf("{step === 1 && <ConnectWizard")).replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  assert.ok(top.length > 0);
  assert.doesNotMatch(top, /나중에 하기/, "맨 위 줄에 「나중에 하기」가 남았다");
  assert.match(top, /completed && <Button asChild variant="ghost" size="sm"><a href=\{back\}>배포 대상 목록<\/a><\/Button>/);
  assert.match(top, /draft && !completed && <p[^>]*>여기서 나가면 확인 전 대상이 남아요/);
  // 2 · 3단계는 그대로 「이전」
  assert.match(s, /const backAction = \{ label: "이전", onClick: \(\) => go\(step - 1\), disabled: busy \};/);
});

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");

test("R1 프로젝트 상세 「이슈」 줄과 모니터링 소스 칸의 이슈 링크는 자리표를 접는다", () => {
  assert.match(read("pages/projects.tsx"), /<ListRow key=\{w\.id\} href=\{`#\/work\/\$\{enc\(w\.id\)\}`\} title=\{collapseWorkTitle\(w\.title\)\}/);
  assert.match(read("pages/projects.tsx"), /import \{ collapseWorkTitle \} from "@\/lib\/work-title";/);
  const observe = read("pages/observe.tsx");
  assert.match(observe, /title=\{collapseWorkTitle\(latest\.title\)\}[\s\S]{0,200}?\{collapseWorkTitle\(latest\.title\)\}\n\s*<\/a>/);
  // 렌더: 소스 칸 링크의 풍선과 글이 둘 다 접힌다(저장 제목 · 링크 주소는 그대로)
  const module = { exports: {} as Record<string, unknown> };
  const part = ({ children, title, description }: Record<string, unknown>) => React.createElement("div", {}, title, description, children);
  const parts = new Proxy({ fieldAria: (id: string) => ({ id }), StateBadge: () => null, When: () => null, Why: () => null }, { get: (o: Record<string, unknown>, k: string) => o[k] ?? part });
  const source = {
    id: "src-1", projectId: "p1", agentId: "agt-ops", name: "주문 서버", status: "ok", catchingUp: false, problem: null,
    lastReadAt: null, nextReadAt: null, pendingHost: null, hostKey: { fingerprint: "SHA256:fixture" }, autoDiagnose: false,
    connection: { kind: "ssh", target: { host: "app.internal", port: 22, user: "op" }, log: { kind: "journalctl", service: "app" } },
    issues: { open: 2, latest: { id: "work-9", title: "모니터링: ERROR pay … … … failed" } },
  };
  runInNewContext(transformSync(read("pages/observe.tsx"), { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
    module, exports: module.exports, window: { location: { hash: "" } }, requestAnimationFrame() {},
    require(key: string) {
      if (key === "@/hooks/use-api") return { useNow: Date.now, useApi: (url: string | null) => ({ reload() {}, data: url === "/api/observe/sources" ? { sources: [source] } : undefined }) };
      if (key === "@/hooks/use-directory") return { useDir: () => ({ ready: true, projects: [{ id: "p1", name: "운영", archived: false }], agents: [], projectOf: () => ({ id: "p1", name: "운영" }) }) };
      if (key === "@/hooks/use-permit") return { usePermit: () => ({ why: () => null }) };
      if (key === "@/lib/store") return { sessionStore: {}, useStore: () => ({ person: { id: "owner", role: "owner" } }), bumpChange() {} };
      if (key === "@/lib/api") return { enc: encodeURIComponent, post: async () => { throw new Error("test request"); } };
      if (key === "@/pages/observe-template") return { CLOUD_NAMES: {}, CLOUD_CLI: {}, CliNotice: () => null, ReadOnlyCloudHelp: () => null, TemplateSourceSummary: () => null };
      if (key === "@/components/observe-metrics") return { defaultMetrics: () => ({}), MetricFields: () => null, MetricSettings: () => null, MetricSummary: () => null, useObserveSettings: (value: unknown) => ({ value, dirty: false }) };
      if (key.startsWith("@/components/")) return parts;
      if (key.startsWith("@/lib/")) return req(new URL(`../../ui/src/${key.slice(2)}.ts`, import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1"));
      if (key === "lucide-react") return new Proxy({}, { get: () => () => null });
      return req(key);
    },
  });
  const html = renderToStaticMarkup(React.createElement(module.exports.ObservePage as never, {}));
  assert.match(html, /href="#\/work\/work-9" title="모니터링: ERROR pay … failed"[^>]*>모니터링: ERROR pay … failed<\/a>/);
  assert.doesNotMatch(html, /… …/);
});

test("R1 홈 막힘 모니터링 줄은 프로젝트 이름을 알 때 이슈 구간만 접는다(K3)", () => {
  const s = read("pages/home.tsx");
  const fn = /const foldBlockedTitle = \(title: string, projectName: string \| undefined\): string => \{[\s\S]*?\n\};/.exec(s)?.[0];
  assert.ok(fn, "접기 도우미가 없다");
  const module = { exports: {} as { foldBlockedTitle?: (title: string, projectName: string | undefined) => string } };
  const work = read("lib/work-title.ts").match(/export function collapseWorkTitle[\s\S]*?\n\}/)![0].replace("export ", "");
  runInNewContext(transformSync(`${work}\n${fn}\nmodule.exports.foldBlockedTitle = foldBlockedTitle;`, { loader: "ts", format: "cjs" }).code, { module });
  const fold = module.exports.foldBlockedTitle!;
  const issue = "모니터링: ERROR … … boom";
  const project = "운영 … … · 결제";
  assert.equal(fold("운영 · " + issue, "운영"), "운영 · 모니터링: ERROR … boom");
  assert.equal(fold(project + " · " + issue, project), "운영 … … · 결제 · 모니터링: ERROR … boom");
  assert.equal(fold("운영 · " + issue, undefined), "운영 · 모니터링: ERROR … … boom");
  assert.equal(fold(issue, undefined), "모니터링: ERROR … … boom");
  assert.equal(fold("운영 · 그냥 이슈 … …", "운영"), "운영 · 그냥 이슈 … …", "모니터링 이슈가 아니면 그대로");
  assert.match(s, /missing\.map\(\(i\) => <ListRow key=\{i\.href\} href=\{i\.href\} title=\{foldBlockedTitle\(i\.title, i\.projectId \? dir\.projectOf\(i\.projectId\)\?\.name : undefined\)\}/);
});
