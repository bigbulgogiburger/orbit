// 위임 API(ORB-12) - 일감을 담당에게 맡기기·위임 멈추기·run 한 건 보기·일감의 위임 기록.
// 맡기기·멈추기는 저장소 코드·두뇌를 내 권한으로 돌리는 일이라 이 프로젝트의 결정 권한(owner·approver)이 있는 사람만.
import { cardIdFor, getApproval, sweepExpired } from "../../approvals/approvals.ts";
import { permissionRequestsByRun, writeDenials } from "../../approvals/brain-permission.ts";
import { ledgerStatusOfRuns } from "../../budget/ledger.ts";
import type { App } from "../../core/app.ts";
import { all } from "../../core/db.ts";
import { OrbitError, idOf, intIn } from "../../core/errors.ts";
import { DELEGATE_START, SANDBOX_NOTE, beginDelegate, cancelDelegate, delegateRunsOf, diagnosisCheckoutId, isLive, listQueue } from "../../delegate/index.ts";
import { type Person, canApprove } from "../../org/projects.ts";
import { getRun } from "../../org/runs.ts";
import { getWork } from "../../org/work.ts";
import { route } from "../router.ts";

function mustApprove(app: App, person: Person, projectId: string | null): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 결정 권한이 없어요`);
}

const ROOT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

route("POST", "/api/work/:id/delegate", async ({ app, params, body, person, actor }) => {
  const w = getWork(app, idOf(params.id, "이슈"));
  mustApprove(app, person, w.projectId);
  const agentId = body.agentId === undefined || body.agentId === null || body.agentId === "" ? null : idOf(body.agentId, "에이전트");
  let repoRoot: string | null = null;
  if (body.repoRoot !== undefined && body.repoRoot !== null && body.repoRoot !== "") {
    if (typeof body.repoRoot !== "string" || !ROOT.test(body.repoRoot)) throw new OrbitError("BAD_INPUT", "저장소 루트 커밋 모양이 아니에요");
    repoRoot = body.repoRoot;
  }
  const seenVersion = body.version === undefined ? undefined : intIn(body.version, "version", 1, Number.MAX_SAFE_INTEGER);
  const s = (await beginDelegate(app, { workItemId: w.id, agentId, repoRoot, seenVersion, actor, trigger: "human", reason: "웹에서 사람이 위임", beforeStart: () => mustApprove(app, person, w.projectId) }));
  return { runId: s.runId, status: s.status, hold: s.hold, note: SANDBOX_NOTE };
});

route("POST", "/api/runs/:id/cancel", async ({ app, params, person, actor }) => {
  const r = getRun(app, params.id as string);
  mustApprove(app, person, r.projectId);
  const out = await cancelDelegate(app, r.id, actor);
  return { run: out.run, settled: out.settled };
});

route("GET", "/api/runs/:id", ({ app, params }) => {
  const r = getRun(app, params.id as string);
  // 링크로 연 run 도 목록과 같이 원장 상태를 싣는다 - 구독 run 이 금액으로 보이지 않게(ORB-539, Codex d1).
  const ledger = ledgerStatusOfRuns(app, [r.id]).get(r.id);
  return { run: ledger === undefined ? r : { ...r, costLedger: ledger }, live: isLive(r.id) };
});

route("GET", "/api/work/:id/runs", ({ app, params }) => {
  const id = idOf(params.id, "이슈");
  // 이 일감의 착수 카드(같은 대상 = 같은 card_id) 최근 5개 - 다른 일감의 카드가 많아도 빠지지 않게 card_id 로 바로 찾는다.
  sweepExpired(app);
  // 표시용 사실 - 쓰기 거부와 같은 근거 실행의 요청 상태. 기존 id는 열린 요청에만 준다.
  const requests = permissionRequestsByRun(app);
  const runs = delegateRunsOf(app, id).map((r) => {
    const permissionRequest = requests.get(r.id) ?? null;
    const open = permissionRequest?.status === "open" || permissionRequest?.status === "answered";
    return { ...r, live: isLive(r.id), writeDenied: writeDenials(r).length > 0, permissionRequestId: open ? permissionRequest.id : null, permissionRequest };
  });
  const cards = all<{ id: string }>(app.db, "SELECT id FROM approvals WHERE card_id = ? ORDER BY version DESC LIMIT 5", cardIdFor(DELEGATE_START, id)).map((r) => getApproval(app, r.id));
  const diagnosisRunId = diagnosisCheckoutId(app, getWork(app, id));
  return { runs, startCards: cards, queue: listQueue(app, { workItemId: id, limit: 10 }), note: SANDBOX_NOTE, diagnosisRunId };
});
