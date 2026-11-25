// 하트비트가 끼우는 문 - 입장 검사 두 개(ESTOP·무인 실행 조건)와 승인 카드 종류 하나(heartbeat-stuck).
// 모듈을 읽는 순간 등록한다(데몬·웹·CLI 어디서 읽어도 같은 한 번).
import { type Approval, issueApproval, registerApprovalKind } from "../approvals/approvals.ts";
import { getBrain } from "../brains/registry.ts";
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, one, tx } from "../core/db.ts";
import { type Admission, type AdmissionRequest, onRunEnded, registerAdmission, registerOpsWake } from "../core/hooks.ts";
import { josa } from "../core/josa.ts";
import { getAgent, holdAgent, releaseAgent } from "../org/agents.ts";
import { getProject } from "../org/projects.ts";
import { getRun } from "../org/runs.ts";
import { estopState } from "./estop.ts";
import { claimWake, clearStrikes, enqueueWake, finishWake, resetHeldPickups, setWakeRun } from "./store.ts";

registerOpsWake({
  begin: (app, r) => {
    // 깨움 출처는 사실대로(ORB-301) - 사람이 누른 진단은 '사람이 깨움'(manual·human), 자동 진단만 관측 일감에서 온 깨움(tracker·auto).
    const human = r.trigger === "human";
    const { wake } = enqueueWake(app, { projectId: r.projectId, agentId: r.agentId, source: human ? "manual" : "tracker", trigger: human ? "human" : "auto", work: "pickup", reason: "모니터링 이슈 진단", key: ["observe", r.workItemId, String(r.version)], target: { workItemId: r.workItemId, observe: true } });
    if (claimWake(app, wake.id, 900) === null) return null;
    setWakeRun(app, wake.id, r.runId);
    return wake.id;
  },
  end: (app, id, outcome) => { finishWake(app, id, "done", { outcome }); },
});
// Operations wakes belong to the diagnosis, never to the repository delegate retry path.
onRunEnded("observe-wake", (app, e) => {
  if (one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wakes'") === undefined) return;
  const r = getRun(app, e.runId);
  for (const w of all<{ id: string }>(app.db, "SELECT id FROM wakes WHERE run_id = ? AND status = 'claimed' AND json_extract(target, '$.observe') = 1 LIMIT 100", r.id)) {
    finishWake(app, w.id, r.status === "succeeded" ? "done" : "failed", { outcome: r.outcome ?? "observe-unconfirmed" });
  }
});

/** 담당 에이전트가 같은 일에서 막혀 사람에게 넘길 때 거는 멈춤 사유. */
export const STUCK_HOLD = "heartbeat-stuck";
export const NO_ISOLATED = "no_isolated_executor";

export type Unattended = { ok: boolean; isolated: boolean; allowLocal: boolean; reason: string };

const tableExists = (app: App, name: string): boolean => one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name) !== undefined;

/**
 * 그 프로젝트의 실행 장소가 격리 장소인가. exec_locations 표(ORB-33)가 없으면 격리 없음으로 본다.
 * 표 모양을 모르는 채로 읽으므로 isolated 칸이 없거나 읽다 오류가 나면 격리 없음이다(fail-closed). local 은 늘 격리 아님.
 * 이름이 id·name 여러 줄에 걸리면(모호함) 걸린 줄이 모두 격리일 때만 격리로 본다 - 아무 줄 하나를 골라 열지 않는다.
 */
function isolatedLocation(app: App, location: string): boolean {
  if (location === "local" || !tableExists(app, "exec_locations")) return false;
  try {
    const cols = all<{ name: string }>(app.db, "PRAGMA table_info(exec_locations)").map((c) => c.name);
    if (!cols.includes("isolated")) return false;
    const keys = ["id", "name"].filter((c) => cols.includes(c));
    if (keys.length === 0) return false;
    const rows = all<Record<string, unknown>>(app.db, `SELECT * FROM exec_locations WHERE ${keys.map((k) => `${k} = ?`).join(" OR ")} LIMIT 20`, ...keys.map(() => location));
    if (rows.length === 0) return false;
    return rows.every((r) => !(cols.includes("kind") && r.kind === "local") && Number(r.isolated) === 1);
  } catch {
    return false;
  }
}

/** 사람 없이 이 프로젝트에서 코드를 돌려도 되는가(G4) - 격리 실행 장소가 있거나, "무인 로컬 실행 허용" 카드가 적용됐을 때만. */
export function unattendedOf(app: App, projectId: string | null): Unattended {
  if (projectId === null) return { ok: false, isolated: false, allowLocal: false, reason: "프로젝트가 없는 무인 실행은 하지 않아요" };
  let p;
  try {
    p = getProject(app, projectId);
  } catch {
    return { ok: false, isolated: false, allowLocal: false, reason: "프로젝트를 찾지 못했어요" };
  }
  // 보관한 프로젝트는 무인으로 돌리지 않는다 - 보관 전에 접수된 wake·재시도가 남아 있어도.
  if (p.archived) return { ok: false, isolated: false, allowLocal: false, reason: "보관한 프로젝트라 무인 실행을 하지 않아요" };
  const isolated = isolatedLocation(app, p.execLocation);
  const allowLocal = p.allowUnattendedLocal;
  if (isolated) return { ok: true, isolated, allowLocal, reason: "격리 실행 환경에서 돌아요" };
  if (allowLocal) return { ok: true, isolated, allowLocal, reason: "이 PC 무인 실행 허용 카드가 적용됐어요(격리 아님)" };
  return { ok: false, isolated, allowLocal, reason: "무인 실행 조건이 없어요. 실행 환경을 docker 로 정하거나 이 PC 무인 실행을 허용해 주세요." }; // ORB-432 F4: 상태 → 다음 행동, 한 이름
}

// ESTOP - 자동 일, 위임(사람이 시작한 것도 - 새 시작과 진행 중 후보 검사 직전, ORB-145), 관측·오브 제안을 막는다.
// 사람이 직접 누른 검사(watch)·리뷰(review)의 기존 동작은 유지한다.
registerAdmission("estop", (app, r) => {
  if (!r.skillDraft && r.trigger !== "auto" && r.kind !== "deploy" && r.kind !== "delegate" && r.kind !== "orb-look" /* GUARD:deploy-estop */ && !r.kind.startsWith("observe")) return { ok: true };
  const s = estopState(app.home);
  if (!s.on) return { ok: true };
  if (s.broken) return { ok: false, code: "ESTOP", reason: s.problem ?? "모두 멈춤 표시를 읽지 못해 멈춘 것으로 봐요" };
  const humanDelegate = r.kind === "delegate" && r.trigger !== "auto";
  const reason = humanDelegate
    ? r.stage === "check" ? "모두 멈춤 중이에요. 하트비트에서 상태를 확인해 주세요." : "모두 멈춤 중이라 위임을 시작하지 않았어요. 하트비트에서 상태를 확인해 주세요."
    : r.trigger !== "auto" ? "모두 멈춤 중이에요 - 사람이 누른 일도 새로 시작하지 않아요(하트비트에서 풀 수 있어요)" : "모두 멈춤 중이에요 - 새 자동 실행을 시작하지 않아요"; // ORB-291 S07
  return { ok: false, code: "ESTOP", reason };
});

// 무인 실행 조건 - 자동(auto)으로 시작하는 감시(검사)·위임·루틴(custom)에 건다. 리뷰(저장소를 주지 않음)는 대상이 아니다.
// 사람 위임은 착수 카드로 시작한 위임의 후보 검사 직전(stage check)에만 건다(ORB-145) - 착수 카드는 두뇌 실행 승인이지 모델이 쓴 코드를
// 이 PC 에서 돌리라는 승인이 아니다. 두뇌는 이미 사람 승인으로 돌았으므로 두뇌 실행 장소의 격리는 요구하지 않는다(검사는 프로젝트 장소가 감싼다).
export function unattendedAdmission(app: App, r: AdmissionRequest): Admission {
  if (r.kind === "delegate" && r.trigger === "human") {
    if (r.stage !== "check" || r.startCard !== true) return { ok: true }; // 입장·직접 맡김은 결정 범위 밖(R5)
    const u = unattendedOf(app, r.projectId);
    return u.ok ? { ok: true } : { ok: false, code: NO_ISOLATED, reason: u.reason };
  }
  if ((r.trigger !== "auto" && r.kind !== "observe-diagnose") || !(r.kind === "watch" || r.kind === "delegate" || r.kind === "routine" || r.kind === "observe-diagnose")) return { ok: true };
  const u = unattendedOf(app, r.projectId);
  if (!u.ok) return { ok: false, code: NO_ISOLATED, reason: u.reason };
  if (u.allowLocal) return { ok: true };
  // 여기부터는 격리 장소 덕에 열린 경우 - 격리 장소(docker)가 감싸는 것은 검사(watch)뿐이다.
  // 위임은 두뇌가 작업 사본을 고치므로 두뇌 자신도 격리 장소에서 돌아야 하고(검사는 프로젝트 장소가 감싼다), 정책 명령 루틴은 늘 이 PC 에서 돈다.
  if ((r.kind === "delegate" || r.kind === "observe-diagnose") && !isolatedLocation(app, brainLocationOf(app, r.brain))) {
    return { ok: false, code: NO_ISOLATED, reason: "모델이 이 PC 에서 돌아요 - 무인 위임은 모델의 실행 환경도 격리 실행 환경이거나 이 PC 무인 실행 허용 카드가 있어야 해요" };
  }
  if (r.kind === "routine") return { ok: false, code: NO_ISOLATED, reason: "정책 명령 루틴은 이 PC 에서 돌아요 - 격리 실행 환경만으로는 열지 않고 이 PC 무인 실행 허용 카드가 있어야 해요" };
  return { ok: true };
}
registerAdmission("unattended", unattendedAdmission);

/**
 * 프로젝트 화면의 무인 실행 안내(ORB-300) - 위 입장 규칙(unattendedAdmission)을 그대로 불러 만든다. 화면이 따로 규칙을 말하지 않게:
 * 격리 장소가 있으면 그렇다고 말하고, 자동 검사와 무인 맡기기·진단(두뇌 실행 장소까지 격리여야 함)이 각각 열리는지 이유와 함께.
 */
export type UnattendedView = { isolated: boolean; allowLocal: boolean; checks: { ok: boolean; reason: string }; delegate: { ok: boolean; reason: string } };
export function unattendedView(app: App, projectId: string, leadBrain: string | null): UnattendedView {
  const u = unattendedOf(app, projectId);
  const say = (a: Admission, okText: string): { ok: boolean; reason: string } => (a.ok ? { ok: true, reason: okText } : { ok: false, reason: a.reason });
  const base = { trigger: "auto" as const, agentId: null, projectId };
  return {
    isolated: u.isolated,
    allowLocal: u.allowLocal,
    checks: say(unattendedAdmission(app, { ...base, kind: "watch" }), u.allowLocal ? "이 PC 무인 실행 허용 카드로 자동 검사가 열려요" : "격리 실행 환경이 검사를 감싸 자동 검사가 열려요"),
    delegate: say(unattendedAdmission(app, { ...base, kind: "delegate", brain: leadBrain }), u.allowLocal ? "이 PC 무인 실행 허용 카드로 무인 위임·진단이 열려요" : "모델도 격리 실행 환경에서 돌아 무인 위임·진단이 열려요"),
  };
}

/** 두뇌 프로필의 실행 장소(모르면 local - 격리로 보지 않는다). */
function brainLocationOf(app: App, brain: string | null | undefined): string {
  if (typeof brain !== "string" || brain === "") return "local";
  try {
    return getBrain(app, brain).location;
  } catch {
    return "local";
  }
}

// 막힘 카드 - 연속으로 끝나지 못하면 담당 에이전트를 멈춰 두고 사람에게 묻는다. "다시 시도" 만 효과가 있고, "멈춤" 은 그대로 둔다(기록만).
// 담당을 자동으로 바꾸지 않는다.
// 시각·agent.version 대신 append-only 감사 번호로 그 hold/그 run을 구분한다.
function stuckHold(app: App, agentId: string): number | null {
  const e = one<{ id: number; action: string }>(app.db, "SELECT id, action FROM audit WHERE subject = ? AND action IN ('agent.hold', 'agent.release') AND json_extract(detail, '$.reason') = ? ORDER BY id DESC LIMIT 1", agentId, STUCK_HOLD);
  return e?.action === "agent.hold" ? e.id : null;
}

function stuckIncident(app: App, agentId: string): { id: number; holdId: number | null; runId: string | null } | undefined {
  return one(app.db, "SELECT id, json_extract(detail, '$.holdId') AS holdId, json_extract(detail, '$.runId') AS runId FROM audit WHERE subject = ? AND action = 'heartbeat.stuck' ORDER BY id DESC LIMIT 1", agentId);
}

registerApprovalKind("heartbeat-stuck", {
  label: "막힌 담당 에이전트",
  // 멈춘 담당 에이전트를 다시 돌리는 설정 변경이다 - 프로젝트 owner 만 답·적용(Codex r2).
  answerBy: "manage",
  expireWhenStale: true,
  staleReason: (app, a) => {
    try {
      const agent = getAgent(app, String(a.payload.agentId));
      if (agent.status === "retired") return "에이전트가 은퇴했어요";
      if (!agent.holds.includes(STUCK_HOLD)) return "이미 멈춤이 풀렸어요";
      const holdId = stuckHold(app, agent.id);
      return holdId !== null && holdId === a.payload.holdId && stuckIncident(app, agent.id)?.id === a.payload.incidentId ? null : "다른 사건의 멈춤이에요";
    } catch {
      return "에이전트가 없어요";
    }
  },
  apply: (app, a, actor) => {
    releaseAgent(app, String(a.payload.agentId), STUCK_HOLD, actor);
    clearStrikes(app, String(a.payload.projectId));
    // 같은 일감의 막힌 집기 이력도 여기서 새로 센다 - 안 그러면 다음 막힘 한 번에 다시 멈추고, 늘어난 대기도 그대로 남는다(Codex r3).
    resetHeldPickups(app, String(a.payload.projectId));
    return "멈춤을 풀고 실패 횟수를 0 으로 돌렸어요";
  },
});

/** 그 hold/그 run의 카드를 낸다. 같은 사건의 중복 통지만 같은 카드로 묶는다. */
export function raiseStuck(app: App, projectId: string, agentId: string, strikes: number, lastReason: string, runId: string | null = null): Approval {
  return tx(app.db, () => {
    const p = getProject(app, projectId);
    const agent = getAgent(app, agentId);
    holdAgent(app, agentId, STUCK_HOLD, "heartbeat");
    const holdId = stuckHold(app, agentId);
    let incident = stuckIncident(app, agentId);
    if (incident === undefined || incident.holdId !== holdId || incident.runId !== runId) {
      audit(app, "heartbeat", "heartbeat.stuck", agentId, { projectId, holdId, runId });
      incident = stuckIncident(app, agentId)!;
    }
    return issueApproval(app, {
      kind: "heartbeat-stuck",
      subjectKey: `${projectId}:${agentId}:${incident.id}`,
      projectId,
      title: `${p.name}: ${agent.name}${josa(agent.name, "이", "가")} 계속 막혔어요 - 다시 시도할까요?`,
      body: [
        `같은 일이 연속 ${strikes}번 끝나지 못했어요. 마지막 이유: ${lastReason.slice(0, 300)}`,
        `${agent.name}${josa(agent.name, "은", "는")} 지금 멈춰 있어요(${STUCK_HOLD}). 담당을 자동으로 바꾸지 않아요.`,
        "다시 시도를 고르면 멈춤을 풀고 실패 횟수를 0 으로 돌려요. 멈춤을 고르면 그대로 멈춰 둬요.",
      ].join("\n"),
      options: [
        { answer: "approve", label: "다시 시도", effect: "멈춤을 풀고 실패 횟수를 0 으로 돌려요. 다음 정기 확인부터 다시 돌아요." }, // ORB-432: 새 카드부터(옛 카드는 화면 표)
        { answer: "reject", label: "멈춤", effect: "그대로 멈춰 둬요(기록만). 풀려면 새 카드를 받거나 에이전트 화면에서 풀어 주세요." },
      ],
      recommend: null,
      payload: { projectId, agentId, holdId, runId, incidentId: incident.id },
      createdBy: "heartbeat",
      // 막힘은 하트비트가 긴급(urgent) 알림으로 이 카드를 따로 가리킨다 - 새 카드 알림을 겹쳐 내지 않는다.
      quiet: true,
    });
  });
}
