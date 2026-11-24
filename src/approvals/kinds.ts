// 뼈대가 가진 승인 종류. 다른 모듈(예산·스킬·SLA…)은 자기 파일에서 registerApprovalKind 로 더한다.
import type { App } from "../core/app.ts";
import { getProject, setUnattendedLocal } from "../org/projects.ts";
import { type Approval, issueApproval, registerApprovalKind } from "./approvals.ts";
import "./brain-permission.ts"; // 권한 넓히기(ORB-200) — 뼈대 승인 종류와 같이 싣는다

// 무인 로컬 실행 허용 — 하트비트가 사람 없이 이 PC 에서 검사(=저장소 코드 실행)·위임을 돌려도 되는가.
// 격리 실행 장소가 없을 때 이 카드가 적용돼야만 무인 실행이 열린다(G4: 자동 검사는 사실상 원격 코드 실행).
registerApprovalKind("unattended-local", {
  label: "이 PC 무인 실행 허용",
  // 사람 없이 이 PC 에서 코드를 돌리게 하는 프로젝트 설정 — 그 프로젝트 owner 만 답한다(approver 가 카드로 켜지 못하게).
  answerBy: "manage",
  staleReason: (app, a) => {
    try {
      const p = getProject(app, String(a.payload.projectId));
      // 끄기는 언제나 안전한 쪽이라 막지 않는다(보관된 프로젝트여도).
      if (a.payload.allow === false) return null;
      if (p.archived) return "프로젝트가 보관됐어요";
      // 켜기는, 이 카드를 낸 뒤 같은 프로젝트의 다른 무인 실행 결정이 적용됐으면 옛 상태를 보고 낸 것이다 — 최신 결정을 뒤집지 않는다.
      // 시각이 아니라 적용 순번으로 본다(벽시계가 뒤로 가도 순서가 바뀌지 않게). 순번이 없는 카드는 낡은 것으로 본다.
      const rev = a.payload.unattendedRev;
      if (typeof rev !== "number" || !Number.isInteger(rev)) return "카드에 무인 실행 결정 순번이 없어요";
      return p.unattendedRev === rev ? null : "이 카드를 낸 뒤 다른 무인 실행 결정이 적용됐어요";
    } catch {
      return "프로젝트가 없어요";
    }
  },
  apply: (app, a, actor) => {
    const allow = a.payload.allow !== false;
    setUnattendedLocal(app, String(a.payload.projectId), allow, actor);
    return allow ? "이 PC 무인 실행을 허용했어요" : "이 PC 무인 실행 허용을 껐어요";
  },
  // 켜기·끄기는 주제(subjectKey)가 달라 서로를 대체하지 않는다 — 지금 프로젝트 상태가 이 결정과 같을 때만 효력이 있다.
  effectLive: (app, a) => getProject(app, String(a.payload.projectId)).allowUnattendedLocal === (a.payload.allow !== false),
});

/** 무인 실행 허용 카드는 7일 안에 답·적용하지 않으면 만료된다(오래된 화면으로 코드 실행을 켜지 않게). */
const UNATTENDED_TTL_SEC = 7 * 24 * 3600;

export function requestUnattendedLocal(app: App, projectId: string, allow: boolean, actor: string): Approval {
  const p = getProject(app, projectId);
  return issueApproval(app, {
    kind: "unattended-local",
    subjectKey: `${projectId}:${allow ? "on" : "off"}`,
    projectId,
    title: allow ? `${p.name}: 이 PC 에서 무인 검사·위임을 허용할까요?` : `${p.name}: 무인 로컬 실행을 끌까요?`,
    body: allow
      ? [
          "켜면 담당 에이전트가 사람 없이 이 PC 에서 저장소의 검사 명령을 돌리고 모델에게 일을 위임해요.",
          "자동 진단·위임은 가린 로그·코드 조각을 모델(Claude Code·Codex 등)을 거쳐 그 모델 제공자에게 보낼 수 있어요.", // GUARD:orb152-card
          "검사 명령은 저장소 코드(head)를 내 권한으로 실행해요 - worktree 는 보안 샌드박스가 아니에요.",
          // ORB-318 T086: docker 만으로는 무인 맡기기·진단이 열리지 않는다(두뇌 실행 장소까지 격리여야 함 — heartbeat/gates.ts unattendedAdmission).
          "격리 실행 환경(docker)을 붙이면 이 허용 없이도 자동 검사는 돼요. 무인 위임·진단은 모델의 실행 환경도 격리여야 열려요. ssh 는 모델만 원격이고 검사는 이 PC 라 격리가 아니에요.",
        ].join("\n")
      : "끄면 담당 에이전트는 변화 감지·알림까지만 하고, 코드 실행은 사람이 누를 때만 해요.",
    recommend: allow ? "hold" : "approve",
    payload: { projectId, allow, unattendedRev: p.unattendedRev },
    ttlSec: UNATTENDED_TTL_SEC,
    createdBy: actor,
  });
}
