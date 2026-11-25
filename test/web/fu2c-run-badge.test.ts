// ORB-436 다(리뷰 8 의 D8-2): 실행 줄의 검사 표지는 위임 때 결과 - 표지 곁에 '위임 때'를 보이는 글로 둔다. runBadge 의 규칙은 그대로.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CHECK_WHEN, CHECK_WHEN_CLASS, PROBLEM_BADGES, checkWhen, runBadge } from "../../ui/src/lib/run-text.ts";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
const cand = (refs: Record<string, unknown> = {}, summary = "") => ({ kind: "delegate", status: "succeeded", outcome: "candidate", refs, summary });

test("ORB-436 D8-2 runBadge 규칙은 그대로이고, 검사 결과로 그린 줄(후보를 만든 위임)에만 '위임 때'가 붙어요", () => {
  const rows: [Record<string, unknown>, string, string | null][] = [
    [cand({ checkState: "PASS" }), "succeeded", CHECK_WHEN],
    [cand({ checkState: "FAILED" }), "check-failed", CHECK_WHEN],
    [cand({}), "check-unknown", CHECK_WHEN],
    [cand({ checkState: "HOLD" }), "check-unknown", CHECK_WHEN],
    [cand({}, "검사 통과."), "succeeded", CHECK_WHEN],
    [cand({}, "검사 실패."), "check-failed", CHECK_WHEN],
    [{ kind: "delegate", status: "succeeded", outcome: "no-change", refs: {} }, "succeeded", null],
    [{ kind: "delegate", status: "failed", outcome: "candidate", refs: {} }, "failed", null],
    [{ kind: "review", status: "succeeded", outcome: "FINDINGS", refs: {} }, "FINDINGS", null],
    [{ kind: "watch", status: "held", refs: {} }, "held", null],
  ];
  for (const [r, badge, when] of rows) {
    const text = String(r.summary ?? "");
    assert.equal(runBadge(r as never, text), badge, JSON.stringify(r));
    assert.equal(checkWhen(r as never), when, JSON.stringify(r));
  }
  assert.equal(CHECK_WHEN, "위임 때");
  assert.deepEqual([...PROBLEM_BADGES].sort(), ["check-failed", "check-unknown", "failed", "held"]);
});

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("ORB-436 D8-2 실행 줄 표지가 있는 다섯 자리 모두 표지 바로 뒤에 '위임 때'를 보이는 글(title 아님)로 둬요", () => {
  const sites: [string, string][] = [
    ["components/work-chat.tsx", "r"], ["pages/org.tsx", "r"], ["pages/runs.tsx", "r"], ["pages/work.tsx", "r"], ["pages/home.tsx", "item.run"],
  ];
  for (const [file, v] of sites) {
    const src = ui(file);
    const span = escape(`checkWhen(${v}) && <span className={CHECK_WHEN_CLASS} data-testid="check-when">{checkWhen(${v})}</span>}`);
    // 표지 바로 뒤(실행 기록 줄은 살아 있는 줄이 아닐 때 - 살아 있으면 표지 대신 진행 줄)
    const after = new RegExp(`<StateBadge k=\\{(?:runBadge\\([^}]*\\)|item\\.runState)\\} />\\}?\\s*\\{(?:item\\.run && |!live && )?${span}`);
    assert.match(src, after, `${file}: 표지 곁 '위임 때'가 없어요`);
    assert.equal(src.split('data-testid="check-when"').length - 1, 1, file);
  }
  // 실행 줄 표지를 runBadge 로 그리는 자리가 늘면 이 표도 같이 늘려야 해요(runs.tsx 의 둘째는 「문제만」 거르기)
  const all = sites.map(([f]) => (ui(f).match(/runBadge\(/g) ?? []).length);
  assert.deepEqual(all, [1, 1, 2, 1, 1]);
});

test("ORB-436 「검사 미확인」 · '위임 때'의 폭: 표지와 글은 줄을 바꾸지도 줄어들지도 않고, 감싼 줄이 다음 줄로 넘겨요(360 · 1280 · 1920)", () => {
  const common = ui("components/common.tsx");
  const tone = /export function Tone[\s\S]*?className=\{cn\("([^"]+)"/.exec(common)?.[1] ?? "";
  for (const c of ["whitespace-nowrap", "shrink-0", "inline-flex"]) assert.ok(tone.split(" ").includes(c), `표지 틀에 ${c} 가 없어요`);
  for (const c of ["whitespace-nowrap", "shrink-0", "text-xs"]) assert.ok(CHECK_WHEN_CLASS.split(" ").includes(c), `'위임 때' 틀에 ${c} 가 없어요`);
  // 감싼 줄: 목록 줄의 끝 칸(org · runs · home), 이슈 화면 위임 기록 줄, 대화 속 실행 줄 - 모두 넘길 수 있어요(flex-wrap)
  assert.match(common, /data-list-row-end="" className="[^"]*\bflex\b[^"]*\bmax-w-full\b[^"]*\bflex-wrap\b/);
  assert.match(ui("pages/work.tsx"), /<div className="flex min-w-0 flex-wrap items-center gap-2">\s*<StateBadge k=\{runBadge\(r, summary\)\} \/>/);
  assert.match(ui("components/work-chat.tsx"), /<p key=\{r\.id\} className="flex flex-wrap items-center gap-2">[\s\S]{0,200}<StateBadge k=\{runBadge\(/);
  // 가장 넓은 검사 표지 글 - '검사 미확인'(공백 포함 6자)
  assert.match(ui("lib/labels.ts"), /"check-unknown": \{ sym: "\?", text: "검사 미확인", tone: "warn" \}/);
});
