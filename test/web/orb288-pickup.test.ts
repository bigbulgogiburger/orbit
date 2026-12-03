// ORB-288 - '일 집기' 칸이 저장 뒤 두 칸으로 겹치던 것(S75) · 집은 일감에 집은 에이전트가 안 보이던 것(D-21) ·
// 깨우기 결과 '제안을 받았어요 proposed'(S72) · 막힌 집기가 '✓ 끝 · 다른 결과 held:hold'(S62).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test, { after } from "node:test";
import { listApprovals } from "../../src/approvals/approvals.ts";
import { REQUIRED_ADMISSIONS, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { reconcile } from "../../src/heartbeat/index.ts";
import { listWakes } from "../../src/heartbeat/store.ts";
import { getAgent, updateAgent } from "../../src/org/agents.ts";
import { createWork, getWork } from "../../src/org/work.ts";
import { isHeldOutcome, pickedBy, wakeLine } from "../../ui/src/lib/pickup.ts";
import { SHARED_STATUS } from "../../ui/src/lib/labels.ts";
import { world } from "../heartbeat/helpers.ts";
import { cleanup } from "./helpers.ts";

for (const n of new Set(Object.values(REQUIRED_ADMISSIONS).flat())) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));
after(cleanup);

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** 한 JSX 묶음 안의 key 식(짝 맞는 중괄호 안 글자) 목록 - `pickup:${a.id}:${a.version}` 처럼 안에 중괄호가 있어도. */
function keysIn(jsx: string): string[] {
  const out: string[] = [];
  for (const m of jsx.matchAll(/\bkey=\{/g)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    const from = i;
    for (; i < jsx.length && depth > 0; i++) depth += jsx[i] === "{" ? 1 : jsx[i] === "}" ? -1 : 0;
    out.push(jsx.slice(from, i - 1));
  }
  return out;
}

test("ORB-288 S75 - the pickup switches and the brain editor (siblings in the agent's 설정 칸) never share a React key, so a save cannot leave the old box behind", () => {
  const src = ui("pages/org.tsx");
  const start = src.indexOf('<Section title="설정" variant="boxed">');
  const end = src.indexOf("</Section>", start);
  assert.ok(start > 0 && end > start, "에이전트 화면에 '설정' 칸이 없다");
  const keys = keysIn(src.slice(start, end));
  assert.ok(keys.some((k) => k.startsWith("`pickup:")), "일 집기 칸 이름표가 없다");
  assert.ok(keys.some((k) => k.startsWith("`brain:")), "모델 칸 이름표가 없다");
  assert.equal(new Set(keys).size, keys.length, `같은 칸 안 형제 key 가 겹친다: ${keys.join(" | ")}`);
  // 스위치 체크 상태는 서버가 준 에이전트 값 그대로, 저장 뒤엔 서버를 다시 읽는다(미리 바꿔 보이지 않는다).
  assert.match(src, /on: agent\.autoPickup,/);
  assert.match(src, /on: agent\.autoStart,/);
  assert.match(src, /await api\("PATCH", `\/api\/agents\/\$\{enc\(agent\.id\)\}`, \{ version: agent\.version, \.\.\.patch \}\);\n\s+toast\(ok, "ok"\);\n\s+refresh\(\);/);
});

test("ORB-288 S75 - no screen gives two elements the same version-bound key (the bug shape: `${x.id}:${x.version}` twice in one file)", () => {
  const dir = new URL("../../ui/src/", import.meta.url);
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));
  assert.ok(files.length > 20, "화면 소스를 못 읽었다");
  for (const f of files) {
    const keys = keysIn(readFileSync(new URL(f, dir), "utf8").replaceAll("\r\n", "\n")).filter((k) => k.includes(".version"));
    assert.equal(new Set(keys).size, keys.length, `${f}: 판(version)에 묶인 key 가 두 번 나온다 - ${keys.join(" | ")}`);
  }
});

test("ORB-288 D-21 - the work item's 담당 칸 names who picked it and what it waits for (card decision → apply → next tick); nothing when no card", () => {
  const card = (status: string, agentId: unknown = "ag1") => ({ id: "ap/1", status, payload: { agentId } });
  assert.deepEqual(pickedBy([card("open")]), { agentId: "ag1", text: "시작 카드 결정 대기", href: "#/approvals/ap%2F1" });
  assert.deepEqual(pickedBy([card("answered")]), { agentId: "ag1", text: "시작 카드 적용 대기", href: "#/approvals/ap%2F1" });
  // 적용·거절·낡은 카드는 집음 표시가 아니다 - 적용된 것은 줄(queue)에 서 있을 때만 '다음 틱에 시작'.
  for (const s of ["applied", "stale", "expired", "rejected"]) assert.equal(pickedBy([card(s)]), null, s);
  assert.deepEqual(pickedBy([card("applied")], [{ approvalId: "ap1", agentId: "ag2", claimedAt: null }]), { agentId: "ag2", text: "시작 카드 적용됨 · 다음 확인 때 시작", href: "#/approvals/ap1" });
  assert.equal(pickedBy([], [{ approvalId: "ap1", agentId: "ag2", claimedAt: "2026-11-15T00:00:00Z" }]), null, "이미 시작한 줄은 기다림이 아니다");
  assert.equal(pickedBy([card("open", 3)]), null, "에이전트 id 가 없는 카드로 집음을 지어내지 않는다");
  const w = ui("pages/work.tsx");
  assert.match(w, /\["담당", <AssigneeCell w=\{w\} picked=\{d\.data \? pickedBy\(d\.data\.startCards, d\.data\.queue\) : null\} \/>\]/);
  // 이 칩은 착수 카드를 낸 쪽(pickerOfCard - 담당이 직속의 이슈를 가져오면 담당)이다. 일할 쪽(이슈의 담당)이 아니므로 '맡은'이라고 부르지 않는다(리뷰 3차)
  assert.match(w, /<span className="text-muted-foreground">· 가져온 에이전트:<\/span>/);
  assert.doesNotMatch(w, /맡은 에이전트:/, "카드를 낸 쪽을 맡은 에이전트라고 부른다");
});

test("ORB-288 S72·S62 - wake lines: a pickup that raised a start card says so with a way to it; a held pickup is ◇ 보류 with a Korean reason, never ✓ 끝 or '다른 결과'", () => {
  const base = { status: "done", work: "pickup", error: null, projectId: "p1", target: { workItemId: "wi1" } };
  const proposed = wakeLine({ ...base, outcome: "proposed" });
  assert.equal(proposed.state, "done");
  assert.equal(proposed.text, "시작 카드를 냈어요 - 결정을 기다려요");
  assert.deepEqual(proposed.link, { text: "시작 카드 보기", href: "#/work/wi1" });
  assert.equal(proposed.code, "proposed", "원값은 작은 표지로만");
  const held = wakeLine({ ...base, outcome: "held:hold", error: "no_isolated_executor: 격리 실행 환경도 이 PC 무인 실행 허용 카드도 없어요" });
  assert.equal(held.state, "held");
  assert.equal(isHeldOutcome("held:hold"), true);
  assert.equal(held.text, "보류했어요 - 이유가 풀리면 다시 가져와요");
  assert.equal(held.reason, "격리 실행 환경도 이 PC 무인 실행 허용 카드도 없어요");
  assert.equal(held.reasonCode, "no_isolated_executor");
  assert.ok(held.steps.some((s) => s.href === "#/exec"), "풀러 갈 길이 없다");
  assert.equal(held.code, "held:hold");
  // 막힘을 풀면 서버가 옛 기록을 'held:hold:reset' 으로 바꾼다(resetHeldPickups) - 여전히 보류 이력이다(Codex r1).
  const reset = wakeLine({ ...base, outcome: "held:hold:reset", error: "no_isolated_executor: 격리 실행 환경도 이 PC 무인 실행 허용 카드도 없어요" });
  assert.equal(reset.state, "held");
  assert.equal(reset.text, "보류했어요 - 그 뒤 멈춤을 풀어 다시 가져와요");
  assert.equal(reset.reason, "격리 실행 환경도 이 PC 무인 실행 허용 카드도 없어요");
  assert.deepEqual(reset.link, { text: "이슈 보기", href: "#/work/wi1" });
  assert.equal(isHeldOutcome("skipped:hold:reset"), true);
  for (const o of ["proposed", "holder", "x:holdout", "held:hold:again", "transient"]) assert.equal(isHeldOutcome(o), false, o);
  for (const l of [proposed, held]) for (const t of [l.text ?? "", l.reason ?? ""]) assert.equal(/proposed|held:hold|다른 결과|제안을 받았어요/.test(t), false, t);
  // 이미 있는 문장은 그대로(transient:hold 등) · 집기 아닌 깨우기는 예전 문장 · 실패는 실패 그대로.
  assert.equal(wakeLine({ ...base, status: "done", work: "watch", outcome: "no-repo" }).text, "점검할 저장소·브랜치가 없었어요");
  assert.equal(wakeLine({ ...base, work: "routine", outcome: "proposed" }).text, "제안을 받았어요");
  assert.equal(wakeLine({ ...base, status: "failed", outcome: "transient:hold", error: "x" }).state, "failed");
  assert.equal(wakeLine({ ...base, status: "queued", outcome: null }).text, null);
  const hb = ui("pages/heartbeat.tsx");
  // ORB-510 R10: 깨움 보류는 공용 표의 '◇ 보류'(warn)를 그대로 쓴다
  assert.match(hb, /held: SHARED_STATUS\.held,/);
  assert.deepEqual(SHARED_STATUS.held, { sym: "◇", text: "보류", tone: "warn" });
  assert.match(hb, /<StateBadge k=\{line\.state\} table=\{WAKE_STATE\} \/>/);
  assert.match(hb, /const code = line\.reasonCode \?\? line\.code \?\? w\.skipReason;/);
  assert.match(hb, /line\.text && <span title=\{code === "proposed" \? code : undefined\}>\{line\.text\}<\/span>/);
  assert.match(hb, /<CodeHint code=\{code === "proposed" && line\.text \? null : code\} \/>/);
});

test("ORB-288 real heartbeat - auto-pickup raises a start card: the wake reads '착수 카드를 냈어요' and the card names the lead the work page will show", async () => {
  const w = world({ agent: { autoPickup: true } });
  const item = createWork(w.app, { projectId: w.project.id, title: "위임할 일" }, "test");
  await reconcile(w.app);
  await reconcile(w.app);
  const wake = listWakes(w.app, { projectId: w.project.id }).find((x) => x.work === "pickup" && x.status === "done");
  assert.ok(wake, "집기 깨우기가 끝나지 않았다");
  assert.equal(wake.outcome, "proposed");
  const line = wakeLine(wake);
  assert.equal(line.text, "시작 카드를 냈어요 - 결정을 기다려요");
  assert.equal(line.link?.href, `#/work/${encodeURIComponent(item.id)}`);
  const cards = listApprovals(w.app, { kind: "delegate-start", status: ["open"] });
  assert.equal(cards.length, 1);
  assert.equal(getWork(w.app, item.id).assigneeAgentId, null, "집기가 담당을 바꾸면 안 된다(서버 그대로)");
  assert.equal(pickedBy(cards)?.agentId, w.lead.id, "이슈 화면이 집은 리드를 못 찾는다");
});

test("ORB-288 real heartbeat - auto-start without an isolated place or unattended card: the wake is ◇ 보류 with the reason, not ✓ 끝", async () => {
  const w = world({ agent: { autoPickup: true } });
  const a = getAgent(w.app, w.lead.id);
  updateAgent(w.app, a.id, a.version, { autoStart: true }, "person:owner");
  createWork(w.app, { projectId: w.project.id, title: "바로 시작할 일" }, `person:${w.owner.id}`); // 사람이 만든 local 일감만 카드 없이 착수(D-007)
  await reconcile(w.app);
  await reconcile(w.app);
  const wake = listWakes(w.app, { projectId: w.project.id }).find((x) => x.work === "pickup" && x.status === "done");
  assert.ok(wake, "집기 깨우기가 끝나지 않았다");
  assert.ok(isHeldOutcome(wake.outcome), `막힌 집기인데 결과가 ${wake.outcome}`);
  const line = wakeLine(wake);
  assert.equal(line.state, "held");
  assert.ok(line.reason !== null && line.reason !== "" && !/^[A-Za-z_]+: /.test(line.reason), `이유: ${line.reason}`);
});
