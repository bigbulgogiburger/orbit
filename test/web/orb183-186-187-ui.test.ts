import { approvalDecision } from "../helpers/approval-decision-mock.ts";
// ORB-183·186·187 화면 시험 - 알림 색, 좁은 폭·긴 이름, 글·권한·표시·동작. 순수 함수는 직접 부르고, 배선은 소스를 읽거나 vm 에서 그려 본다.
import { cardAnswers, cardText } from "../helpers/card-answers-mock.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as approvals from "../../ui/src/lib/approvals.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as format from "../../ui/src/lib/format.ts";
const { ago } = format;
import * as labels from "../../ui/src/lib/labels.ts";
import { permissions, permitMock } from "../helpers/permit-mock.ts";
import { keepDefaultProject } from "../../ui/src/lib/project-pick.ts";
import { RUN_ID_RE } from "../../ui/src/lib/route.ts";
import { cardBadge } from "../../ui/src/lib/skills.ts";
import * as plainLib from "../../ui/src/lib/plain.ts";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const ui = (p: string) => read(`ui/src/${p}`);

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });

/** 승인 카드 상세를 진짜 소스로 그린다. 훅·공용 부품만 가짜다. */
function renderApproval(a: Record<string, unknown>, role = "approver", exec?: { data: unknown; error: unknown }): Node {
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(ui("pages/approvals.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (name === "@/lib/plain") return plainLib; // 순수 함수라 진짜를 쓴다(ORB-260)
      if (name === "react") return { useRef: (v: unknown) => ({ current: v }), useEffect() {}, useState: (v: unknown) => [v, () => {}] };
      if (name === "@/lib/decision") return decision;
      if (name === "@/lib/skills") return { cardBadge };
      if (name === "@/lib/approvals") return approvals;
      if (name === "@/components/approval-decision") return { ...names, useObserveExecutionBlock: () => ({ reason: null }) };
      if (name === "@/lib/labels") return labels;
      if (name === "@/lib/format") return format; // ORB-271 승인 카드 본문 시각(localizeTimes)
      if (name === "@/lib/route") return { RUN_ID_RE };
      if (name === "@/hooks/use-api") return { useNow: () => Date.now(), useApi: (path: string | null) => (path?.endsWith("/execution") ? { ...(exec ?? { data: undefined, error: null }), reload() {} } : path === null ? { data: undefined, error: null, reload() {} } : { data: a, error: null, reload() {} }) };
      if (name === "@/hooks/use-directory") return { useDir: () => ({ projectOf: () => undefined, leadOf: () => undefined, moodOf: () => "idle" }) };
      if (name === "@/lib/api") return { enc: encodeURIComponent, post: async () => ({}) };
      if (name === "@/lib/permissions") return permissions;
      if (name === "@/hooks/use-permit") return permitMock({ useStore: () => ({ person: { role } }) });
      if (name === "@/lib/store") return { bumpChange() {}, sessionStore: {}, useStore: () => ({ person: { role } }) };
      if (name === "@/lib/card-text") return cardText;
      if (name === "@/components/card-answers") return cardAnswers((type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children }));
      return names;
    },
  });
  return module.exports.ApprovalPage({ id: "x" });
}

const nodes = (n: unknown, out: Node[] = []): Node[] => {
  if (Array.isArray(n)) n.forEach((x) => nodes(x, out));
  else if (n !== null && typeof n === "object" && "type" in n) { out.push(n as Node); nodes((n as Node).children, out); for (const key of ["action", "meta"]) if ((n as Node).props[key]) nodes((n as Node).props[key], out); }
  return out;
};
const textOf = (n: unknown): string => {
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(textOf).join("");
  if (n !== null && typeof n === "object" && "children" in n) return textOf((n as Node).children);
  return "";
};
const buttons = (n: Node) => nodes(n).filter((x) => x.type === "ActionButton");

const card = (over: Record<string, unknown> = {}) => ({
  id: "a1", cardId: "c1", version: 1, kind: "delegate-start", subjectKey: "s", projectId: null, title: "위임할까요", body: "본문", viewHash: "v", recommend: null,
  options: [{ answer: "approve", label: "시작", effect: "시작해요" }, { answer: "hold", label: "보류", effect: "보류해요" }],
  status: "open", answer: null, answeredByName: null, identityVerified: null, channel: null, answeredAt: null, appliedAt: null, applyResult: null, expiresAt: null, expiredReason: null, createdBy: "system", createdAt: "2026-11-01T00:00:00Z",
  ...over,
});

const approvalPanel = (a: Record<string, unknown>, role = "approver") =>
  nodes(approvalDecision(a, role)).find(n => n.type === "DecidePanel")!.props;

// ── 알림 색 ──

test("ORB-183-tone: 접수는 warn 이고 효력이 없다고 말한다", () => {
  assert.equal(decision.RECEIPT_TONE, "warn");
  const t = decision.receiptToast("시작");
  assert.equal(t.tone, "warn");
  assert.match(t.text, /'시작'으로 접수했어요/); // 받침 따라 조사를 고른다(ORB-260)
  assert.match(decision.receiptToast("보류").text, /'보류'로 접수했어요/);
  assert.match(t.text, /적용해야 효력이 생겨요/);
});
test("ORB-183-tone: 승인을 적용하면 ok 이고 효력이 있다고 말한다", () => {
  assert.deepEqual(decision.applyToast("approve", "시작"), { text: "'시작' 적용했어요 - 이제 효력이 있어요", tone: "ok" });
});
test("ORB-183-tone: 보류 적용은 warn + 승인 효력 없음", () => {
  const t = decision.applyToast("hold", "보류");
  assert.equal(t.tone, "warn");
  assert.match(t.text, /승인 효력은 없어요/);
});
test("ORB-183-tone: 거절 적용도 ok 가 아니다", () => {
  const t = decision.applyToast("reject", "거절");
  assert.equal(t.tone, "warn");
  assert.doesNotMatch(t.text, /이제 효력이 있어요/);
});
test("ORB-183-tone: 모르는 답·null 은 ok 로 가지 않는다(fail-closed)", () => {
  for (const a of ["maybe", "", null, undefined, "APPROVE"]) {
    const t = decision.applyToast(a, "?");
    assert.equal(t.tone, "warn", String(a));
    assert.doesNotMatch(t.text, /이제 효력이 있어요/);
  }
});
test("ORB-183-tone: 이미 적용된 답은 안내(info)", () => {
  assert.deepEqual(decision.applyToast("approve", "시작", true), { text: "이미 적용돼 있었어요", tone: "info" });
});
test("ORB-183-tone: 고른 낱말은 선택지에서, 없으면 사전에서", () => {
  const options = [{ answer: "approve", label: "켜기" }];
  assert.equal(decision.chosenLabel({ options, answer: "approve" }), "켜기");
  assert.equal(decision.chosenLabel({ options, answer: "hold" }), "보류");
  assert.equal(decision.chosenLabel({ answer: null }), "?");
});

// ── 알림 배선 ──

test("ORB-183-wiring: 접수와 적용은 별도 단계이고 보류를 승인 완료로 칠하지 않는다", () => {
  const open = approvalPanel(card({ canAnswer: true, canApply: true }));
  assert.deepEqual(Array.from(open.primary.plan, (line: { step: string }) => line.step), ["receive", "apply"]);
  assert.equal(open.primary.done, undefined);
  assert.equal(open.defer.done.tone, "warn");
  assert.match(open.defer.done.title, /보류/);
  const answered = approvalPanel(card({ status: "answered", answer: "hold", canApply: true }));
  assert.equal(answered.primary.action.receive, "already-received");
  assert.equal(answered.primary.done.tone, "warn");
  assert.doesNotMatch(answered.primary.done.title, /승인/);
});
test("ORB-183-wiring: 저장소 카드도 접수·적용을 나누고 승인 외의 완료는 경고로 보여요", () => {
  const s = ui("pages/repo.tsx");
  assert.match(s, /const action = repoAction\(\{[^]*?\}\);[^]*?\n      action,\n    \};/);
  assert.match(s, /step: "receive"/);
  assert.match(s, /step: "apply"/);
  assert.match(s, /done: answer !== "approve"[^\n]*tone: "warn"/);
});
test("ORB-183-wiring: 요청 받기는 SLA 를 계산했을 때만 성공 문구를 낸다", () => {
  const s = ui("pages/sism.tsx");
  assert.match(s, /if \(r\.slaComputed === true\) toast\("요청을 받았어요 - SLA 기한을 계산했어요", "ok"\);\s+else toast\("요청을 받았어요", "info"\);/);
  assert.doesNotMatch(s, /warnings\.(some|length|includes)/, "경고 글자로 판단하지 않는다");
});
test("ORB-183-wiring: 시험 발송은 실패로 확정된 것만 bad, 모름은 warn", () => {
  const s = ui("pages/channels.tsx");
  assert.match(s, /ambiguous: \{ sym: "\?", text: "모름 · 다시 안 보냄", tone: "warn" \}/);
  assert.match(s, /tone === "ok" \|\| tone === "bad" \? tone : "warn"/);
  assert.doesNotMatch(s, /r\.status === "sent" \? "ok" : "bad"/);
});
test("ORB-183-wiring: 이미 답이 접수된 공수 카드는 받았다고 하지 않는다", () => {
  const s = ui("pages/sism.tsx");
  assert.match(s, /a\.status === "open" \? "카드를 받았어요[^"]*" : \{ text: "이미 답이 접수된 카드예요[^"]*", tone: "info" \}/);
});
test("ORB-183-wiring: 적용됨은 초록 면이 아니라 배지 + 글이고, 승인이 아니면 초록 배지도 아니다", () => {
  for (const [answer, tone, label] of [["approve", "ok", "적용됨 · 시작"], ["hold", "warn", "적용됨 · 보류"], ["reject", "warn", "거절했어요"]] as const) {
    const view = nodes(renderApproval(card({ status: "applied", answer, applyResult: "적용 결과" })));
    const strips = view.filter((n) => n.type === "StatusStrip");
    assert.equal(strips.length, 1);
    assert.equal(strips[0]!.props.tone, tone);
    assert.equal(strips[0]!.props.label, label);
    assert.equal(strips[0]!.props.state, undefined);
    assert.match(textOf(strips[0]), /적용 결과/);
    assert.ok(!view.some((n) => n.type === "Notice" && n.props.tone === "ok"));
    assert.ok(!view.some((n) => n.type === "StateBadge" && n.props.k === "APPLIED"));
    assert.ok(!view.some((n) => typeof n.type === "function" && n.type.name === "CardState"));
  }
});
test("ORB-183-wiring: 적용 결과가 없으면 끝에 빈 · 이 남지 않는다", () => {
  const empty = textOf(renderApproval(card({ status: "applied", answer: "approve", applyResult: null })));
  assert.doesNotMatch(empty, /'시작'\s*·/);
  // ORB-326 8: 답 이름은 표지(✓ 적용됨 · 시작)가 말한다 - 결과 줄은 결과만, 앞에 빈 · 도 없이
  assert.doesNotMatch(empty, /'시작'/);
  const done = textOf(renderApproval(card({ status: "applied", answer: "approve", applyResult: "켰어요" })));
  assert.match(done, /켰어요/);
  assert.doesNotMatch(done, /'시작'|·\s*켰어요/);
});
test("ORB-183-wiring: 접수 안내는 고정 '승인' 이 아니라 고른 낱말을 쓴다", () => {
  assert.match(textOf(renderApproval(card({ status: "answered", answer: "approve", answeredByName: "나" }))), /'시작'을 접수했어요/);
});

// ── 레이아웃 ──

test("ORB-186-layout: 공통 Section 머리가 줄바꿈되고 action 이 제목 폭을 빼앗지 못한다", () => {
  const s = ui("components/common.tsx");
  assert.match(s, /className=\{cn\("flex flex-wrap items-start justify-between gap-x-3 gap-y-2", boxed \? "px-4 pt-4 pb-3" : "pb-3"\)\}/); // ORB-362: 안쪽 여백은 상자일 때만
  assert.match(s, /className="min-w-0 flex-\[1_1_8rem\] sm:basis-56"/);
  assert.match(s, /\{action && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">\{action\}<\/div>\}/);
});
test("ORB-186-layout: 머지 게이트 머리는 좁은 폭에서 세로로 쌓이지 않는다", () => {
  const s = ui("components/merge-gate.tsx");
  assert.match(s, /min-w-0 flex-\[1_1_16rem\]/);
  assert.match(s, /<label className="flex min-w-0 max-w-full items-center gap-2 text-xs/);
  assert.match(s, /<NativeSelect size="sm" className="min-w-0 max-w-full"/);
});
test("ORB-186-layout: 홈·프로젝트·승인 카드가 긴 이름에 늘어나지 않는다", () => {
  assert.match(ui("pages/home.tsx"), /<aside className="min-w-0"/);
  assert.match(ui("index.css"), /\.home-cols \{[^}]+grid-template-columns: minmax\(0, 1fr\) 300px/);
  const p = ui("pages/projects.tsx");
  assert.match(p, /<ListRow key=\{p\.id\} href=\{`#\/projects\/\$\{enc\(p\.id\)\}`\} title=\{p\.name\}/);
  assert.match(p, /return <div className="min-w-0 space-y-7">/, "프로젝트 목록이 부모 폭을 늘리면 안 된다");
  assert.match(p, /return \(\s*<div className="min-w-0 space-y-7">/, "프로젝트 상세가 부모 폭을 늘리면 안 된다");
  assert.match(ui("pages/approvals.tsx"), /<ListRow href=\{`#\/approvals\/\$\{enc\(a\.id\)\}`\} wrapTitle/);
});
test("ORB-186-layout: 실행 환경 줄은 긴 이름이 고르기·바꾸기와 겹치지 않는다", () => {
  const s = ui("pages/exec.tsx");
  assert.match(s, /<ListRow className="flex-wrap sm:flex-nowrap \[&>div:last-child\]:min-w-0 \[&>div:last-child\]:max-w-full/);
  assert.match(s, /className="min-w-0 max-w-full">/);
  assert.doesNotMatch(s, /min-w-\[8rem\]/);
});
test("ORB-186-layout: 정책 카드 머리와 최근 깨움 칩이 꺾이지 않는다", () => {
  assert.match(ui("pages/budget.tsx"), /<ListRow title=\{p\.scope === "global"/);
  assert.match(ui("pages/heartbeat.tsx"), /meta=\{<span className="inline-flex flex-wrap items-center gap-2">\{who\.source\}\{w\.projectId/);
});
test("ORB-186-layout: 승인 상세 ID 칩은 칸 폭을 넘지 않는다", () => {
  const s = ui("components/common.tsx");
  assert.match(s, /group\/id inline-flex h-6 max-w-full min-w-0/);
  assert.match(s, /<span className="min-w-0 truncate" style=\{\{ maxWidth: max \}\}>/);
});
// ORB-248(UAT43): 옆으로 밀기는 360px 에서 '보고서' 탭이 잘린 채 스크롤 표시도 없었다 - 막대 안에서 줄을 바꾸고(WRAP_TABS: 높이 고정 해제),
// 탭 하나하나의 글자는 여전히 꺾이지 않는다.
test("ORB-186-layout: SI/SM 탭은 한 줄에서 가로로 넘길 수 있고, 탭 글자는 꺾이지 않는다(ORB-402)", () => {
  const s = ui("pages/sism.tsx");
  const nav = s.slice(s.indexOf('<nav aria-label="SI/SM 화면"'), s.indexOf("</nav>"));
  assert.match(nav, /className="flex max-w-full overflow-x-auto border-b border-border"/);
  assert.doesNotMatch(nav, /flex-wrap/);
  assert.match(nav, /shrink-0 items-center gap-2 whitespace-nowrap/);
  assert.match(nav, /aria-current=\{t === x.key \? "page" : undefined\}/);
});
test("ORB-186-layout: 스킬 파일 나무의 크기는 꺾이지 않고 경로만 말줄임한다", () => {
  const s = ui("pages/skills.tsx");
  assert.match(s, /shrink-0 whitespace-nowrap text-muted-foreground">\{f\.size\}바이트/);
  assert.match(s, /<span className="min-w-0 truncate font-mono" title=\{f\.path\}>/);
});

// ── 말줄임 title ──

/** className 에 truncate 가 있고 자식이 표현식인데 title 이 없는 태그. */
function untitledTruncates(src: string): string[] {
  const out: string[] = [];
  const open = /<([a-zA-Z][\w.]*)\b((?:[^<>"'{}]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*)>\s*\{(?!\/\*)/g;
  for (const m of src.matchAll(open)) {
    if (/className="[^"]*\btruncate\b/.test(m[2]!) && !/\btitle=/.test(m[2]!)) out.push(m[0].replace(/\s+/g, " ").slice(0, 120));
  }
  return out;
}
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

// 낱낱이 사유가 있는 예외 - 고정 글자·이미 Tooltip 이 전체를 보여 주는 칩·마우스로 짚을 수 없는 cmdk 줄.
const TITLE_ALLOWED: [RegExp, RegExp][] = [
  [/components[\\/]common\.tsx$/, /style=\{\{ maxWidth: max \}\}/], // IdChip - Tooltip 이 전체를 보인다
  [/components[\\/]command-palette\.tsx$/, /truncate/], // ⌘K 줄 - 전체 글자는 검색어로 찾는다
];
test("ORB-186-title: 동적 글자를 말줄임한 곳에는 title 이 있다", () => {
  const bad: string[] = [];
  for (const dir of ["ui/src/pages", "ui/src/components"]) {
    for (const f of walk(new URL(`../../${dir}`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) {
      if (!f.endsWith(".tsx") || /components[\\/]ui[\\/]/.test(f)) continue;
      for (const hit of untitledTruncates(readFileSync(f, "utf8").replaceAll("\r\n", "\n"))) {
        if (!TITLE_ALLOWED.some(([file, text]) => file.test(f) && text.test(hit))) bad.push(`${f.split(/[\\/]/).pop()}: ${hit}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});
test("ORB-186-title: reject - title 없는 말줄임을 검사기가 잡는다", () => {
  assert.equal(untitledTruncates(`<span className="min-w-0 truncate">{p.name}</span>`).length, 1);
  assert.equal(untitledTruncates(`<a href={\`#/x/\${p.id}\`} className="truncate">\n  {p.name}\n</a>`).length, 1);
  assert.equal(untitledTruncates(`<span className="truncate" title={p.name}>{p.name}</span>`).length, 0);
  assert.equal(untitledTruncates(`<span className="truncate">고정 글자</span>`).length, 0);
});

// ── 대화상자 ──

function hashCloseHarness(open: boolean | undefined) {
  const module = { exports: {} as Record<string, any> };
  const listeners = new Set<() => void>();
  let state = 0;
  const calls: boolean[] = [];
  runInNewContext(transformSync(ui("hooks/use-hash-close.ts"), { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports,
    window: { addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) },
    require: () => ({ useState: (v: number) => [state || v, (f: (n: number) => number) => { state = f(state); }], useEffect: (f: () => void) => f() }),
  });
  module.exports.useHashClose(open, (v: boolean) => calls.push(v));
  return { fire: () => [...listeners].forEach((f) => f()), calls, epoch: () => state };
}
test("ORB-186-dialog: 제어형이 열려 있으면 해시 이동으로 닫기를 주인에게 위임하고 key 는 올리지 않는다(닫기를 보류하는 창의 내용을 지킨다, ORB-251)", () => {
  const h = hashCloseHarness(true);
  h.fire();
  assert.deepEqual(h.calls, [false]);
  assert.equal(h.epoch(), 0, "key 를 올리면 닫기를 보류한 창(대화 중 묻기)의 입력이 사라진다");
});
test("ORB-186-dialog: 비제어형은 key 로 닫고, 닫힌 제어형은 부르지 않는다", () => {
  const free = hashCloseHarness(undefined);
  free.fire();
  assert.deepEqual(free.calls, []);
  assert.equal(free.epoch(), 1);
  const shut = hashCloseHarness(false);
  shut.fire();
  assert.deepEqual(shut.calls, []);
});
test("ORB-186-dialog: Dialog·AlertDialog 루트가 훅을 쓴다", () => {
  for (const [f, p] of [["components/ui/dialog.tsx", "DialogPrimitive"], ["components/ui/alert-dialog.tsx", "AlertDialogPrimitive"]] as const) {
    const s = ui(f);
    assert.match(s, /const closeEpoch = useHashClose\(open, onOpenChange\)/);
    assert.match(s, new RegExp(`<${p}\\.Root key=\\{closeEpoch\\}[^>]*open=\\{open\\} onOpenChange=\\{onOpenChange\\}`));
  }
});

// ── 글 ──

test("ORB-187-text: 카드 종류는 모두 한국어 이름이 있고 모르는 값은 코드를 보이지 않는다", () => {
  const kinds = ["unattended-local", "budget-raise", "delegate-start", "deploy", "heartbeat-stuck", "observe-action", "observe-template", "time-confirm", "skill-activate"];
  for (const k of kinds) assert.ok(labels.APPROVAL_KIND[k], k);
  assert.equal(labels.approvalKindText("secret-kind"), "다른 종류 카드");
  assert.doesNotMatch(ui("pages/approvals.tsx"), /\{a\.kind\}/);
});
test("ORB-187-text: 서버가 등록한 카드 종류가 사전에 다 있다", () => {
  const found = new Set<string>();
  for (const f of walk(new URL("../../src", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))) {
    if (!f.endsWith(".ts")) continue;
    const s = readFileSync(f, "utf8");
    for (const m of s.matchAll(/registerApprovalKind\("([\w-]+)"/g)) found.add(m[1]!);
  }
  assert.ok(found.size >= 6, "등록을 찾지 못했다");
  for (const k of found) assert.ok(labels.APPROVAL_KIND[k], k);
});
test("ORB-187-text: 모델 헬스 체크 줄에 내부 코드 접두가 없다", () => {
  const s = ui("pages/brains.tsx");
  assert.doesNotMatch(s, /\{c\.code\}<\/span>:|\{x\.code\}<\/span>:/);
  assert.match(s, /key=\{c\.code\}/);
});
test("ORB-187-text: '실측 대기' 문장이 화면에 없다", () => {
  assert.doesNotMatch(ui("components/deploy.tsx"), /실측 대기/);
});
test("ORB-187-text: 닫기 버튼은 '닫기'", () => {
  for (const f of ["components/ui/dialog.tsx", "components/ui/sheet.tsx"]) {
    assert.doesNotMatch(ui(f), />Close</);
    assert.match(ui(f), />닫기</);
  }
});
test("ORB-187-text: 스킬 만들기 화면에 탭 제목이 있다(ORB-264 - 본문 제목과 같은 '스킬 만들기')", () => {
  assert.match(ui("app.tsx"), /skillDraft: "스킬 만들기"/);
});
test("ORB-187-text: 7일 기한은 조금 지나도 '7일 뒤'", () => {
  const now = Date.parse("2026-11-01T00:00:00Z");
  assert.equal(ago(new Date(now + 7 * 86400_000 - 5000).toISOString(), now), "7일 뒤");
  assert.equal(ago(new Date(now + 3 * 3600_000 - 5000).toISOString(), now), "2시간 뒤", "분·시 분기는 그대로");
});
test("ORB-187-text: '지적 없음' 문구는 실제 NO_FINDINGS 일 때만", () => {
  // ORB-244: 결정 권한이 없으면 그 이유가 먼저, 아니면 지금처럼 AI 리뷰 상태 글.
  assert.match(ui("pages/repo.tsx"), /title=\{aiReviewTitle\(c\.view\?\.ai\.state\)\}/);
  assert.match(decision.aiReviewTitle("NO_FINDINGS"), /지적 없음은 승인이 아니에요/);
  for (const s of ["FINDINGS", "UNKNOWN", null, undefined]) assert.doesNotMatch(decision.aiReviewTitle(s), /지적 없음/);
  assert.match(ui("components/provenance.tsx"), /p\.ai\?\.state === "NO_FINDINGS" \? "[^"]*'지적 없음'도 승인이 아니에요\." : "[^"]*"/);
  assert.doesNotMatch(ui("pages/org.tsx"), /지적 없음은 승인이 아니에요/);
});
test("ORB-187-text: 머지 게이트 검사 상태는 STATE 표 글자(대괄호 없음)", () => {
  const s = ui("components/merge-gate.tsx");
  assert.doesNotMatch(s, /ev\.(check|ai)\.label/);
  // ORB-290: 칩 글자·기호는 gateChips(lib/merge-gate.ts) 가 같은 STATE 표에서 고른다.
  assert.match(s, /\{gateChips\(ev\)\.map\(\(c\) => \(/);
  assert.match(ui("lib/merge-gate.ts"), /Object\.hasOwn\(STATE, s\) \? STATE\[s\]! : \{ sym: "\?", text: "알 수 없음" \}/);
  assert.equal(labels.STATE.STALE!.text, "오래됨");
  assert.equal(labels.STATE.NOT_RUN!.text, "미실행");
});

// ── 권한 버튼 ──

test("ORB-187-role: canAnswer 가 없거나 false면 답 버튼은 비활성", () => {
  for (const canAnswer of [false, undefined]) {
    const panel = approvalPanel(card({ canAnswer, canApply: true }));
    assert.match(panel.primary.disabledReason, /권한/);
    assert.match(panel.defer.disabledReason, /권한/);
  }
});
test("ORB-187-role: canAnswer 와 canApply 모두 true일 때 답 버튼이 살아 있다", () => {
  const panel = approvalPanel(card({ canAnswer: true, canApply: true }));
  assert.equal(panel.primary.disabledReason, null);
  assert.equal(panel.defer.disabledReason, null);
});
test("ORB-187-role: 서버가 막은 선택지만 비활성 + 이유, 나머지는 살아 있다", () => {
  const panel = approvalPanel(card({ canAnswer: true, canApply: true, blockedAnswers: { approve: "자기 공수는 다른 승인자가 확정해요" } }));
  assert.equal(panel.primary.disabledReason, "자기 공수는 다른 승인자가 확정해요");
  assert.equal(panel.defer.disabledReason, null);
});
test("ORB-187-role: viewer 는 이어서 적용도 비활성 + 부탁할 사람", () => {
  const a = card({ status: "answered", answer: "approve", canApply: true });
  const { primary } = approvalPanel(a, "viewer");
  assert.equal(primary.label, "이어서 적용");
  assert.match(primary.disabledReason, /보기만.*에게 부탁해 주세요/);
  assert.equal(approvalPanel(a, "approver").primary.disabledReason, null);
});
test("ORB-187-role: 하트비트의 모두 멈춤·지금 한 바퀴는 viewer 에게 비활성", () => {
  const s = ui("pages/heartbeat.tsx");
  assert.match(s, /const canStop = session !== null && session\.person\.role !== "viewer";/);
  assert.match(s, /disabled=\{!canStop\}/);
  assert.match(s, /disabled=\{o\.tick\.running \|\| viewer\} title=\{viewer \? VIEW_ONLY_REASON : undefined\}/);
});
test("ORB-187-role: 모델 추가는 owner 만 누를 수 있다(ORB-195: 숨김 → 비활성 + 이유)", () => {
  assert.match(ui("pages/brains.tsx"), /<Button className="rounded-md" disabled=\{!owner\} title=\{owner \? undefined : OWNER_ONLY_REASON\} onClick=\{\(\) => openCreate\("brain"\)\} aria-describedby=\{owner \? undefined : "brain-add-why"\}>/);
  // ORB-244: ⌘K 는 공통 판단(canCreate("brain") - 전체 owner 만)으로 보인다.
  assert.match(ui("components/command-palette.tsx"), /\{can\("brain"\) && \(\s+<CommandItem value="동작 모델 추가 brain"/);
  for (const role of ["approver", "viewer"]) assert.equal(permissions.canCreate("brain", { id: "x", role }, {}, []), false, role);
  assert.equal(permissions.canCreate("brain", { id: "x", role: "owner" }, {}, []), true);
});
test("ORB-187-role: 전체 무제한은 owner 만", () => {
  const s = ui("pages/budget.tsx");
  assert.match(s, /<UnsetBanner o=\{o\} canEdit=\{owner\}/);
  assert.match(s, /const owner = session\?\.person\.role === "owner";/);
});
test("ORB-187-role: 저장소 답·적용·카드 받기는 viewer 에게 비활성 + 이유", () => {
  // ORB-244: viewer 만이 아니라 결정 권한(decideWhy - viewer 는 WHY_VIEWER)으로 끄고, 이유는 title 과 눈에 보이는 줄(Why) 둘 다.
  const s = ui("pages/repo.tsx");
  assert.match(s, /const viewer = session\?\.person\.role === "viewer";/);
  assert.match(s, /const why = viewer \? WHY_VIEWER_ACTION : decideWhy\(session\?\.person \?\? null, proj\.data\?\.members\);/);
  // ORB-514 R33: viewer 의 권한 안내는 머리에 한 번(id) - 꺼진 버튼들은 곁에 이유를 다시 쓰지 않고 이 줄을 가리킨다
  assert.match(s, /meta=\{viewer && <Why why=\{WHY_VIEWER\} id=\{viewerReasonId\} \/>\}/);
  assert.equal(permissions.WHY_VIEWER_ACTION, "보기만 할 수 있어요.");
  const panel = ui("components/one-act.tsx");
  assert.match(s, /<DecidePanel[^]*?disabledReason=\{blocked\}/);
  assert.match(s, /const viewBlock = why \?\? rangeProblem/);
  assert.match(s, /const blocked = viewBlock \?\?/);
  assert.match(panel, /disabled=\{Boolean\(primaryReason\)\}[^]*?<Why id=\{reasonId\} why=\{activeReason\}/);
  const element = (name: string) => { const at = s.indexOf(`const ${name} = `); assert.ok(at >= 0, name); return s.slice(at, s.indexOf("</ActionButton>", at)); };
  for (const name of ["checkButton", "reviewButton"]) {
    assert.match(element(name), /disabledReason = why\) =>/);
    assert.match(element(name), /disabled=\{disabledReason !== null\}/);
    assert.match(element(name), /disabledReason=\{viewer \? null : disabledReason\}\s*aria-describedby=\{viewerReasonId\}/);
    assert.match(element(name), /disabledReason !== null \? Promise.reject/);
  }
  assert.match(s, /activateGate\("merge"\)\} disabled=\{why !== null\}/, "상태 줄 merge 도 같은 권한");
  assert.match(s, /activateGate\("push"\)\} disabled=\{why !== null\}/, "상태 줄 push 도 같은 권한");
  assert.equal(s.split("disabled={why !== null || renewing}").length - 1, 1, "카드 받기는 권한 없음·자동 발급 중 모두 차단");
  assert.match(s, /disabled=\{why !== null \|\| renewing\} disabledReason=\{viewer \? null : why\} aria-describedby=\{viewerReasonId\}/);
  assert.match(panel, /disabled=\{Boolean\(reason \?\? item\.disabledReason\)\}/);
});
test("ORB-187-role: 배포 읽기는 owner·구성원일 때만 부른다(403 콘솔 오류 없음)", () => {
  const s = ui("components/deploy.tsx");
  assert.match(s, /useApi<\{members:ProjectMember\[\]\}>\(!owner&&projectId\?"\/api\/projects\/"\+enc\(projectId\):null\)/);
  assert.match(s, /readable===true\?"\/api\/deploy\/targets\?projectId="\+enc\(projectId\):null/);
  // ORB-255: 일감 상세는 기록을 아예 읽지 않는다(history=false) - 읽을 때도 readable 이 먼저
  assert.match(s, /readable===true&&history\?"\/api\/deploy\/deployments\?projectId="\+enc\(projectId\):null/);
  assert.match(s, /function useApprovalDeployments\(projectId:[^\n]+\{\s*const readable=useDeployReadable\(projectId\);\s*const q=useApi[^\n]+\(readable===true&&projectId\?"\/api\/deploy\/deployments\?projectId="\+enc\(projectId\):null\)/);
  assert.equal(s.split("useApprovalDeployments(a.projectId)").length - 1, 2);
  // 읽을 수 있는지 모르는 동안(구성원 목록을 읽는 중)에도 부르지 않는다 - 참·거짓만 보는 옛 꼴이 남아 있지 않다
  assert.doesNotMatch(s, /\(readable\?"\/api|\(readable&&/);
});
test("ORB-187-role: 트래커를 뗄 때 하위 읽기를 먼저 내린다", () => {
  const s = ui("pages/trackers.tsx");
  assert.match(s, /\{t\.kind !== "jira" && !leaving && <HostChanges/);
  assert.match(s, /setLeaving\(true\); try \{ const r = await del/);
  assert.match(s, /catch \(e\) \{ setLeaving\(false\); throw e; \}/);
});

// ── 표시 규칙 ──

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
const lightBlock = () => /:root \{([\s\S]*?)\n\}/.exec(ui("index.css"))![1]!;
const token = (block: string, name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(block)![1]!;

test("ORB-187-look: 라이트 배지 글자 대비가 4.5:1 이상", () => {
  const b = lightBlock();
  for (const t of ["ok", "warn", "bad", "info"]) assert.ok(contrast(token(b, t), token(b, `${t}-soft`)) >= 4.5, t);
  assert.ok(contrast(token(b, "muted-foreground"), token(b, "muted")) >= 4.5, "muted");
  assert.ok(contrast(token(b, "secondary-foreground"), token(b, "secondary")) >= 4.5, "brand");
});
test("ORB-187-look: 어두운 모드 상태색은 콘솔 팔레트로 고정한다", () => {
  const dark = /\.dark \{([\s\S]*?)\n\}/.exec(ui("index.css"))![1]!;
  assert.match(dark, /--ok: #5fd39a;/);
  assert.match(dark, /--warn: #f0c15c;/);
  assert.match(dark, /--bad: #ff9a92;/);
  assert.match(dark, /--info: #8dbcff;/);
});
test("ORB-187-look: 본문 text-sm 은 14px", () => {
  assert.match(ui("index.css"), /@theme inline \{\n  --text-sm: 0\.875rem;/);
});
test("ORB-187-look: 이름에는 고정폭을 쓰지 않는다", () => {
  assert.doesNotMatch(ui("pages/brains.tsx"), /font-mono[^"]*"[^>]*>\{b\.name\}/);
  assert.doesNotMatch(ui("pages/exec.tsx"), /font-mono[^"]*"[^>]*>\{(l\.name|p\.execLocation|tool)\}/);
  assert.doesNotMatch(ui("pages/skills.tsx"), /font-mono[^"]*"[^>]*>\{s\.name\}/);
  assert.doesNotMatch(ui("pages/trackers.tsx"), /font-mono[^"]*"[^>]*>\{t\.display\}/);
});
test("ORB-187-look: 모델 배지·예산 칩에 기호가 있다", () => {
  const b = ui("pages/brains.tsx");
  for (const text of ["읽기 전용 확인 안 함", "읽기 전용 확인 낡음", "읽기 전용 증명됨"]) assert.match(b, new RegExp(`aria-hidden="true">[^<]+</span> ${text}`), text);
  assert.match(b, /<span aria-hidden="true">\{b\.permission === "read-only" \? "●" : "▲"\}<\/span>/);
  // ORB-195: '기본' 배지(내장 두뇌)가 없어지고, 그 자리의 로그인 방식·키 상태 배지도 기호와 글을 함께 쓴다.
  assert.match(b, /<span aria-hidden="true">\{auth\.sym\}<\/span> \{auth\.text\}/);
  assert.match(b, /<span aria-hidden="true">\{key\.sym\}<\/span> \{key\.text\}/);
  const m = ui("pages/budget.tsx");
  // 정책 칩: 가격 모름·사용량 모름·정산 전 실행·구독이 각각 기호(aria-hidden)와 그 건수로 그려진다(기준선 단언의 뜻 - 그린 결과는 bm-o3-render)
  for (const text of ["가격 모름", "사용량 모름", "사용량을 아직 못 센 실행", "구독"]) assert.match(m, new RegExp(`aria-hidden="true">[^<]+</span> ${text} \\{p\\.`), text);
  // 서버가 막는 모름 상태의 표지는 '막힘'·bad 그대로 - 노랑 '확인 못 한 비용 있음'으로 덮지 않는다(TESTS2-2)
  for (const k of ["unpriced", "\"unknown-usage\""]) assert.match(m, new RegExp(`\\n {2}${k}: \\{ sym: "[^"]+", text: "[^"]+ - 막힘", tone: "bad" \\},`), k);
  assert.match(m, /unsettled: \{ sym: "◇", text: "사용량을 아직 못 센 실행으로 막혔어요", tone: "bad" \}/);
  assert.match(m, /badges=\{<><StateBadge k=\{badge\} table=\{POLICY_BADGE\} \/>/);
  assert.doesNotMatch(m, /unpriced: \{ sym: "\?", text: "확인 못 한 비용 있음"/, "막는 상태 표지를 경고로 덮어쓴다");
  assert.match(m, /\{COST_SYM\[e\.status\] \?\? "\?"\}/);
});

// ── 동작 ──

test("ORB-187-behavior: 세션이 끝나면 로그인으로 - SSE 오류 뒤 세션을 한 번 확인한다", () => {
  const s = ui("main.tsx");
  assert.match(s, /addEventListener\("error", \(\) => \{\n\s+liveStore\.set\("off"\);/);
  assert.match(s, /if \(sessionCheck !== undefined\) return;/);
  assert.match(s, /if \(es !== null\) void get<Session>\("\/api\/session"\)\.catch\(\(\) => \{\}\);\n\s+\}, 5000\);/);
  assert.match(s, /setOnUnauthed\(showLogin\)/);
});
test("ORB-187-behavior: 기본 프로젝트는 새 프로젝트가 앞에 생겨도 안 바뀐다", () => {
  assert.equal(keepDefaultProject("", ["a", "b"]), "a");
  assert.equal(keepDefaultProject("a", ["new", "a", "b"]), "a");
  assert.equal(keepDefaultProject("gone", ["x", "y"]), "x");
  assert.equal(keepDefaultProject("a", []), "");
});
test("ORB-187-behavior: 네 화면이 keepDefaultProject 를 쓴다", () => {
  for (const f of ["pages/memory.tsx", "pages/skills.tsx", "pages/skill-draft.tsx", "pages/sism.tsx"]) {
    const s = ui(f);
    assert.match(s, /keepDefaultProject\(defaultProject\.current,/, f);
    assert.doesNotMatch(s, /projects\[0\]/, f);
  }
});
test("ORB-187-behavior: 홈은 켜진 알림 채널이 있을 때만 오늘 알림 발송 수/상한을 보인다", () => {
  const s = ui("pages/home.tsx");
  assert.match(s, /channels\.data\?\.channels\.filter\(\(c\) => c\.enabled\)/);
  assert.match(s, /liveChannels\.length > 0 && \(/);
  assert.match(s, /오늘 알림 발송 \{liveChannels\.reduce\(\(n, c\) => n \+ c\.today\.nonUrgentSent, 0\)\}\/\{liveChannels\.reduce\(\(n, c\) => n \+ c\.today\.cap, 0\)\}/);
});

test("ORB-187-role: 적용 권한(canApply)을 확인할 때만 이어서 적용한다", () => {
  const applyOf = (canApply: unknown) => approvalPanel(card({ status: "answered", answer: "approve", canApply })).primary;
  assert.match(applyOf(false).disabledReason, /권한이 없어요/);
  assert.match(applyOf(undefined).disabledReason, /권한이 없어요/);
  assert.equal(applyOf(true).disabledReason, null);
  assert.equal(applyOf(true).action.receive, "already-received");
});
test("ORB-187-behavior: 요청·공수 화면의 프로젝트 기본값도 새 프로젝트로 저절로 바뀌지 않는다", () => {
  const s = ui("pages/sism.tsx");
  assert.doesNotMatch(s, /projectOpts\[0\]/);
  assert.equal(s.match(/keepDefaultProject\(defaultProject\.current/g)?.length, 3);
});

test("ORB-187-text: 스킬 화면의 실행 코드 안내는 -요 체다", () => {
  for (const p of ["pages/skills.tsx", "pages/skill-draft.tsx"]) assert.doesNotMatch(ui(p), /습니다/, p);
});

// ── ORB-250 서버 행동 카드의 실행 상태 ──
const observeCard = () => card({ kind: "observe-action", status: "applied", answer: "approve", identityVerified: true, applyResult: "사람 승인이 적용됐어요. 아직 실행하지 않았어요 - 카드의 '한 번 실행' 을 누르면 ESTOP·예산을 다시 보고 한 번만 실행해요." });
/** 카드 상세 안의 ObserveRun(함수 부품)을 펼쳐 그린다. */
const observeRun = (tree: Node): Node | null => {
  const n = nodes(tree).find((x) => typeof x.type === "function" && (x.type as { name?: string }).name === "ObserveRun");
  return n === undefined ? null : ((n.type as (p: unknown) => Node | null)(n.props));
};
test("ORB-250 실행 기록이 없으면 한 번 실행 버튼 · 적용 문구 그대로", () => {
  const tree = renderApproval(observeCard(), "approver", { data: { execution: null }, error: null });
  const run = nodes(observeRun(tree)).find(n => n.type === "ActionButton");
  assert.ok(run);
  assert.match(textOf(run), /지금 한 번 실행/);
  assert.equal(run.props.ok, labels.actionRunToast, "누른 직후 결과 알림이 없다");
  assert.match(textOf(tree), /아직 실행하지 않았어요/);
});
test("ORB-250 실행한 카드는 버튼 대신 상태 표지·결과·실행 기록 링크, '아직 실행하지 않았어요' 를 숨긴다", () => {
  const execution = { approvalId: "a1", runId: "run-abc123", status: "failed", result: "실행했지만 실패했어요(종료 코드 1) - 서버: Access denied" };
  const tree = renderApproval(observeCard(), "approver", { data: { execution }, error: null });
  const run = observeRun(tree)!;
  const all = nodes(run);
  assert.equal(all.some((x) => x.type === "ActionButton"), false, "실행한 카드에 실행 버튼이 켜져 있다");
  const badge = all.find((x) => x.type === "StateBadge")!;
  assert.equal(badge.props.k, "failed");
  assert.equal(badge.props.table, labels.ACTION_RUN);
  assert.match(textOf(run), /이미 한 번 실행했어요/);
  assert.match(textOf(run), /종료 코드 1/);
  assert.ok(all.some((x) => x.type === "a" && x.props.href === "#/runs?run=run-abc123"));
  assert.doesNotMatch(textOf(tree), /아직 실행하지 않았어요/, "실행 뒤에도 '아직 실행하지 않았어요'");
});
test("ORB-250 reject: 실행 기록을 아직 못 읽었거나 못 읽으면 버튼을 켜지 않는다", () => {
  assert.equal(observeRun(renderApproval(observeCard(), "approver", { data: undefined, error: null })), null);
  const failed = observeRun(renderApproval(observeCard(), "approver", { data: undefined, error: new Error("x") }))!;
  assert.equal(nodes(failed).some((x) => x.type === "ActionButton"), false);
  assert.match(textOf(failed), /실행 기록을 읽지 못했어요/);
});
test("ORB-250 실행 결과 표지는 원값 대신 기호+글자 - 이슈 모니터링 칸도 같은 표", () => {
  for (const k of ["running", "succeeded", "failed", "not-run", "unknown"]) {
    const m = labels.ACTION_RUN[k]!;
    assert.ok(m.sym !== "" && m.text !== k && /[가-힣]/.test(m.text), k);
  }
  assert.deepEqual(labels.actionRunToast({ status: "unknown", result: "결과 모름 - …" }), { text: "결과 모름 - …", tone: "warn" });
  // ORB-281 - 서버 결과 글이 스스로 상태를 말하면 표지 글을 또 붙이지 않는다(같은 말 두 번 없음).
  const once = (status: string, result: string) => {
    const t = labels.actionRunToast({ status, result }).text;
    for (const word of ["결과 모름", "실행했지만 실패", "실행하지 않았어요", "실행 안 함", "실행함 · 성공", "이미 한 번 실행했어요"]) assert.ok(t.split(word).length <= 2, `${status}: '${word}' 가 두 번 - ${t}`);
    return t;
  };
  assert.equal(once("unknown", "결과 모름 - 연결이 끊기거나 시간이 다 돼 서버에서 됐는지 알 수 없어요."), "결과 모름 - 연결이 끊기거나 시간이 다 돼 서버에서 됐는지 알 수 없어요.");
  assert.equal(once("failed", "실행했지만 실패했어요(종료 코드 1) - 서버: Access denied"), "실행했지만 실패했어요(종료 코드 1) - 서버: Access denied");
  assert.equal(once("not-run", "실행하지 않았어요 - ssh 를 띄우지 못했어요."), "실행하지 않았어요 - ssh 를 띄우지 못했어요.");
  assert.equal(once("failed", "이미 한 번 실행했어요 - 실행했지만 실패했어요(종료 코드 1)"), "이미 한 번 실행했어요 - 실행했지만 실패했어요(종료 코드 1)");
  assert.equal(once("succeeded", ""), "실행함 · 성공", "성공의 빈 출력에 꼬리 '- ' 가 없다");
  assert.equal(once("succeeded", "  restarted\n"), "실행함 · 성공 - restarted");
  assert.equal(labels.actionRunToast({ status: "failed", result: "x" }).tone, "bad");
  const observe = ui("pages/observe.tsx");
  assert.doesNotMatch(observe, /행동 결과: \{e\.status\}/);
  assert.match(observe, /<StateBadge k=\{e\.status\} table=\{ACTION_RUN\} \/>/);
});
