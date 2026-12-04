// ORB-327 - 이 빌드가 새로 쓰는 글의 영어 원값·내부 표지: 후보 요약 '검사 PASS'·지켜보기 '검사 [통과]'·출처별 근거 '[실패]'·
// 기억 줄 '[orbit:decision-summary:v1]'·'직접 보류: BUDGET_HARD'·'stopped-by-person'·'오류: ESTOP: …'·'범위: 프로젝트 prj-…'·
// 명령 틀 정적 검사 줄의 규칙 키(program·read-verb…)·표지 옆 문장 속 '모두 멈춤(ESTOP)'·예산 화면 'run'·'예산 미설정'.
// 저장된 옛 글은 다시 쓰지 않는다 - 새로 쓰는 글과 화면 틀만. 판정(HOLD·통과 기준)은 그대로.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { type Approval, approvalMemoryText } from "../../src/approvals/approvals.ts";
import { heldRunError, heldText } from "../../src/clarify/engine.ts";
import { ESTOP_CARD_NOTE } from "../../src/delegate/start-card.ts";
import { recordRun, searchMemory } from "../../src/memory/memory.ts";
import { templateCardBody } from "../../src/observe/template-card.ts";
import { createProject } from "../../src/org/projects.ts";
import { endRun, getRun, startRun } from "../../src/org/runs.ts";
import { STATUS_LABEL, STATUS_NAME } from "../../src/runner/status.ts";
import { SKILL_KIND } from "../../src/skills/skills.ts";
import { templateRuleName } from "../../ui/src/lib/observe.ts";
import { memoryBodyView } from "../../ui/src/lib/plain.ts";
import { candidateText, runLine } from "../../ui/src/lib/run-text.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");

test("ORB-327 ①~④ 검사 결과는 글 안에서 낱말로 - 후보 요약·지켜보기 요약·출처별 근거가 원값(PASS)·꺾쇠([통과]) 대신 '통과'", () => {
  for (const [k, v] of Object.entries(STATUS_NAME)) {
    assert.doesNotMatch(v, /[[\]A-Z]/, `${k} 이름에 꺾쇠·영어가 있다`);
    assert.equal(`[${v}]`, STATUS_LABEL[k as keyof typeof STATUS_LABEL], "낱말이 표지와 다른 말이다");
  }
  const delegate = src("delegate/delegate.ts");
  assert.match(delegate, /검사 \$\{STATUS_NAME\[chk\.status\.state\]\}\./); // GUARD:orb327-candidate-name
  assert.doesNotMatch(delegate, /검사 \$\{chk\.status\.state\}/);
  const reconcile = src("heartbeat/reconcile.ts");
  assert.match(reconcile, /STATUS_NAME\[state as StatusState\]/); // GUARD:orb327-watch-name
  assert.doesNotMatch(reconcile, /STATUS_LABEL/);
  assert.match(src("web/provenance.ts"), /통과가 아니에요: \$\{STATUS_NAME\[v\.checks\.state\]\}/);
  assert.doesNotMatch(src("web/provenance.ts"), /통과가 아니에요: \$\{v\.checks\.label\}/);
  // 화면은 새 꼴(낱말)도 후보 줄로 읽어 해시를 고정폭으로 - 옛 꼴(원값)도 그대로
  assert.equal(runLine({ kind: "delegate", status: "succeeded", outcome: "candidate", summary: "후보 93556060f527 · 검사 통과 · 결정 카드 v1", error: null }).hash, "93556060f527");
  assert.equal(candidateText("후보 93556060f527 · 검사 통과 · 결정 카드 v1"), "검사 통과. 결정 카드에서 변경을 보고 정해 주세요.");
  assert.equal(runLine({ kind: "delegate", status: "succeeded", outcome: "candidate", summary: "후보 93556060f527 · 검사 PASS · 결정 카드 v1", error: null }).hash, "93556060f527");
});

test("ORB-327 ⑥~⑨ 실행 메모리: 제목·결과에 입장 코드·결과 원값 대신 이름 - '직접 보류: BUDGET_HARD'·'스킬 시험 보류: ESTOP'·'stopped-by-person'", () => {
  const app = memApp();
  const p = createProject(app, { name: "알파" }, "t");
  const held = (kind: "delegate" | "skill-test" | "skill-build", outcome: string, error: string | null, status: "held" | "cancelled" = "held") => {
    const id = startRun(app, { kind, projectId: p.id, brain: "fake" }).id;
    endRun(app, id, { status, outcome, error: error ?? undefined, summary: "" });
    recordRun(app, getRun(app, id));
    return id;
  };
  held("delegate", "BUDGET_HARD", "BUDGET_HARD: 예산 한도에 닿았어요");
  held("skill-test", "ESTOP", "ESTOP: 모두 멈춤 중이에요 - 사람이 누른 일도 새로 시작하지 않아요");
  held("skill-build", "stopped-by-person", null, "cancelled");
  const titles = searchMemory(app, { projectId: p.id, q: "", limit: 50 }).results.map((h) => `${h.title}\n${h.body ?? ""}`);
  const all = titles.join("\n---\n");
  assert.doesNotMatch(all, /보류: BUDGET_HARD|보류: ESTOP|결과: stopped-by-person/, all); // GUARD:orb327-bare-admission
  assert.match(all, /시작 조건에 막힘\(예산 한도\)/);
  assert.match(all, /시작 조건에 막힘\(모두 멈춤\)/);
  assert.match(all, /사람이 멈춤/);
  // 결과는 이름이어도 코드는 남는다 - 화면이 표지·「예산 보기」를 그린다(Codex r1: 코드 접두 없는 오류 글도)
  const id = held("delegate", "BUDGET_HARD", "예산 한도에 닿았어요");
  const row = searchMemory(app, { projectId: p.id, q: "", limit: 50 }).results.find((h) => h.ref === id && h.kind === "run");
  assert.ok(row);
  const v = memoryBodyView(row.body);
  assert.equal(v.code, "BUDGET_HARD", row.body); // GUARD:orb327-keep-code
  assert.doesNotMatch(v.text, /코드: |BUDGET_HARD/);
});

test("ORB-327 ⑥⑧⑨ 메모리 본문 보기: 결정 메모리 표지 '[orbit:decision-summary:v1]'·'오류: ESTOP: ' 앞머리 코드를 떼고 코드는 작은 표지로(저장은 그대로)", () => {
  const v = memoryBodyView("[orbit:decision-summary:v1]\n카드: 스킬 켜기: uat-hello v11 (v1)\n답: 승인 · 주인");
  assert.equal(v.text.split("\n")[0], "카드: 스킬 켜기: uat-hello v11 (v1)"); // GUARD:orb327-decision-marker
  assert.doesNotMatch(v.text, /orbit:decision-summary/);
  const e = memoryBodyView("종류: 스킬 시험 · 상태: 보류\n오류: ESTOP: 모두 멈춤 중이에요 - 사람이 누른 일도 새로 시작하지 않아요");
  assert.match(e.text, /^오류: 모두 멈춤 중이에요/m); // GUARD:orb327-error-code
  assert.doesNotMatch(e.text, /ESTOP/);
  assert.equal(e.code, "ESTOP");
  // 옛 꼴(결과: 코드)은 예전처럼
  assert.equal(memoryBodyView("결과: ESTOP").code, "ESTOP");
});

test("ORB-327 ⑥ 스킬 켜기 결정 메모리의 범위 줄에 프로젝트 id 원값 대신 '이 프로젝트'", () => {
  const a = { kind: SKILL_KIND, body: "", payload: { name: "uat-hello", version: 11, scope: "project", projectId: "prj-mwgderd6-44ffb7ff", description: "d", proposalHash: "h", files: [] } } as unknown as Approval;
  const t = approvalMemoryText(a);
  assert.match(t, /^범위: 이 프로젝트$/m); // GUARD:orb327-scope-name
  assert.doesNotMatch(t, /prj-/);
  assert.match(approvalMemoryText({ ...a, payload: { ...a.payload, scope: "global" } } as Approval), /^범위: 전체\(모든 프로젝트\)$/m);
});

test("ORB-327 ⑩ 명령 템플릿 정적 검사 줄은 사람이 읽는 이름으로 시작 - 영어 규칙 키(program·read-verb·slots…) 대신", () => {
  const items = ["program", "read-verb", "arguments", "slots", "parse", "pagination", "environment", "profile"].map((rule) => ({ rule, ok: true, reason: "설명" }));
  const body = templateCardBody("aws", ["logs"], "abc", { items });
  const lines = body.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(lines.length, 8);
  for (const l of lines) assert.doesNotMatch(l, /^- [✓✕] [a-z-]+ ·/, l); // GUARD:orb327-rule-name
  assert.match(body, /^- ✓ 실행 파일 · 설명$/m);
  assert.match(body, /^- ✓ 읽기 명령 · 설명$/m);
  assert.equal(templateRuleName("slots"), "빈칸");
  assert.equal(templateRuleName("constructor"), "검사", "상속 이름을 표 값으로 읽었다");
  assert.match(ui("pages/observe-template.tsx"), /\{templateRuleName\(item\.rule\)\} · \{item\.reason\}/);
});

test("ORB-327 ⑪⑫ 표지(ESTOP)가 따로 붙는 문장에는 '모두 멈춤(ESTOP)' 괄호 원어를 두지 않는다 - 풀이는 하트비트 화면·모두 멈춤 알림 제목에서 한 번 · #536-5 하트비트 맨 위 띠의 ESTOP 표지는 걷음", () => {
  const said = [heldText("ESTOP"), heldText("SOMETHING_ELSE"), ESTOP_CARD_NOTE,
    runLine({ kind: "skill-test", status: "held", outcome: "ESTOP", summary: "", error: null }).text];
  for (const s of said) {
    assert.doesNotMatch(s, /\(ESTOP\)/, s);
    assert.match(s, /모두 멈춤/, s);
  }
  // 입장 검사 거절 이유(실행 기록·홈 경보에서 ESTOP 표지와 같이 보임)
  assert.doesNotMatch(src("heartbeat/gates.ts"), /reason: [^\n]*모두 멈춤\(ESTOP\)/);
  for (const f of ["delegate/start-card.ts"]) {
    const code = src(f).split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join("\n");
    assert.doesNotMatch(code, /모두 멈춤\(ESTOP\)/, f);
  }
  for (const f of ["lib/run-text.ts", "lib/deploy-text.ts", "lib/clarify.ts", "pages/work.tsx"]) {
    const code = ui(f).replace(/^\s*"[^"\n]+":/gm, "");
    assert.doesNotMatch(code, /"[^"]*모두 멈춤\(ESTOP\)[^"]*"/, f);
  }
  // 표지 없이 혼자 보이는 기록용 글(되묻기 실행 error)은 원어를 둔다 - 기록·검색에서 모두 멈춤 때문임을 알아보게
  assert.match(heldRunError("ESTOP"), /ESTOP/);
  // 풀이 한 번은 남긴다
  assert.match(ui("pages/heartbeat.tsx"), /모두 멈춤 중/);
  // #536-5(UAT49 RC-3 사용자 보고): 띠의 상태 표지가 이미 '모두 멈춤'을 말하므로 같은 띠에 'ESTOP' 원문 표지를 두지 않는다 - #327 이 둔 표지를 새 결정으로 걷어 반대로 고정
  assert.doesNotMatch(ui("pages/heartbeat.tsx"), /code=\{o\.estop\.on \? "ESTOP" : null\}/);
  assert.match(src("heartbeat/estop.ts"), /title: "모두 멈춤을 켰어요\. 새 자동 실행을 시작하지 않아요\."/);
});

test("ORB-327 ⑬⑭ 예산 화면: 원장 빈 상태 'run' 대신 '실행' · 정책 없음 띠와 빈 상태가 같은 말을 두 번 하지 않음 · 지우기 확인창 '예산 미설정' 대신 쉬운 말", () => {
  const page = ui("pages/budget.tsx");
  assert.match(page, /hint="모델을 부른 실행이 끝나면 여기에 한 줄씩 남아요\."/);
  assert.doesNotMatch(page, /부른 run 이/);
  assert.match(page, /hint=\{!canEdit \? "예산 한도가 필요하면 전체 owner 에게 설정을 부탁해 주세요\." : o\.unset\.global \? "아래에서 한도를 정하거나 '무제한'으로 둬 주세요\." : /);
  assert.match(page, /confirm="지우면 이 범위에 다른 정책이 없을 때 예산이 정해지지 않아 위임이 막혀요\."/);
  assert.doesNotMatch(page, /'예산 미설정'으로/);
});

test("ORB-327 댓글 3 이슈 상세 '출처' 칸: 원값(local·github) 대신 이름 - 모니터링 이슈는 예전처럼 소스 이름표", async () => {
  const { workOriginView } = await import("../../ui/src/lib/work-title.ts");
  assert.equal(workOriginView({ source: "local", externalRef: null, labels: [] }).text, "Orbit 에서 만든 이슈"); // GUARD:orb327-work-source
  assert.equal(workOriginView({ source: "gitlab", externalRef: "grp/app#7", labels: [] }).text, "GitLab · grp/app#7");
  assert.equal(workOriginView({ source: "constructor", externalRef: null, labels: [] }).text, "constructor", "상속 이름을 표 값으로 읽었다");
  assert.match(workOriginView({ source: "local", externalRef: `observe:${"b".repeat(64)}`, labels: ["ssh web-1"] }).text, /^모니터링 소스 ssh web-1/);
});

test("ORB-327 댓글 1 진단 결과 자료: journald JSON 줄은 '<이 PC 시각> <MESSAGE>' 로 - 아래 '가린 로그 조각'과 같은 꼴, 그 밖의 줄은 그대로", async () => {
  const { readableResult } = await import("../../ui/src/lib/observe.ts");
  const raw = ['{"MESSAGE":"INFO GET /api/orders/x 404 1ms","__REALTIME_TIMESTAMP":"1794796241188568","_SYSTEMD_UNIT":"app.service"}', "평문 줄", '{"OTHER":1}', "{깨진 JSON", '{"MESSAGE":"request failed","status":503,"path":"/orders"}', '{"MESSAGE":"시각 없음"}'].join("\n");
  const out = readableResult(raw).split("\n");
  assert.match(out[0]!, / INFO GET \/api\/orders\/x 404 1ms$/); // GUARD:orb327-journald-line
  assert.doesNotMatch(out[0]!, /MESSAGE|__REALTIME_TIMESTAMP|1794796241188568/);
  assert.deepEqual(out.slice(1, 4), ["평문 줄", '{"OTHER":1}', "{깨진 JSON"], "JSON 이 아닌 줄·MESSAGE 없는 줄을 바꿨다");
  // 앱이 찍은 JSON(journald 아님)은 다른 칸(status·path)을 잃지 않게 그대로(Codex d1) · 시각 없는 줄도 그대로
  assert.equal(out[4], '{"MESSAGE":"request failed","status":503,"path":"/orders"}'); // GUARD:orb327-journald-only
  assert.equal(out[5], '{"MESSAGE":"시각 없음"}');
  const appWithTime = '{"MESSAGE":"request failed","__REALTIME_TIMESTAMP":"1794796241188568","status":503}';
  assert.equal(readableResult(appWithTime), appWithTime, "journald 꼴이 아닌 키(status)가 있는데 MESSAGE 만 남겼다");
  assert.match(ui("pages/observe.tsx"), /\{readableResult\(r\.result\)\}/);
});
