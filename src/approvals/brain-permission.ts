// 권한 넓히기 승인 요청(ORB-200) — 읽기 전용 두뇌가 위임 일을 하다 파일 쓰기를 거부당했을 때만, 그 두뇌 프로필을 작업공간 쓰기로 넓히자고 제안한다.
//  · 근거는 서버가 본 사실만: 끝난 위임 run 의 refs.permissionDenials(어댑터의 구조 거부 신호, 읽기 전용 실행에서만)와 refs.brainFingerprint(그때 프로필).
//    모델의 글·최종 답·로그는 보지 않는다. 요청 본문에 두뇌가 쓴 글은 한 글자도 넣지 않는다.
//  · 발급은 위임 run 이 끝날 때 자동(DB 만, 두뇌 호출 없음). 근거 run 하나당 최대 1장, 같은 프로필·같은 목표의 열린 요청은 1장, 직전 거절 + 같은 지문이면 다시 내지 않는다.
//  · 넓히는 것은 read-only → workspace-write 하나뿐이다. allowBash·allowCommands 는 바꾸지 않고, 넓히면 그것들이 같이 열리는 프로필에는 요청을 내지 않는다.
//  · 답할 수 있는 사람은 전체 owner 만(projectId 없는 요청 + manage — 두뇌 설정 API 와 같은 권한). 효력은 적용된 답만, 적용 직전에 모든 조건을 다시 본다.
// 자리: 승인 층(뼈대). 두뇌 등록부·조직 기록은 읽기만 하고, 기능 모듈(delegate·skills·heartbeat)은 import 하지 않는다.
import { statSync } from "node:fs";
import { join } from "node:path";
import { WRITE_DENIAL_TOOLS, parseDenials } from "../brains/denials.ts";
import { brainFingerprint, getBrain, saveBrain } from "../brains/registry.ts";
import type { BrainDenial, BrainProfile } from "../brains/types.ts";
import { type App, developmentMode } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { all, jsonCol } from "../core/db.ts";
import { onRunEnded } from "../core/hooks.ts";
import { OrbitError } from "../core/errors.ts";
import { type Agent, listAgents } from "../org/agents.ts";
import { getPerson, getProject } from "../org/projects.ts";
import { type Run, getRun } from "../org/runs.ts";
import { getWork } from "../org/work.ts";
import { type Approval, approvalEffectLive, getApproval, cardIdFor, ensureApprovals, issueApproval, registerApprovalKind } from "./approvals.ts";

export const BRAIN_PERMISSION_KIND = "brain-permission";
const FROM = "read-only";
const TO = "workspace-write";
export const brainPermissionSubject = (brain: string): string => `brain:${brain}:${TO}`;

/** 승인 요청에 묶는 값 — 적용 직전에 모두 다시 본다. */
type Payload = { brain: string; brainKind: string; location: string; from: string; to: string; profileFingerprint: string; agentIds: string[]; evidenceRunId: string; projectId: string; denials: BrainDenial[] };

/** 비상 정지 — 하트비트 모듈을 import 하지 않고 파일만 본다(start-card.ts 의 estopOn 과 같은 규칙: 있거나 확인 오류면 멈춤). */
function estopOn(home: string): boolean {
  try {
    statSync(join(home, "ESTOP"));
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

const agentsUsing = (app: App, brain: string): Agent[] => listAgents(app).filter((a) => a.brain === brain);
const agentIdsOf = (app: App, brain: string): string[] => agentsUsing(app, brain).map((a) => a.id).sort();

/** 이 프로필을 이 요청으로 넓힐 수 없는 이유(없으면 null). */
function widenBlock(app: App, p: BrainProfile): string | null {
  if (p.builtin) return "기본 제공 모델은 넓히지 않아요";
  if (p.unsupported) return "지원하지 않는 모델 종류예요";
  if (p.kind === "fake" && !developmentMode(app)) return "시험용 모델은 개발 모드에서만 써요";
  if (p.permission !== FROM) return "이미 읽기 전용이 아니에요";
  // 넓히는 순간 셸·명령 실행까지 같이 열리는 프로필은 내지 않는다(사람이 본 범위보다 넓어지지 않게).
  if (p.kind === "claude-code" && p.options.allowBash === true) return "넓히면 셸(Bash)도 같이 열리는 프로필이에요";
  if (p.kind === "orbit" && Array.isArray(p.options.allowCommands) && p.options.allowCommands.length > 0) return "넓히면 run 명령도 같이 열리는 프로필이에요";
  return null;
}

/** 근거 run 에서 셀 수 있는 쓰기 거부 — 넓히면 열리는 도구의 거부만. 저장 모양이 틀리면 0. 일감 화면의 "쓰기가 거부됐어요" 표시도 이 판정을 쓴다(ORB-207). */
export const writeDenials = (r: Pick<Run, "refs">): BrainDenial[] => parseDenials(r.refs.permissionDenials).filter((d) => WRITE_DENIAL_TOOLS.has(d.tool));

const OPENS: Record<string, string> = {
  "claude-code": "작업공간 안 파일 고치기·만들기(Edit·Write·MultiEdit)",
  codex: "작업공간 안 파일 고치기(codex 샌드박스 workspace-write)",
  orbit: "작업공간 안 파일 쓰기·고치기 도구(write_file·edit_file)",
  fake: "시험용 모델의 파일 쓰기 시나리오",
};
const onOff = (b: boolean): string => (b ? "켬" : "끔");
/** 본문에 이름을 적는 에이전트 수 — 나머지는 "외 M명"과 정확한 총수로(R1: 에이전트가 많으면 본문이 상한을 넘어 요청이 사라졌다). */
export const BODY_AGENTS_MAX = 20;
/** 승인 요청 본문 상한(issueApproval 과 같은 값)과 payload JSON 상한 — payload 는 에이전트 id 를 전부 싣는다(적용 직전 집합 비교). */
const BODY_MAX = 8000;
export const PAYLOAD_MAX = 64 * 1024;
/** 한 줄 글 — 줄바꿈·제어 문자를 공백으로, 길이 상한. 사람·트래커가 쓴 일감 제목처럼 서버가 고르지 않은 글에만. */
const line = (s: string, max: number): string => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** 본문에 적는 시각 — ISO 원문 대신 이 PC 시간대의 'YYYY-MM-DD HH:mm'(ORB-254). 모르면 '모름'. */
export function whenText(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  if (d === null || Number.isNaN(d.getTime())) return "모름";
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function bodyOf(app: App, p: BrainProfile, r: Run, agents: Agent[], denials: BrainDenial[]): string {
  const projectName = (id: string | null): string => {
    if (id === null) return "없음";
    try {
      return line(getProject(app, id).name, 40);
    } catch {
      return id;
    }
  };
  let workTitle = "(이슈 기록 없음)";
  if (r.workItemId !== null) {
    try {
      workTitle = line(maskOrbitAuth(app, getWork(app, r.workItemId).title), 120) || "(제목 없음)";
    } catch {
      workTitle = r.workItemId;
    }
  }
  const runAgent = line(agents.find((a) => a.id === r.agentId)?.name ?? r.agentId ?? "없음", 60);
  const shown = agents.slice(0, BODY_AGENTS_MAX);
  const rest = agents.length - shown.length;
  return [
    `모델 프로필 ${line(p.name, 80)}(${p.kind}, 실행 환경 ${line(p.location, 80)})의 권한을 넓히는 요청이에요.`,
    "",
    "## 넓어지는 범위",
    `- 지금 권한: 읽기 전용(${FROM}) → 새 권한: 작업공간 쓰기(${TO})`,
    `- 새로 가능해지는 것: ${OPENS[p.kind] ?? "작업공간 안 파일 쓰기"}`,
    `- 이 프로필을 쓰는 에이전트 ${agents.length}명 - 모두 같이 넓어져요:`,
    ...shown.map((a) => `  - ${line(a.name, 60)} · 프로젝트 ${projectName(a.projectId)} · 자동 집기 ${onOff(a.autoPickup)} · 자동 시작 ${onOff(a.autoStart)}`),
    ...(rest > 0 ? [`  - 외 ${rest}명 - 전부 ${agents.length}명이 이 모델을 써요(목록은 조직 화면에서)`] : []),
    "- 넓히면 이 프로필의 '읽기 전용 확인' 표시가 사라져요.",
    "",
    "## 근거 실행 기록",
    `- 실행 ${r.id} · 에이전트 ${runAgent} · 이슈 ${workTitle} · 끝난 때 ${whenText(r.endedAt)}`,
    `- 거부된 도구(Orbit 이 센 구조 신호): ${denials.map((d) => `${d.tool} ${d.count}번`).join(", ")}`,
    "",
    "## 바뀌지 않는 것",
    "- 셸 명령(allowBash)·허용 명령(allowCommands)·모델·로그인 방식·실행 환경은 그대로예요.",
    "- 커밋과 검사는 Orbit 만 해요. 격리·무인 실행 조건·예산·ESTOP 은 따로 봐요.",
    "",
    "적용할 때 프로필·에이전트 목록·근거 run·답한 사람(전체 owner)이 이 요청을 낸 때와 같은지 다시 확인해요. 하나라도 다르면 적용하지 않아요.",
  ].join("\n");
}

/**
 * 끝난 위임 run 하나를 보고 권한 넓히기 요청을 낸다. 내지 않으면 그 이유(글)를 돌려준다 — 부르는 쪽(run 끝 리스너)은 버린다.
 * DB·파일 상태만 읽고 두뇌를 부르지 않는다.
 */
export function proposeBrainPermission(app: App, runId: string): Approval | string {
  if (estopOn(app.home)) return "ESTOP 중";
  let r: Run;
  try {
    r = getRun(app, runId);
  } catch {
    return "근거 run 이 없어요";
  }
  if (r.kind !== "delegate") return "위임 run 이 아니에요";
  if (r.status === "running") return "아직 끝나지 않은 run 이에요";
  if (r.projectId === null || r.brain === null) return "프로젝트·모델 기록이 없는 run 이에요";
  const denials = writeDenials(r);
  if (denials.length === 0) return "쓰기 거부 근거가 없어요";
  if (typeof r.refs.brainFingerprint !== "string") return "run 에 모델 지문이 없어요";
  let p: BrainProfile;
  try {
    p = getBrain(app, r.brain);
  } catch {
    return "모델 프로필이 없어요";
  }
  const block = widenBlock(app, p);
  if (block !== null) return block;
  const fingerprint = brainFingerprint(p);
  if (fingerprint !== r.refs.brainFingerprint) return "run 뒤 모델 프로필이 바뀌었어요";
  ensureApprovals(app);
  const subjectKey = brainPermissionSubject(p.name);
  const past = all<{ status: string; answer: string | null; payload: string }>(app.db, "SELECT status, answer, payload FROM approvals WHERE card_id = ? ORDER BY version DESC", cardIdFor(BRAIN_PERMISSION_KIND, subjectKey));
  if (past.some((x) => x.status === "open" || x.status === "answered")) return "같은 프로필·같은 목표의 열린 요청이 있어요";
  if (past.some((x) => jsonCol<Record<string, unknown>>(x.payload, {}).evidenceRunId === r.id)) return "같은 근거 run 으로 이미 냈어요";
  const last = past[0];
  if (last !== undefined && last.status === "applied" && last.answer === "reject" && jsonCol<Record<string, unknown>>(last.payload, {}).profileFingerprint === fingerprint) return "같은 프로필로 낸 직전 요청이 거절됐어요";
  const agents = agentsUsing(app, p.name);
  const payload: Payload = {
    brain: p.name, brainKind: p.kind, location: p.location, from: FROM, to: TO, profileFingerprint: fingerprint,
    agentIds: agents.map((a) => a.id).sort(), evidenceRunId: r.id, projectId: r.projectId, denials,
  };
  // 상한을 넘으면 내지 않고 던진다 — run 끝 리스너가 감사(brain.permission.proposal.failed)로 남긴다(조용히 사라지지 않게).
  if (JSON.stringify(payload).length > PAYLOAD_MAX) throw new OrbitError("BAD_INPUT", "권한 넓히기 요청의 payload 가 상한을 넘어요(에이전트가 너무 많아요)");
  const body = bodyOf(app, p, r, agents, denials);
  if (body.length > BODY_MAX) throw new OrbitError("BAD_INPUT", "권한 넓히기 요청 본문이 상한을 넘어요");
  return issueApproval(app, {
    kind: BRAIN_PERMISSION_KIND,
    subjectKey,
    projectId: null,
    title: `권한 넓히기: 모델 ${p.name} - 읽기 전용 → 작업공간 쓰기`,
    body,
    payload,
    createdBy: "system",
  });
}

/** 일감 표시용 사실만 준다. 닫힌 요청도 그 근거 실행에만 붙인다. */
export type PermissionRequestState = { id: string; status: string; answer: string | null; appliedAt: string | null; effectLive: boolean };
export function permissionRequestsByRun(app: App): Map<string, PermissionRequestState> {
  ensureApprovals(app);
  const out = new Map<string, PermissionRequestState>();
  for (const x of all<{ id: string; payload: string }>(app.db, "SELECT id, payload FROM approvals WHERE kind = ? ORDER BY created_at DESC, version DESC", BRAIN_PERMISSION_KIND)) {
    const ev = jsonCol<Record<string, unknown>>(x.payload, {}).evidenceRunId;
    if (typeof ev !== "string" || out.has(ev)) continue;
    const a = getApproval(app, x.id);
    out.set(ev, { id: a.id, status: a.status, answer: a.answer, appliedAt: a.appliedAt, effectLive: a.status === "applied" && a.answer === "approve" && a.appliedAt !== null && approvalEffectLive(app, a) });
  }
  return out;
}

const payloadOf = (a: Approval): Payload => a.payload as unknown as Payload;

// 종류 이름은 글자 그대로 둔다 — 화면 시험이 registerApprovalKind("…") 를 훑어 이름표가 있는지 본다.
registerApprovalKind("brain-permission", {
  label: "권한 넓히기",
  // 두뇌 설정을 바꾸는 요청 — projectId 가 없으니 manage = 전체 owner 만(접수·적용 둘 다, 그 사이 강등되면 낡음).
  answerBy: "manage",
  staleReason: (app, a) => {
    const p = payloadOf(a);
    let prof: BrainProfile;
    try {
      prof = getBrain(app, String(p.brain));
    } catch {
      return "모델 프로필이 없어요";
    }
    if (prof.permission !== p.from) return "모델 권한이 이미 바뀌었어요";
    if (brainFingerprint(prof) !== p.profileFingerprint) return "요청을 낸 뒤 모델 프로필이 바뀌었어요";
    const block = widenBlock(app, prof);
    if (block !== null) return block;
    let r: Run;
    try {
      r = getRun(app, String(p.evidenceRunId));
    } catch {
      return "근거 run 이 없어요";
    }
    if (r.kind !== "delegate" || r.projectId === null || r.projectId !== p.projectId) return "근거 run 의 프로젝트가 요청과 달라요";
    if (JSON.stringify(writeDenials(r)) !== JSON.stringify(p.denials)) return "근거 run 의 거부 기록이 요청과 달라요";
    if (JSON.stringify(agentIdsOf(app, prof.name)) !== JSON.stringify(p.agentIds)) return "이 모델을 쓰는 에이전트 목록이 바뀌었어요";
    return null;
  },
  // 두뇌 저장과 같은 검증 경로(saveBrain)로 permission 한 칸만 바꾼다. 키 목적지가 그대로라 금고 키 정리는 일어나지 않는다(필요하면 saveBrain 이 던져 접수 상태로 남는다).
  apply: (app, a, actor) => {
    // 적용하는 사람도 전체 owner 만(웹 적용 길은 프로젝트 없는 요청을 전체 approver 에게도 열어 둔다). 던지면 접수 상태로 남는다.
    const who = actor.startsWith("person:") ? actor.slice("person:".length) : null;
    let owner = false;
    try {
      owner = who !== null && getPerson(app, who).role === "owner";
    } catch {
      owner = false;
    }
    if (!owner) throw new OrbitError("FORBIDDEN", "권한 넓히기는 전체 owner 만 적용할 수 있어요");
    const p = payloadOf(a);
    const { builtin: _b, unsupported: _u, ...input } = getBrain(app, p.brain);
    saveBrain(app, { ...input, permission: TO }, actor);
    audit(app, actor, "brain.permission.widen", p.brain, { from: p.from, to: p.to, approvalId: a.id, evidenceRunId: p.evidenceRunId });
    return `모델 ${p.brain} 의 권한을 읽기 전용에서 작업공간 쓰기로 넓혔어요`;
  },
  // 지금 프로필 권한이 목표와 같을 때만 효력이 산다(사람이 두뇌 설정에서 되돌리면 끝).
  effectLive: (app, a) => getBrain(app, payloadOf(a).brain).permission === payloadOf(a).to,
  memoryText: (a) => `모델 ${payloadOf(a).brain} 의 권한을 읽기 전용에서 작업공간 쓰기로 넓혔어요(근거 run ${payloadOf(a).evidenceRunId})`,
});

// 끝난 위임 run 에 쓰기 거부 근거가 있으면 요청을 낸다(두뇌 호출 없음). 내지 않는 이유는 버린다.
// 발급이 예외로 실패하면 삼키지 않고 감사로 남긴다(프로필 이름·근거 run id·오류 코드만 — 오류 글·본문은 남기지 않는다).
// 예외는 리스너 밖으로 던지지 않는다 — run 마무리를 깨뜨리지 않게.
onRunEnded("brain-permission", (app, e) => {
  try {
    proposeBrainPermission(app, e.runId);
  } catch (err) {
    const raw = err instanceof OrbitError ? err.code : (err as { code?: unknown } | null)?.code;
    const code = typeof raw === "string" && /^[A-Z][A-Z0-9_]{0,39}$/.test(raw) ? raw : "UNKNOWN";
    let brain = "?";
    try {
      brain = getRun(app, e.runId).brain ?? "?";
    } catch {
      // run 을 못 읽으면 이름 없이 남긴다
    }
    try {
      audit(app, "system", "brain.permission.proposal.failed", brain, { evidenceRunId: e.runId, code });
    } catch {
      // 감사도 못 쓰면 더 할 수 있는 게 없다 — run 마무리는 계속
    }
  }
});
