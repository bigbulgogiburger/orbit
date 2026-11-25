// ORB-318 — 게이트·카드·확인창이 실제 상태와 다른 말을 하던 자리(UAT45 재확인 T036·T059·S109·S077·S083·T070·T086·S135·T063·S107 + 여정 Z-09·두 원천).
// 고친 것을 되돌리면 이 단언들이 실패한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { getApproval } from "../../src/approvals/approvals.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { gitSnapshot } from "../../src/deploy/card.ts";
import { TARGET_MOVED_TEXT, reasonText } from "../../src/merge/gate.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { addPerson, addRepo, getProject } from "../../src/org/projects.ts";
import { runCheck } from "../../src/runner/check.ts";
import { git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { addTimeEntry, deleteTimeEntry, requestTimeConfirm } from "../../src/sism/index.ts";
import { endedCardView } from "../../ui/src/lib/card-text.ts";
import { HUMAN_NEEDS_CHECK, HUMAN_TARGET_MOVED, humanApproveWhy } from "../../ui/src/lib/check-help.ts";
import { AGENT_BRAIN_FIELD, readNextStep } from "../../ui/src/lib/clarify.ts";
import { wakeConfirm } from "../../ui/src/lib/confirm.ts";
import { targetOffConfirm } from "../../ui/src/lib/deploy-guide.ts";
import { deployNextSteps, mergedRangeOf } from "../../ui/src/lib/deploy-text.ts";
import { type MergeGate, gateChips, nothingToMerge } from "../../ui/src/lib/merge-gate.ts";
import { NOTE_MAX, NOTE_PAGE, canLoadMoreNotes, notesQuery } from "../../ui/src/lib/note-page.ts";
import { runLine } from "../../ui/src/lib/run-text.ts";
import { commit, initRepo, projectFiles, tapScript, tmp, writeAgents } from "../runner/helpers.ts";
import { world as sismWorld } from "../sism/helpers.ts";
import { type World, decide, gateOf, mergeWorld, web } from "../merge/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const H = (c: string): string => c.repeat(40);

test("ORB-318 Z-09 push 안 한 merge 커밋: 링크는 「원격으로 push」가 있는 merge 범위(head·base) 화면으로 - 기본 범위로 보내지 않는다", async () => {
  // 화면: 서버가 준 병합 범위로만 길을 그린다
  assert.deepEqual(deployNextSteps("COMMIT_NOT_ON_REMOTE", { projectId: "p 1", repoRoot: "abc", merged: { mergedHead: H("a"), mergedBase: H("b") } }), [{ text: "merge 화면에서 원격으로 push", href: `#/projects/p%201/repos/abc?head=${H("a")}&base=${H("b")}` }]);
  assert.deepEqual(deployNextSteps("COMMIT_NOT_ON_REMOTE", { projectId: "p1", repoRoot: "abc" }), [], "merge 범위를 모르는데 단추 없는 기본 범위로 보냈다");
  assert.equal(mergedRangeOf({ mergedHead: "main", mergedBase: H("b") }), null, "커밋 id 가 아닌 값으로 주소를 짓는다");
  // main 이 아닌 가지에 병합했으면 그 가지로 연다 — 병합 기록은 대상 가지가 같아야 찾는다(Codex r1)
  assert.deepEqual(deployNextSteps("COMMIT_NOT_ON_REMOTE", { projectId: "p", repoRoot: "abc", merged: { mergedHead: H("a"), mergedBase: H("b"), mergedTarget: "release/1.2" } })[0]?.href, `#/projects/p/repos/abc?head=${H("a")}&base=${H("b")}&target=release%2F1.2`);
  assert.equal(mergedRangeOf({ mergedHead: H("a"), mergedBase: H("b"), mergedTarget: "../x" })?.target, null, "branch 꼴이 아닌 값을 주소로 넘긴다");
  assert.match(read("ui/src/app.tsx"), /initialTarget=\{branchOk\(r\.query\.get\("target"\)\) \? r\.query\.get\("target"\)! : ""\}/);
  assert.match(read("ui/src/pages/repo.tsx"), /const \[target, setTarget\] = useState\(initialTarget\);/, "주소의 target 을 게이트가 쓰지 않는다");
  assert.match(read("ui/src/components/deploy.tsx"), /deployNextSteps\(errorCode,\{projectId,repoRoot:rootCommit,merged:errorDetail\}\)/);
  assert.match(read("ui/src/components/deploy.tsx"), /setErrorDetail\(e instanceof ApiError\?e\.detail:null\)/);
  // 서버: 실제로 병합한 뒤 push 하지 않은 main 으로 카드를 받으면 거절 detail 에 병합 범위(첫 부모 = base, 둘째 부모 = head)
  const w = await mergeWorld();
  await decide(w);
  const g = await gateOf(w);
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const r = await mergeNow(w.app, { projectId: w.projectId, path: w.path, head: g.head as string, base: g.base as string, targetRef: g.targetRef, person: w.owner, seenGateHash: g.gateHash, via: web });
  const root = getProject(w.app, w.projectId).repos[0]!.rootCommit;
  const parents = git(w.path, ["rev-list", "--parents", "-n", "1", r.newOid]).trim().split(" ");
  await assert.rejects(gitSnapshot(w.app, { projectId: w.projectId, root, branch: "main", remote: "origin" }), (e: unknown) => {
    assert.ok(e instanceof OrbitError && /^COMMIT_NOT_ON_REMOTE: /.test(e.message), String(e));
    assert.deepEqual(e.detail, { mergedBase: parents[1], mergedHead: parents[2], mergedTarget: "main" });
    assert.equal(parents[2], g.head, "둘째 부모가 merge 한 head 다");
    return true;
  });
});

const gate = (blockers: string[], verdict = "HOLD"): MergeGate => ({ verdict, blockers: blockers.map((code) => ({ code, message: code })), reasons: [], explain: [], evidence: null } as unknown as MergeGate);

test("ORB-318 T059·S109 합칠 것이 없는 변경: 판정은 보류 그대로, 화면은 검사·리뷰를 다시 권하지 않는다(풀 길 단추·사람 검토 칸·머리 단추 없음)", () => {
  assert.equal(nothingToMerge(gate(["ALREADY_MERGED"])), true);
  assert.equal(nothingToMerge(gate(["CONFLICT"])), false);
  assert.equal(nothingToMerge(gate(["ALREADY_MERGED"], "PASS")), false);
  const m = read("ui/src/components/merge-gate.tsx");
  assert.match(m, /const nothing = nothingToMerge\(g\);\n\s*const fixFor = \(code: string, fix\?: GateFix \| "none"\): ReactNode => \{\n\s*if \(nothing \|\| fix === "none"\) return null;/, "합칠 것이 없는데 「검사 실행」·「AI 리뷰」를 줄마다 단다");
  assert.match(m, /\) : nothing \? \(\n\s*<>\n\s*<Notice tone="info"[^]*?<b>합칠 것이 없어요<\/b>[^]*?data-testid="nothing-to-merge"[^]*?\{warnings\}/, "남은 안내를 접지 않고 늘어놓는다");
  assert.match(m, /\{!gate\.refreshing && needsHuman\(g\) && !nothing && \(/, "합칠 것이 없는데 사람 검토 칸이 「검사 실행」을 권한다");
  assert.match(m, /nothing \? "합칠 것이 없어요" : "아직 합치면 안 돼요"/);
  const repo = read("ui/src/pages/repo.tsx");
  assert.match(repo, /const nothingHere = noDecision !== null \|\| \(gate\.error === null && nothingToMerge\(gate\.data\)\);/);
  assert.match(repo, /\{showCheck && !nothingHere && checkButton\(\)\}\{!nothingHere && reviewButton\(\)\}/, "빈 변경 머리에 「검사 실행」·「AI 리뷰」");
  assert.match(repo, /const primaryCheck = !nothingHere && main === "check" \? checkButton\(false, true\) : null;/, "빈 변경의 상태 띠에 「검사 실행」");
  assert.match(repo, /: !nothingHere && main === "review" \? reviewButton\(false, true\) : null/, "빈 변경의 상태 띠에 「AI 리뷰」");
});

test("ORB-318 T036 검사 실패 칸: '실패' 에 '증거 없음'(NO_EVIDENCE) 코드를 붙이지 않는다", () => {
  assert.match(read("src/runner/status.ts"), /case "failed":\n[^\n]*\n\s*return make\("FAILED", \{ receiptId: latest\.id, reasons: verdict\.reasons\.filter\(\(r\) => r !== "NO_EVIDENCE"\) \}\);/);
});

test("ORB-318 S077 대상 branch 가 움직여 합친 결과가 다르면: 원인과 할 일을 한 줄로, 「검사 실행」을 권하지 않는다(판정은 그대로)", async () => {
  const facts = { aiFindings: false, cardApproved: false, anyAnswer: true, targetMoved: true };
  for (const r of ["STALE", "NO_EVIDENCE", "OTHER_TREE", "RECHECK_REQUIRED"] as const) assert.equal(reasonText(r, facts), TARGET_MOVED_TEXT, r);
  assert.notEqual(reasonText("STALE", { ...facts, targetMoved: false }), TARGET_MOVED_TEXT);
  assert.equal(humanApproveWhy({ state: "STALE", receiptId: "r", targetMoved: true }), HUMAN_TARGET_MOVED);
  assert.equal(humanApproveWhy({ state: "STALE", receiptId: "r" }), HUMAN_NEEDS_CHECK);
  assert.doesNotMatch(HUMAN_TARGET_MOVED, /「검사 실행」/);
  const ev = { check: { state: "STALE", label: "", receiptId: "r", targetMoved: true }, ai: { state: "NO_FINDINGS" }, humanReviews: [], decision: { answer: null, effective: false } } as unknown as NonNullable<MergeGate["evidence"]>;
  assert.equal(gateChips(ev)[0]!.text, "검사 - 합친 결과와 다름", "방금 검사했는데 '검사 오래됨'");
  // 실제 게이트: 대상 가지(main)가 head 에 없는 커밋을 가진 채 head 를 검사·리뷰했다
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "feature.txt": "f\n" }, "feature");
  git(dir, ["checkout", "-q", "main"]);
  const tip = commit(dir, { "other.txt": "o\n" }, "other");
  git(dir, ["checkout", "-q", "feat"]);
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, "clean");
  await runCheck({ repoDir: dir, home, env: process.env, base: tip, head });
  await runReview({ repoDir: dir, home, env: process.env, base: tip, head });
  const app = memApp({ home });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  const w = { s: { dir, home, base: tip, head }, app, owner, project, projectId: project.id, path: dir } as World;
  await decide(w); // 승인이 살아 있으면 RECHECK_REQUIRED 도 같이 나온다 — 같은 원인 두 줄이 한 줄로 합쳐지는지 본다
  const g = await gateOf(w, { base: tip });
  assert.ok(g.reasons.includes("OTHER_TREE") && g.reasons.includes("RECHECK_REQUIRED"), g.reasons.join(","));
  assert.equal(g.verdict, "HOLD", "판정은 보류 그대로");
  assert.equal(g.evidence?.check.targetMoved, true);
  const rows = g.explain.filter((x) => x.text === TARGET_MOVED_TEXT);
  assert.equal(rows.length, 1, `같은 원인을 한 줄로: ${JSON.stringify(g.explain)}`);
  assert.equal(rows[0]!.fix, "none", "「검사 실행」을 권한다 - 눌러도 같은 결과");
  assert.ok(g.reasons.includes("OTHER_TREE"), "판정 이유 코드는 그대로");
});

test("ORB-318 S083 공수 기록을 지우면 확정 카드는 적용 전에도 바로 만료 - 만료 띠에는 공수 탭으로 가는 다음 길", () => {
  const w = sismWorld();
  addTimeEntry(w.app, { projectId: w.project.id, personId: w.approver.id, minutes: 30, date: "2026-10-15" }, "test");
  const card = requestTimeConfirm(w.app, { projectId: w.project.id, month: "2026-10" }, "test");
  assert.equal(getApproval(w.app, card.id).status, "open");
  const entryId = (card.payload as { entries: { id: string }[] }).entries[0]!.id;
  deleteTimeEntry(w.app, entryId, "test");
  const after = getApproval(w.app, card.id);
  assert.equal(after.status, "expired", "지운 기록을 '결정 대기'로 계속 보인다");
  assert.equal(after.expiredReason, "카드를 낸 뒤 공수 기록이 지워졌어요");
  assert.deepEqual(endedCardView({ kind: "time-confirm", status: "expired", expiredReason: after.expiredReason, projectId: w.project.id })?.next, { text: "공수 탭에서 카드 새로 받기", href: "#/sism?tab=time" });
});

test("ORB-318 배포 대상 끄기 확인창: 받아 둔 열린·접수된 카드가 만료된다는 것을 먼저 말한다", () => {
  assert.match(targetOffConfirm(2), /^이 대상으로 받아 둔 열린 배포 카드 2장\(접수된 것 포함\)이 만료돼요\. /);
  assert.doesNotMatch(targetOffConfirm(0), /만료돼요/);
  assert.match(read("ui/src/components/deploy.tsx"), /confirm=\{targetOffConfirm\(t\.openCards\?\?0\)\}/);
  assert.match(read("src/deploy/store.ts"), /SELECT COUNT\(\*\) AS n FROM approvals WHERE kind='deploy' AND status IN \('open','answered'\) AND json_extract\(payload,'\$\.targetId'\)=\?/);
  assert.match(read("src/web/api/deploy.ts"), /openCards:openCards\(c\.app,t\.id\)/);
});

test("ORB-318 T070·T086 확인창·카드 문구는 실행 환경을 본다 - docker 면 컨테이너 안, 무인 위임·진단은 모델 장소도 격리여야", () => {
  assert.match(wakeConfirm(true), /격리 실행 환경\(컨테이너, 네트워크 없음\) 안에서/);
  assert.doesNotMatch(wakeConfirm(true), /이 PC 에서 내 권한으로|보안 샌드박스 아님/);
  assert.match(wakeConfirm(false), /이 PC 에서 내 권한으로 돌려요\(보안 샌드박스 아님\)/);
  assert.match(read("ui/src/pages/heartbeat.tsx"), /confirm=\{wakeConfirm\(c\.unattended\.isolated\)\}/);
  const kinds = read("src/approvals/kinds.ts");
  assert.doesNotMatch(kinds, /이 허용 없이도 무인 실행이 돼요/, "docker 만으로 무인 위임·진단까지 열린다고 한다");
  assert.match(kinds, /무인 위임·진단은 모델의 실행 환경도 격리여야 열려요/);
  const exec = read("ui/src/pages/exec.tsx");
  assert.match(exec, /const DOCKER_MODEL_NOTE = "자동 위임과 진단은 모델도 docker에서 돌아야 해요\."/);
  assert.match(exec, /자동 검사는 네트워크 없이 docker 안에서 돌아요\. \$\{DOCKER_MODEL_NOTE\}/);
});

test("ORB-318 S135 '모델을 Claude Code 로 바꾼 뒤' 링크: 같은 화면이면 모델 고르기 칸으로 옮긴다", () => {
  const n = readNextStep({ purpose: "work", repo: { read: false, reason: "이 모델은 Claude Code 가 아니에요" }, projectId: "p" } as never, "agt-1");
  assert.equal(n?.focus, AGENT_BRAIN_FIELD);
  assert.ok(read("ui/src/pages/org.tsx").includes(`fieldAria("${AGENT_BRAIN_FIELD}")`), "옮길 칸의 id 가 다르다");
  assert.match(read("ui/src/components/work-chat.tsx"), /onClick=\{\(e\) => \{ if \(next\.focus && document\.getElementById\(next\.focus\)\) \{ e\.preventDefault\(\); focusSection\(next\.focus\); \} \}\}/);
});

test("ORB-318 T063 홈 알림: 30건에서 끊기지 않고 「더 보기」로 서버 상한까지", () => {
  assert.equal(notesQuery(NOTE_PAGE), "/api/notifications?limit=30");
  assert.equal(notesQuery(10_000), `/api/notifications?limit=${NOTE_MAX}`);
  assert.equal(canLoadMoreNotes(30, 30), true);
  assert.equal(canLoadMoreNotes(12, 30), false);
  assert.equal(canLoadMoreNotes(NOTE_MAX, NOTE_MAX), false);
  const h = read("ui/src/pages/home.tsx");
  assert.match(h, /useApi<\{ notifications: Notification\[\] \}>\(notesQuery\(noteLimit\)\)/);
  assert.match(h, /canLoadMoreNotes\(notes\.data\?\.notifications\.length \?\? 0, noteLimit\) && \([^]*?onClick=\{\(\) => setNoteLimit\(\(n\) => n \+ NOTE_PAGE\)\}/);
  assert.doesNotMatch(h, /"\/api\/notifications\?limit=30"/);
});

test("ORB-318 S107 사람이 멈춘 스킬 만들기 턴: 빨간 오류가 아니라 '사람이 멈췄어요' - 데몬 종료와 나눈다", () => {
  const line = runLine({ status: "cancelled", outcome: "stopped-by-person", summary: "사람이 멈췄어요", error: null } as never);
  assert.equal(line.text, "사람이 멈췄어요");
  assert.equal(line.reason, null, "빨간 오류 줄이 남는다");
  const d = read("src/skills/draft-runs.ts");
  assert.match(d, /active\.forEach\(\(x\) => x\.abort\.abort\(HUMAN_STOP\)\);/);
  assert.match(d, /xs\.forEach\(\(x\) => x\.abort\.abort\(DAEMON_STOP\)\);/);
  assert.match(d, /const humanStopEnd = \(\): RunEnd => \(\{ status: "cancelled", outcome: "stopped-by-person", summary: HUMAN_STOP_TEXT \}\);/);
  assert.equal((d.match(/signal\.aborted && signal\.reason === HUMAN_STOP \?/g) ?? []).length, 2, "사람이 멈춘 실행에 오류 글을 남기는 길이 있다");
  assert.doesNotMatch(d, /사람 또는 데몬이 중단했어요/);
});

test("ORB-318 J-28 viewer 트래커 PR 「받기」: 서버(mustApprove)와 같은 판정으로 미리 끄고 이유 한 줄 - 눌러야 거절되지 않는다", () => {
  const h = read("ui/src/components/host-changes.tsx");
  assert.match(h, /const why = usePermit\(\)\.why\("decide", projectId\);/);
  assert.match(h, /<Input id=\{`hc-ref-\$\{trackerId\}`\} value=\{ref\} disabled=\{why !== null\}/, "번호 칸이 켜져 있다");
  assert.match(h, /disabled=\{why !== null \|\| ref\.trim\(\) === ""\}/, "「받기」가 viewer 에게 켜진다");
  assert.match(h, /<Why why=\{why\} className="text-right" \/>/, "꺼진 이유가 보이지 않는다");
  assert.equal((h.match(/disabled=\{why !== null\}/g) ?? []).length, 3, "번호 칸·다시 읽기·지우기 가운데 켜진 채 거절되는 것이 있다");
  assert.match(read("ui/src/pages/trackers.tsx"), /<HostChanges trackerId=\{t\.id\} kind=\{t\.kind\} projectId=\{t\.projectId\} onChange=\{onChange\} \/>/);
  // 서버 판정과 같은가 — 받기·다시 읽기·지우기 모두 결정 권한
  const api = read("src/web/api/tracker.ts");
  assert.equal((api.match(/mustApprove\(app, person, (?:t|hc)\.projectId\);/g) ?? []).length >= 3, true);
});

test("ORB-318 S124 viewer 실행 환경: 서버(canManageProject)와 같은 판정으로 select·「바꾸기」를 미리 끈다 - 확인창까지 가서 거절되지 않는다", () => {
  const e = read("ui/src/pages/exec.tsx");
  assert.match(e, /const manageWhys = projects\.map\(\(p\) => permit\.why\("manage", p\.id\)\);/);
  assert.match(e, /<NativeSelect \{\.\.\.fieldAria\(`project-location-\$\{p\.id\}`\)\} size="sm" value=\{pick\} disabled=\{manageWhy !== null\}/, "select 가 viewer 에게 켜져 있다");
  assert.match(e, /disabled=\{manageWhy !== null \|\| pick === p\.execLocation/, "「바꾸기」가 viewer 에게 켜진다");
  assert.match(e, /disabledReason=\{manageWhy !== null \? \(quiet \? null : manageWhy\) :/);
  assert.match(e, /<Why why=\{sharedWhy\} \/>/, "모든 줄이 같은 이유인데 머리에 한 번 보이지 않는다");
  assert.match(read("src/web/api/exec.ts"), /route\("POST", "\/api\/projects\/:id\/exec-location"[^]*?canManageProject\(app, person\.id, params\.id as string\)/, "서버 판정이 바뀌면 화면 판정도 바꿔야 한다");
});

test("ORB-318 S003 다른 탭 로그인 바뀜 안내는 한 번 - 창 안 띠가 있으면 위 띠는 숨고, 막힌 제출은 알림 대신 띠의 「새로 고침」으로", () => {
  const b = read("ui/src/components/session-banner.tsx");
  assert.match(b, /data-session-banner=\{inline \? "inline" : "top"\}/);
  assert.match(b, /"sticky top-0 z-\[60\] border-b \[body:has\(\[data-session-banner=inline\]\)_&\]:hidden"/, "창 안 띠와 위 띠가 함께 보이고 위 띠가 창 제목을 덮는다");
  const m = read("ui/src/main.tsx");
  assert.match(m, /const banner = visibleBannerButton\(\);\n\s*if \(banner !== null\) banner\.focus\(\);\n\s*else toast\(SESSION_CHANGED_REASON, "warn"\);/, "띠가 보이는데 같은 말을 알림으로 또 한다");
});

test("ORB-318 S035 로그인이 바뀐 옛 탭: 본문이 끝없는 로딩 뼈대로 남지 않고 '새로 고침해야 보여요'", () => {
  const c = read("ui/src/components/common.tsx");
  assert.match(c, /export function PageSkeleton\(\) \{\n[^\n]*\n\s*const changed = useStore\(sessionChangeStore\) !== null;\n\s*if \(changed\) return <EmptyState title="새로 고침해야 보여요" hint=\{STALE_TAB_HINT\} \/>;/);
  assert.match(c, /STALE_TAB_HINT = "다른 탭에서 로그인이 바뀌어[^"]*「새로 고침」/);
  // 전제: 옛 탭은 새 결과를 넣지 않는다(#276) — 이 전제가 바뀌면 이 안내도 다시 본다
  assert.match(read("ui/src/hooks/use-api.ts"), /sessionChangeStore\.get\(\) !== null\) return false;/);
});
