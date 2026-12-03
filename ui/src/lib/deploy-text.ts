import { nextSteps, type NextStep } from "./plain.ts";
import { DEPLOY_STATE, type ToneName } from "./labels.ts";
import type { Approval, Deployment } from "./types.ts";
import type { OrderStep, OrderView } from "../../../src/deploy/types.ts";

/** 카드를 받는 사이 배포 branch 의 커밋이 바뀌어 멈춘 것(ORB-434, 서버 409 COMMIT_CHANGED) - 상태 · 이유 · 다음 행동. */
export const COMMIT_CHANGED_TEXT = "그 사이 배포 branch 의 커밋이 바뀌어서 멈췄어요. 커밋을 다시 확인하고 카드를 받아 주세요.";
/** 「이어서 배포」의 409 - 합친 커밋에 묶인 자리라 다시 읽어도 같은 요청뿐이다. 지금 커밋은 배포 칸에서 받는다. */
export const FOLLOW_COMMIT_MOVED_TEXT = "합친 뒤 branch 가 더 움직였어요. 배포 칸에서 지금 커밋으로 카드를 받아 주세요.";
/** 토큰을 확인하지 못해 서버가 규칙 값을 가린 대상(레인 A parametersHidden) - 대상 줄과 카드 받기 양식의 까닭. */
export const PARAMS_HIDDEN_TEXT = "토큰을 확인하지 못해 값을 가렸어요. 잠시 뒤 다시 열어 주세요.";
export type DeployStep = { label: string; state: "done" | "current" | "failed" | "skipped" | "pending" };
/** 서버가 확인한 단계만 표시한다. 현재 단계를 모르면 앞 단계도 통과로 추정하지 않는다. */
export function deploymentView(d: Pick<Deployment, "status" | "reason" | "appVerification">): {
  label: string; symbol: string; tone: ToneName; text: string | null; current: number | null; moving: boolean; steps: DeployStep[];
  /** 문의할 원인이 없는 상태(요청 준비·도는 중 · 빌드 성공에 앱 확인이 됐거나 설정이 없거나 기다리는 중) - 화면은 원인 코드를 붙이지 않는다. */
  calm: boolean;
} {
  const app = appVerificationText(d.appVerification, d.status);
  const skipped = app === "앱 검증 미설정" || app === "not_configured";
  const verified = app === "앱 자료의 커밋 일치";
  const appPending = app === "앱 검증 대기";
  const terminal = d.status === "failed" || d.status === "aborted" || d.status === "held";
  const failure = terminal ? d.reason === "JENKINS_FAILURE" || d.reason === "JENKINS_ABORTED" ? 3
    : d.reason === "QUEUE_CANCELLED" ? 2
    : /^(TUNNEL_|SSH_SOURCE_|JENKINS_UNREACHABLE|TRANSPORT_REJECTED)/.test(d.reason) ? 1 : null : null;
  const current = d.status === "queued" ? 2 : d.status === "running" ? 3
    : d.status === "succeeded" ? verified || skipped ? 5 : 4 : failure;
  const steps: DeployStep[] = ["카드 적용", "연결", "Jenkins 대기열", "빌드", "앱 확인", "끝"].map((label, i) => ({
    label: d.status === "succeeded" && skipped && i === 4 ? "앱 확인: 건너뜀(설정 없음)"
      : d.status === "succeeded" && skipped && i === 5 ? "끝 · 앱 확인 안 함" : label,
    state: current === null || i > current ? "pending" : d.status === "succeeded" && skipped && i === 4 ? "skipped"
      : i < current ? "done" : failure !== null ? "failed" : d.status === "succeeded" && (verified || skipped) ? "done" : "current",
  }));
  const meta = DEPLOY_STATE[d.status];
  return {
    symbol: d.status === "succeeded" ? verified ? "✓" : appPending ? "◷" : "◇" : meta?.sym ?? "?",
    label: d.status === "succeeded" ? verified ? "빌드 성공 · 앱 자료 확인" : skipped ? "빌드 성공 · 앱은 확인 안 함" : appPending ? "빌드 성공 · 앱 확인 대기" : "빌드 성공 · 앱 확인 못 함" : meta?.text ?? "확인 못 함",
    tone: d.status === "succeeded" ? verified ? "ok" : appPending ? "info" : "warn" : meta?.tone ?? "warn",
    text: d.status === "succeeded" ? verified ? "빌드와 앱 자료의 커밋이 같은지 확인했어요."
      : skipped ? "빌드는 성공했어요. 이 대상은 앱 확인을 설정하지 않아 앱 상태를 확인하지 않았어요. 더 기다릴 것은 없어요."
      : appPending ? "빌드는 성공했어요. 앱 확인 자료를 기다리고 있어요."
      : "빌드는 성공했어요. 앱 자료를 확인하지 못했어요 - Jenkins 빌드 기록의 앱 확인 파일을 확인해 주세요." : null,
    current, moving: d.status === "queued" || d.status === "running" || (d.status === "succeeded" && appPending), steps,
    calm: d.status === "reserved" || d.status === "queued" || d.status === "running" || (d.status === "succeeded" && (verified || skipped || appPending)),
  };
}
// 배포 오류 코드 → 화면 문장. 서버는 코드 문자열을 그대로 두고(기록·판정에 쓴다), 화면이 여기서 번역한다.
// 표에 없는 글자는 원문 그대로 보인다. 권한을 말하는 문장은 PERMISSION_DENIED_OR_TOKEN_REVOKED 하나뿐이다.
// 예산 입장 코드 → 문장. 이 문장이 보이면 화면이 예산 화면 링크를 같이 그린다(budgetHoldText).
const BUDGET_TEXT: Record<string, string> = {
  BUDGET_UNSET: "예산이 정해지지 않아 배포하지 않았어요. 예산 화면에서 한도를 정하거나 '무제한'을 골라 주세요.",
  BUDGET_HARD: "예산 한도에 닿아 배포하지 않았어요. 예산 화면에서 사용량을 보고, 한도를 올리는 카드로 다시 열어 주세요.",
  BUDGET_UNPRICED: "가격을 모르는 사용량이 이번 예산 집계 기간(하루·한 달, UTC 기준)에 있어 배포하지 않았어요 - 모르는 금액을 0원으로 치지 않아요. 예산 화면에서 어떤 실행인지 확인해 주세요.",
  BUDGET_UNSETTLED: "사용량을 아직 못 센 실행이 있어 배포하지 않았어요. 예산 화면에서 확인한 뒤 다시 해 주세요.",
  BUDGET_RESERVED: "지금 도는 실행까지 세면 실행 횟수 한도가 차서 배포하지 않았어요. 예산 화면에서 한도를 확인해 주세요.",
  BUDGET_UNKNOWN_USAGE: "사용량을 모르는 실행이 이번 예산 집계 기간에 있어 배포하지 않았어요. 예산 화면에서 확인해 주세요.",
};

// 모든 배포 거절·결과 코드(ORB-235·#232) - 무엇이 일어났는지 + 다음에 무엇을 하면 되는지. 서버 코드가 늘면 시험이 빠진 코드를 잡는다.
const DEPLOY_ERROR_TEXT: Record<string, string> = {
  // 연결·인증
  JENKINS_UNREACHABLE: "Jenkins 에 연결하지 못했어요. 주소와 네트워크(또는 SSH 터널)를 확인한 뒤 대상 확인을 다시 해 주세요.",
  TUNNEL_UNAVAILABLE: "SSH 터널을 열지 못해 Jenkins 에 연결하지 못했어요. 터널 소스의 연결 상태를 확인한 뒤 대상 확인을 다시 해 주세요.",
  TUNNEL_CONNECT_TIMEOUT: "SSH 터널이 제때 열리지 않았어요. 터널 소스 서버가 켜져 있는지 확인한 뒤 다시 해 주세요.",
  TUNNEL_FORWARDING_DENIED: "SSH 서버가 포트 전달(터널)을 허용하지 않았어요. 서버의 sshd 설정(AllowTcpForwarding)을 확인해 주세요.",
  TUNNEL_PROVIDER_MISSING: "SSH 터널 기능이 켜져 있지 않아요. Orbit 을 다시 시작한 뒤 다시 해 주세요.",
  SSH_SOURCE_CHANGED: "터널에 쓰는 SSH 소스 설정이 바뀌었어요. 대상 확인을 다시 해 주세요.",
  SSH_SOURCE_UNVERIFIED: "터널에 쓸 SSH 소스를 확인하지 못했어요. 모니터링 화면에서 소스의 서버 지문을 확인한 뒤 대상 확인을 다시 해 주세요.",
  HTTP_TIMEOUT: "Jenkins 가 제때 답하지 않았어요. 주소와 네트워크(또는 SSH 터널)를 확인해 주세요.",
  TRANSPORT_REJECTED: "이 주소로는 보낼 수 없어요(HTTPS 또는 등록한 SSH 터널만 돼요). 연결 설정의 주소를 확인해 주세요.",
  TRANSPORT_CLOSED: "Jenkins 연결이 중간에 끊겼어요. 보냈는지 모르면 '상태 다시 확인'으로 알아봐 주세요.",
  TRANSPORT_IDENTITY_CHANGED: "연결 방식 정체(HTTPS 주소 또는 SSH 터널)가 확인 때와 달라졌어요. 연결 설정을 저장한 뒤 대상 확인을 다시 해 주세요.",
  URL_CREDENTIALS_REJECTED: "Jenkins 주소에 사용자 이름·비밀번호를 넣을 수 없어요. 주소에서 빼고 시크릿 저장소에 넣어 주세요.",
  REQUEST_PATH_REJECTED: "Jenkins 요청 경로가 안전하지 않아 보내지 않았어요. job 이름을 확인해 주세요.",
  REDIRECT_REJECTED: "Jenkins 가 다른 주소로 넘기라고 답해 따라가지 않았어요. 연결 설정의 주소가 Jenkins 의 실제 주소인지 확인해 주세요.",
  RESPONSE_LIMIT: "Jenkins 의 답이 너무 커서 읽지 않았어요. 주소·job 이 맞는지 확인해 주세요.",
  RESPONSE_ENCODING_INVALID: "Jenkins 의 답을 읽을 수 없었어요. 주소가 Jenkins 인지 확인해 주세요.",
  JENKINS_RESPONSE_INVALID: "Jenkins 의 답 모양이 예상과 달라요. 주소·job 이 맞는지 확인해 주세요.",
  AUTH_REJECTED: "Jenkins 가 사용자 이름이나 토큰을 받아들이지 않았어요. 시크릿 저장소에 넣은 값을 확인해 주세요.",
  PERMISSION_DENIED_OR_TOKEN_REVOKED: "Jenkins 가 이 계정의 권한이 부족하거나 토큰이 취소됐다고 답했어요. 계정에 job 읽기·빌드 권한이 있는지와 토큰을 확인해 주세요.",
  CREDENTIALS_MISSING: "시크릿 저장소에 Jenkins 사용자 이름이나 토큰이 비어 있어요. 연결 설정에서 넣어 주세요.",
  CREDENTIALS_UNAVAILABLE: "시크릿 저장소에서 Jenkins 사용자 이름·토큰을 읽지 못했어요. 이 PC 시크릿 저장소 상태를 확인해 주세요.",
  VAULT_UNAVAILABLE: "시크릿 저장소를 쓸 수 없어요. 이 PC 시크릿 저장소 상태를 확인해 주세요.",
  // 대상·job 설정
  JOB_CONFIG_UNVERIFIED: "대상 설정을 확인하지 못했어요. 대상 확인을 먼저 해 주세요.",
  JOB_NOT_FOUND: "Jenkins 에서 job 을 찾지 못했어요. job 이름·폴더 경로와 읽기 권한을 확인한 뒤 대상 확인을 다시 해 주세요.",
  STALE_JOB_CONFIG: "대상 확인 뒤 Jenkins job 설정이 바뀌었어요. 맞게 바꾼 거라면 '이대로 다시 확인'을 눌러 주세요(전체 owner).",
  RESERVED_PARAMETER_UNDECLARED: "Jenkins job에 필수 문자열 매개변수가 빠져 있어요. ORBIT_DEPLOYMENT_ID와 ORBIT_COMMIT을 하나씩 추가해 주세요. 그런 다음 대상을 다시 확인해 주세요.",
  TARGET_UNAVAILABLE: "배포 대상이 꺼져 있거나 아직 확인되지 않았어요. 설정에서 대상 확인·사용을 눌러 주세요.",
  TARGET_UNRESOLVED: "이 대상에 아직 끝나지 않았거나 결과를 모르는 배포가 있어요. 그 배포를 '상태 다시 확인'하거나, 결과 모름으로 잠금을 푼 뒤 다시 해 주세요.",
  TARGET_SETTINGS_LOCKED: "진행 중이거나 결과를 모르는 배포가 있어 연결 설정을 바꿀 수 없어요. 그 배포가 끝난 뒤 바꿔 주세요.",
  SETTINGS_CHANGED: "카드를 받은 뒤 배포 대상 설정이 바뀌었어요. 배포 카드를 새로 받아 주세요.",
  JOB_IDENTITY_CHANGED: "배포를 보낸 뒤 대상의 Jenkins 주소나 job 이 바뀌어 결과를 맞출 수 없어요. 전체 owner 가 결과 모름으로 잠금을 풀어 주세요.",
  FIXED_PARAMETER_CHANGED: "고정한 매개변수 값은 바꿀 수 없어요. 배포 대상의 매개변수 규칙을 확인해 주세요.",
  SECRET_IN_CARD: "비밀 값이 들어 있어 카드를 만들지 않았어요. 이유, 참고 자료, 매개변수에서 비밀 값을 빼 주세요.",
  // 커밋·카드
  COMMIT_NOT_ON_REMOTE: "원격에 올라가지 않은 커밋일 수 있어요. 원격에 올린 뒤 카드를 새로 받아 주세요. 이미 올렸다면 터미널에서 원격 정보를 갱신해 주세요.",
  COMMIT_UNVERIFIED: "배포 branch 의 커밋을 읽지 못했어요. branch 이름과 저장소를 확인해 주세요.",
  STALE_COMMIT: "카드를 받은 뒤 배포 branch 의 커밋이 바뀌었어요. 배포 카드를 새로 받아 주세요.",
  // ORB-434: 카드를 받을 때 보낸 커밋(사람이 보던 것)과 그 순간의 branch 커밋이 다르면 서버가 카드를 만들지 않고 멈춘다(409)
  COMMIT_CHANGED: COMMIT_CHANGED_TEXT,
  REPO_NOT_IN_PROJECT: "고른 저장소가 이 프로젝트에 없어요. 저장소를 다시 골라 주세요.",
  // 배포 순서(ORB-475) - 낡음 확인은 코드만 오니 문장이 푸는 길을 다 말한다. 발급 때는 서버 문장(대상 · 이슈 이름이 든)이 대신 보인다.
  TARGET_REPO_MISMATCH: "이 배포 대상은 정해 둔 저장소의 커밋만 받아요. 저장소를 대상에 정한 것으로 골라 주세요.",
  AFTER_NOT_DEPLOYED: "먼저 배포할 대상에 아직 배포되지 않았어요. 그 대상에 먼저 배포해 주세요. 앞 이슈에 위임 커밋 기록이 없어서라면 대상 설정에서 먼저 배포할 대상을 잠깐 비워 주세요.",
  AFTER_TARGET_UNAVAILABLE: "먼저 배포할 대상을 쓸 수 없어요. 대상 설정에서 연결을 확인하거나 먼저 배포할 대상을 다시 골라 주세요.",
  ORDER_WAITING: "이 커밋에 실린 이슈가 먼저 끝나야 할 이슈를 기다리고 있어요. 앞 이슈를 끝내거나 그 이슈의 「먼저」에서 빼 주세요.",
  ORDER_UNKNOWN: "먼저 끝나야 할 이슈나 먼저 배포할 대상을 확인하지 못했어요. 잠시 뒤 다시 해 주세요.",
  PROJECT_ARCHIVED: "보관된 프로젝트라 배포하지 않아요. 프로젝트를 다시 열어 주세요.",
  PROJECT_REQUIRED: "프로젝트가 정해지지 않은 카드예요. 프로젝트 화면에서 배포 카드를 새로 받아 주세요.",
  CARD_EXPIRED: "배포 카드의 기한(20분)이 지났거나 더 새 판이 있어요. 배포 카드를 새로 받아 주세요.",
  VIEW_CHANGED: "카드를 본 뒤 내용이 바뀌었어요. 카드를 다시 읽고 승인해 주세요.",
  INTENT_CHANGED: "카드에 묶인 배포 내용이 달라졌어요. 배포 카드를 새로 받아 주세요.",
  APPLIED_WEB_CARD_REQUIRED: "웹에서 사람이 승인해 적용한 배포 카드만 보낼 수 있어요. 카드를 승인·적용한 뒤 다시 눌러 주세요.",
  WEB_IDENTITY_REQUIRED: "배포 카드는 웹 화면에서 로그인한 사람이 승인해야 해요. 웹에서 승인해 주세요.",
  DEPLOYMENT_UNVERIFIED: "카드의 배포 내용을 다시 확인하지 못했어요. 배포 카드를 새로 받아 주세요.",
  DURABLE_TRANSACTION_REQUIRED: "기록을 안전하게 남길 수 없어 보내지 않았어요. Orbit 을 다시 시작한 뒤 다시 해 주세요.",
  UNKNOWN_RESULT_REQUIRED: "결과를 모르는 배포만 확인하고 잠금을 풀 수 있어요.",
  DEPLOYMENT_CHANGED: "배포 상태가 바뀌었어요. 화면을 다시 읽어 주세요.",
  // 보낸 뒤 결과
  ATTEMPT_RESERVED: "보낼 준비를 했어요.",
  QUEUED: "Jenkins 대기열에 들어갔어요.",
  QUEUE_WAITING: "Jenkins 대기열에서 빌드 시작을 기다려요.",
  BUILD_RUNNING: "Jenkins 가 빌드를 돌리고 있어요.",
  JENKINS_SUCCESS_APP_PENDING: "Jenkins 빌드가 성공했어요. 앱이 잘 떴는지는 따로 확인해 주세요.",
  JENKINS_FAILURE: "Jenkins 빌드가 실패했어요. Jenkins 의 빌드 기록을 확인해 주세요.",
  JENKINS_ABORTED: "Jenkins 빌드가 중단됐어요. Jenkins 의 빌드 기록을 확인해 주세요.",
  QUEUE_CANCELLED: "Jenkins 대기열에서 취소됐어요. 필요하면 배포 카드를 새로 받아 주세요.",
  POST_OUTCOME_UNKNOWN: "요청이 Jenkins 에 들어갔는지 알 수 없어요. 다시 보내지 않았으니 '상태 다시 확인'으로 알아봐 주세요.",
  TARGET_USED: "배포 카드나 배포 기록이 있는 대상은 지울 수 없어요. 이력을 남기려고 끄기만 할 수 있어요.",
  TARGET_NOT_READY: "켜져 있고 대상 확인을 마친 배포 대상만 기본으로 정할 수 있어요.",
  TARGET_DELETING: "지우는 중인 배포 대상이에요(시크릿 저장소 정리가 끝나지 않음). '완전히 지우기'를 다시 눌러 마무리해 주세요.",
  TARGET_ARCHIVED: "꺼진 배포 대상이에요. '꺼진 대상'에서 다시 켠 뒤 대상 확인을 해 주세요.",
  TRANSPORT_OUTCOME_UNKNOWN: "요청이 Jenkins 에 닿았는지 알 수 없어요. 다시 보내지 않았으니 '상태 다시 확인'으로 알아봐 주세요.",
  DEPLOYMENT_UNKNOWN: "배포 결과를 알 수 없어요. '상태 다시 확인'으로 알아봐 주세요.",
  DAEMON_RESTARTED_NO_REPOST: "Orbit 이 다시 시작돼 결과를 놓쳤어요. 다시 보내지 않았으니 '상태 다시 확인'으로 알아봐 주세요.",
  CLEANUP_UNCONFIRMED: "연결을 닫는 것을 확인하지 못했어요. '상태 다시 확인'으로 결과를 알아봐 주세요.",
  OWNER_ACKNOWLEDGED_UNKNOWN: "결과를 모른 채 사람이 확인하고 잠금을 풀었어요.",
  POLL_LIMIT: "Jenkins 결과를 너무 오래 기다려 그만 물었어요. '상태 다시 확인'으로 이어서 알아봐 주세요.",
  POLL_ABORTED: "Orbit 이 멈추는 중이라 결과를 그만 물었어요. 다시 켠 뒤 '상태 다시 확인'을 눌러 주세요.",
  QUEUE_UNKNOWN: "Jenkins 대기열에서 이 요청을 찾지 못했어요. '상태 다시 확인'으로 빌드 기록에서 찾아봐 주세요.",
  QUEUE_MISMATCH: "Jenkins 대기열 번호가 보낸 요청과 맞지 않아요. '상태 다시 확인'으로 알아봐 주세요.",
  QUEUE_DISCOVERY_AMBIGUOUS: "Jenkins 대기열에 이 배포로 보이는 요청이 여럿이라 하나로 정하지 못했어요. Jenkins 에서 확인한 뒤 결과 모름으로 잠금을 풀어 주세요.",
  QUEUE_DISCOVERY_UNVERIFIED: "Jenkins 대기열을 읽지 못했어요. '상태 다시 확인'을 다시 눌러 주세요.",
  BUILD_DISCOVERY_AMBIGUOUS: "이 배포의 빌드를 하나로 찾지 못했어요. Jenkins 에서 확인한 뒤 결과 모름으로 잠금을 풀어 주세요.",
  BUILD_DISCOVERY_UNVERIFIED: "Jenkins 빌드 목록을 읽지 못했어요. '상태 다시 확인'을 다시 눌러 주세요.",
  BUILD_CHAIN_INVALID: "대기열과 빌드가 같은 요청인지 확인하지 못했어요. '상태 다시 확인'으로 알아봐 주세요.",
  BUILD_UNKNOWN: "Jenkins 빌드 정보를 읽지 못했어요. '상태 다시 확인'을 다시 눌러 주세요.",
  BUILD_RESULT_UNKNOWN: "Jenkins 빌드 결과가 성공·실패·중단 중 무엇인지 알 수 없어요. Jenkins 에서 확인해 주세요.",
  BUILD_PARAMETERS_MISMATCH: "Jenkins 빌드의 매개변수가 보낸 값과 달라요. Jenkins에서 확인해 주세요.",
  BUILD_COMMIT_UNVERIFIED: "빌드가 어느 커밋을 썼는지 확인하지 못했어요. Jenkins 빌드 기록에서 확인해 주세요.",
  BUILT_OTHER_COMMIT: "Jenkins 가 카드와 다른 커밋을 빌드했어요. job 의 소스 설정을 확인해 주세요.",
  LOCATION_INVALID: "Jenkins 가 알려 준 대기열·빌드 주소가 이 job 의 것이 아니에요. '상태 다시 확인'으로 알아봐 주세요.",
  LOCATION_ORIGIN_REJECTED: "Jenkins 가 다른 서버 주소를 알려 줘 따라가지 않았어요. Jenkins 의 '주소 설정(Jenkins URL)'을 확인해 주세요.",
  // 배포 입장 검사(ESTOP). 배포는 예산 입장을 받지 않는다(ORB-235) - 예산 문장은 옛 기록을 읽기 위해 남긴다.
  ESTOP: "모두 멈춤 중이라 배포하지 않았어요. 하트비트 화면에서 모두 멈춤을 푼 뒤 다시 해 주세요.",
  ...BUDGET_TEXT,
};

/** `CODE` → 표 문장, `CODE: 설명` → 설명만(표에 있는 코드일 때), 그 밖에는 원문 그대로. */
/**
 * 배포 기록의 앱 확인 글 - 옛 빌드가 남긴 개발 문구(' · 실측 대기')는 떼고 상태 글만(ORB-317 C-15). 새 기록은 서버가 이 꼴로 쓰지 않는다.
 */
export const appVerificationText = (text: string, status?: string): string =>
  // 빌드가 실패·중단됐으면 앱을 확인할 일이 없다 - '앱 검증 대기'라 말하지 않는다(ORB-315 재확인 S034)
  status === "failed" || status === "aborted" ? "" : text.replace(/\s*·\s*실측 대기$/, ""); // GUARD:orb317-app-verify

export const SSH_TUNNEL_LABEL = "붙인 서버를 거쳐서 (SSH 터널)";
const TRANSPORT_TEXT: Readonly<Record<string, string>> = { https: "HTTPS", "ssh-tunnel": SSH_TUNNEL_LABEL };
/** 배포 대상의 연결 방식과 확인할 수 있는 서버 이름을 보여 준다. */
export function transportText(t: { kind: string; sourceId?: string }, names: ReadonlyMap<string, string>): string {
  if (t.kind === "ssh-tunnel" && t.sourceId !== undefined && names.has(t.sourceId)) return `SSH 터널 · 소스 ${names.get(t.sourceId)}`; // GUARD:orb317-ssh-name
  return TRANSPORT_TEXT[t.kind] ?? t.kind;
}

const DEPLOY_DETAIL_TEXT: Record<string, string> = {
  // ORB-434 서버 글(API-NOTES) - 화면 낱말(커밋)로
  "그 사이 배포 branch 의 commit 이 바뀌어서 멈췄어요. 지금 commit 을 다시 확인하고 카드를 받아 주세요": COMMIT_CHANGED_TEXT,
  "배포 파라미터 객체 필요": "보낼 매개변수는 이름과 값이 있는 JSON 객체로 적어 주세요.",
  "배포 파라미터 값 오류": "보낼 매개변수 값이 규칙에 맞지 않아요. 값을 확인해 주세요.",
  "허용 파라미터 규칙에 토큰이 들어 있어요 - 규칙에서 빼 주세요": "매개변수 규칙에 토큰이 들어 있어요. 규칙에서 빼 주세요.",
  "파라미터에 지금 토큰이 들어 있어요 - 먼저 빼 주세요": "매개변수에 지금 토큰이 들어 있어요. 규칙에서 먼저 빼 주세요.",
  "고정값·선택값에는 Jenkins 토큰을 넣을 수 없어요 - 토큰은 시크릿 저장소에 넣고 파라미터에는 일반 값만 적어 주세요":
    "고정값이나 선택값에는 Jenkins 토큰을 넣을 수 없어요. 토큰은 시크릿 저장소에 넣어 주세요.",
  "파라미터 규칙 오류": "매개변수 규칙이 올바르지 않아요. JSON의 이름과 규칙을 확인해 주세요.",
  "예약/파라미터 이름 오류": "쓸 수 없는 매개변수 이름이에요. 예약된 이름이나 오타가 있는지 확인해 주세요.",
  "아직 끝나지 않았거나 정산되지 않은 실행이 있어 배포하지 않았어요. 그 실행이 끝난 뒤 다시 해 주세요(예산 화면에서 볼 수 있어요).": BUDGET_TEXT.BUDGET_UNSETTLED!,
};

export function deployErrorText(message: string): string {
  const shown = (text: string) => Object.hasOwn(DEPLOY_DETAIL_TEXT, text) ? DEPLOY_DETAIL_TEXT[text]! : text;
  const m = /^([A-Z][A-Z_]{2,59})(?::\s*([\s\S]*))?$/.exec(message);
  if (!m) return shown(message);
  const sentence = DEPLOY_ERROR_TEXT[m[1]!];
  if (sentence === undefined) return message;
  if (m[1] === "COMMIT_NOT_ON_REMOTE") return sentence;
  const detail = m[2]?.trim();
  return detail ? shown(detail) : sentence;
}

const BUDGET_SENTENCES = new Set(Object.values(BUDGET_TEXT));
/** 번역된 문장이 예산 입장 막힘이면 true - 그 자리에 예산 화면(#/budget) 링크를 그린다. */
export const budgetHoldText = (text: string): boolean => BUDGET_SENTENCES.has(text);

/** 기존 서버 안내의 명령만 가져와 작은 코드 표지에 보여요. */
export function deployFetchCommand(raw?: string): string | undefined {
  return /^COMMIT_NOT_ON_REMOTE: [^`\r\n]*`(git fetch [A-Za-z0-9][A-Za-z0-9._/-]{0,99})`/.exec(raw ?? "")?.[1];
}

const OID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
/** job은 카드가 발급될 때 고정한 본문의 대상 줄에 있어요. */
export function deployRequestBody(card: Pick<Approval, "body" | "payload">): string {
  const commit = card.payload?.commit;
  const pinned = typeof commit === "string" && OID.test(commit) ? `카드에 고정된 커밋 ${commit.slice(0, 7)}을 ` : "";
  const targetLine = card.body?.split("\n", 2)[1] ?? "";
  const job = /^대상: .* · job ([^\r\n]+)$/.exec(targetLine.trimEnd())?.[1];
  const destination = job ? `job ${job}에` : "Jenkins에";
  return `${pinned}${destination} 한 번 요청해요. 응답이 사라지면 다시 보내지 않고 조회로 확인해요.`;
}

/** 거절 detail 의 병합 범위(서버 mergedRangeOf) - 커밋 id 둘이 다 맞을 때만. */
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,99}$/;
/** 화면 주소로 넘길 수 있는 가지 이름인가(서버 refPart 와 같은 꼴) - 아니면 넘기지 않는다. */
export const branchOk = (v: unknown): v is string => typeof v === "string" && BRANCH.test(v) && !v.includes("..") && !v.includes("//") && !v.endsWith("/") && !v.endsWith(".lock");
export function mergedRangeOf(detail: unknown): { head: string; base: string; target: string | null } | null {
  const d = detail as { mergedHead?: unknown; mergedBase?: unknown; mergedTarget?: unknown } | null | undefined;
  return typeof d?.mergedHead === "string" && typeof d.mergedBase === "string" && OID.test(d.mergedHead) && OID.test(d.mergedBase) ? { head: d.mergedHead, base: d.mergedBase, target: branchOk(d.mergedTarget) ? d.mergedTarget : null } : null;
}
/**
 * 배포가 막힌 이유(코드)마다 풀러 갈 길(ORB-300 Z-09·Z-38) - 카드 받기 칸과 배포 카드 적용 실패 줄이 함께 쓴다.
 * push 안 한 커밋 → 그 저장소의 병합 화면(「원격으로 push」가 거기 있다). 나머지(모두 멈춤·예산 등)는 화면 공통 표 nextSteps 그대로.
 */
export function deployNextSteps(code: string | null | undefined, o: { projectId?: string | null; repoRoot?: string | null; merged?: unknown } = {}): NextStep[] {
  if (code === "COMMIT_NOT_ON_REMOTE") {
    // 「원격으로 push」는 병합한 범위(head·base) 화면에만 있다 - 서버가 준 병합 범위로 잇고, 모르면 길을 그리지 않는다(기본 범위엔 버튼이 없다, ORB-318 Z-09).
    const m = mergedRangeOf(o.merged);
    return o.projectId && o.repoRoot && m !== null ? [{ text: "merge 화면에서 원격으로 push", href: `#/projects/${encodeURIComponent(o.projectId)}/repos/${encodeURIComponent(o.repoRoot)}?head=${m.head}&base=${m.base}${m.target ? `&target=${encodeURIComponent(m.target)}` : ""}` }] : [];
  }
  return nextSteps(code, o.projectId);
}

/** 배포 기록 줄 - 처음 10줄, 누를 때마다 10줄 더(ORB-329 18·19). 서버는 최근 200건까지 준다(src/deploy/store.ts deployments). */
export const DEPLOY_PAGE = 10;
/** 더 볼 기록이 있으면 버튼 글('13건 중 10건 보여요 - 3건 더 보기'), 없으면 null. */
export function deployMoreText(total: number, shown: number): string | null {
  if (shown >= total) return null;
  const more = Math.min(DEPLOY_PAGE, total - shown);
  return `${total}건 중 ${shown}건 보여요 - ${more}건 더 보기`; // GUARD:orb329-deploy-more
}

/** Only observed, recognized failures get a specific cause. Unknown keeps the existing Jenkins guidance. */
export function failureHelp(reason: string, kind?: string): { cause: string; next: string } | null {
  if (reason === "AUTH_REJECTED" || reason === "PERMISSION_DENIED_OR_TOKEN_REVOKED") return { cause: "Jenkins 인증·권한을 확인해야 해요", next: "Jenkins 사용자 이름·API 토큰과 job 읽기·빌드 권한을 확인한 뒤 대상 확인을 다시 해 주세요." };
  if (reason === "JOB_NOT_FOUND") return { cause: "Jenkins 에서 job 을 찾지 못했어요", next: "job 이름·폴더 경로와 읽기 권한을 확인한 뒤 대상 확인을 다시 해 주세요." };
  if (reason !== "JENKINS_FAILURE") return null;
  if (kind === "repository-access") return { cause: "Jenkins 가 저장소를 못 읽어요", next: "Jenkins 의 SSH 공개 키를 GitHub/GitLab 저장소의 배포 키로 등록하거나 job 의 자격을 확인해 주세요. 고친 뒤 새 배포 카드를 받아 주세요." };
  if (kind === "build-script") return { cause: "Jenkins 빌드 스크립트가 실패했어요", next: "Jenkins 빌드 기록에서 실패한 단계를 확인하고 스크립트를 고친 뒤 새 배포 카드를 받아 주세요." };
  return null;
}

// ── 배포 순서(ORB-475) ── 대상 목록의 단계 줄, 고르는 칸(저장소 · 먼저 배포할 대상), 카드 받기의 단계 표지와 막혔을 때 다음 길.
// 판정은 서버(src/deploy/card.ts orderSteps) 하나가 한다. 여기서는 받은 결과(OrderView)를 글과 길로 바꾼다.
// 이 파일에 두는 까닭: 배포 화면을 그리는 기존 시험 하네스들이 이 모듈을 진짜로 넣어 준다(새 모듈은 이름 대역이 되어 깨진다).

type OrderTarget = { id: string; name: string; after?: string; repoRoot?: string; archived?: true; deleting?: true };
type Repo = { rootCommit: string; name: string };

/** 줄 길이 상한(서버 ORDER_CHAIN_MAX 와 같은 값) - 고리나 너무 긴 줄에서 멈춘다. */
const CHAIN_MAX = 20;
/** 지운 대상 · 다른 곳 대상처럼 이름을 모르는 칸. */
export const GONE_TARGET = "지운 대상";

/** 맨 앞 대상부터 이 대상까지의 이름(먼저 칸이 없으면 null). 목록에서 못 찾은 대상은 「지운 대상」, 고리면 거기서 멈춘다. */
export function orderChainNames(targets: readonly OrderTarget[], t: OrderTarget): string[] | null {
  if (t.after === undefined) return null;
  const names = [t.name];
  const seen = new Set([t.id]);
  for (let id: string | undefined = t.after; id !== undefined && names.length <= CHAIN_MAX;) {
    const a = targets.find((x) => x.id === id);
    if (a === undefined || seen.has(id)) { names.unshift(a?.name ?? GONE_TARGET); break; }
    names.unshift(a.name);
    seen.add(id);
    id = a.after;
  }
  return names;
}
/** 대상 목록 한 줄 - "dev → qa → 운영". */
export const orderChainText = (names: readonly string[]): string => names.join(" → ");

/** 이 대상의 먼저 배포할 대상으로 고를 수 있는 것 - 같은 목록의 켜진 다른 대상 가운데, 줄을 따라가면 이 대상으로 돌아오지 않는 것(고리 방지). */
export function afterChoices<T extends OrderTarget>(targets: readonly T[], self: OrderTarget | null): T[] {
  return targets.filter((x) => {
    if (x.archived || x.deleting || x.id === self?.id) return false;
    if (self === null) return true;
    let id: string | undefined = x.after;
    for (let n = 0; id !== undefined && n <= CHAIN_MAX; n++) {
      if (id === self.id) return false;
      id = targets.find((y) => y.id === id)?.after;
    }
    return true;
  });
}
/** 저장소 칸은 저장소가 둘 이상이거나 이미 값이 있을 때만(값이 있으면 비울 수 있어야 한다 - 풀 수 없는 막힘 금지). */
export const showRepoField = (repos: readonly Repo[], current: string | undefined): boolean => repos.length > 1 || current !== undefined;
/** 먼저 배포할 대상 칸은 고를 대상이 있거나 이미 값이 있을 때만(앞 대상이 꺼져도 비울 수 있게). */
export const showAfterField = (choices: readonly unknown[], current: string | undefined): boolean => choices.length > 0 || current !== undefined;
/** 카드 받기의 저장소 고르기 - 대상에 저장소를 정했으면 그 저장소만(R6). */
export function repoChoicesFor(repos: readonly Repo[], t: { repoRoot?: string } | undefined): Repo[] {
  return t?.repoRoot === undefined ? [...repos] : repos.filter((r) => r.rootCommit === t.repoRoot);
}
/** 저장소 이름(목록에 없으면 root 앞 7자를 보이지 않고 「이 프로젝트에 없는 저장소」). */
export const repoLabel = (repos: readonly Repo[], root: string): string => repos.find((r) => r.rootCommit === root)?.name ?? "이 프로젝트에 없는 저장소";

/** 단계 표지 - 색만으로 가르지 않게 기호와 글자를 같이. */
export const ORDER_STEP: Readonly<Record<OrderStep["state"], { sym: string; word: string; tone: "ok" | "warn" | "bad" | "muted" }>> = {
  succeeded: { sym: "✓", word: "성공", tone: "ok" },
  none: { sym: "–", word: "기대는 앞 이슈가 없어요", tone: "muted" },
  missing: { sym: "○", word: "아직", tone: "warn" },
  unavailable: { sym: "✕", word: "쓸 수 없음", tone: "bad" },
  unknown: { sym: "?", word: "확인 못 함", tone: "warn" },
};
export const orderStepName = (s: OrderStep): string => s.name ?? GONE_TARGET;

type IssueGateInput = {
  head: { data?: { commit: string; order?: OrderView }; reading?: boolean; error?: Error | null; readOrder?: number };
  expectedCommit?: string;
  commitChanged?: boolean;
  hasAfter: boolean;
  failure?: { order: OrderView; readOrder: number };
};
type IssueGate = { order?: OrderView } & (
  | { kind: "reading"; inFlight: boolean }
  | { kind: "error"; message: string }
  | { kind: "moved"; from: string; to: string }
  | { kind: "hold"; order: OrderView }
  | { kind: "ready"; commit: string }
);

/** 카드 발급과 대상 재확인에서 같은 head와 발급 HOLD를 확인한다. */
export function issueGate({ head, expectedCommit, commitChanged, hasAfter, failure }: IssueGateInput): IssueGate {
  const commit = head.data?.commit;
  const headOrder = head.data?.order ?? undefined;
  const newer = failure !== undefined && head.readOrder !== undefined && head.readOrder > failure.readOrder;
  const pendingOrder = failure !== undefined && (!newer || !headOrder?.hold) ? failure.order : headOrder;

  if (head.reading || head.error || !commit) {
    if (!head.reading && head.error) return { kind: "error", message: head.error.message };
    return { kind: "reading", inFlight: head.reading === true, order: pendingOrder };
  }
  if (commitChanged || (expectedCommit !== undefined && commit !== expectedCommit)) {
    return { kind: "moved", from: expectedCommit ?? commit, to: commit };
  }
  if (headOrder?.hold) return { kind: "hold", order: pendingOrder ?? headOrder };
  if (failure && (!newer || (hasAfter && headOrder === undefined))) return { kind: "hold", order: failure.order };
  if (hasAfter && headOrder === undefined) return { kind: "error", message: "배포 순서를 확인하지 못했어요." };
  return { kind: "ready", commit, order: headOrder };
}

/** 막혔을 때 다음에 누를 것. */
export type OrderNext =
  | { kind: "deploy-first"; targetId: string; label: string }
  | { kind: "settings"; targetId: string; label: string }
  | { kind: "work"; workId: string; label: string }
  | { kind: "retry"; label: string };
/**
 * 서버가 준 막힘(order)을 이유 한 줄과 다음 길로 - 상태 → 이유 → 다음 행동.
 * AFTER_NOT_DEPLOYED 는 뜻이 둘이다: 줄 칸이 "아직"(missing)이면 그 대상에 먼저 배포, "확인 못 함"(unknown - 앞 이슈에 위임 커밋 기록이 없음)이면 순서를 잠깐 비우는 설정으로.
 * ownerOf: 먼저 칸을 고칠 대상(막힌 대상을 after 로 둔 대상) - 설정 길은 그 대상으로 간다.
 */
export function orderNext(order: OrderView, targets: readonly OrderTarget[], self: OrderTarget): { text: string; next: OrderNext | null } | null {
  if (order.hold === null) return null;
  const text = deployErrorText(order.reason ?? order.hold);
  const index = order.chain.findIndex((s) => s.targetId === order.holdTargetId);
  const step = order.chain[index];
  const nextStep = index < 0 ? undefined : order.chain[index + 1];
  const owner = nextStep === undefined ? self
    : targets.find((x) => x.id === nextStep.targetId) ?? { id: nextStep.targetId, name: nextStep.name ?? self.name };
  switch (order.hold) {
    case "AFTER_NOT_DEPLOYED":
      if (step?.state === "missing" && step.name !== null) return { text, next: { kind: "deploy-first", targetId: step.targetId, label: `${step.name}에 먼저 배포` } };
      return { text, next: { kind: "settings", targetId: owner.id, label: `${owner.name} 순서 설정 열기` } };
    case "AFTER_TARGET_UNAVAILABLE":
      if (step?.connectionUnverified) return { text, next: { kind: "settings", targetId: step.targetId, label: `${orderStepName(step)} 연결 확인 열기` } };
      return { text, next: { kind: "settings", targetId: owner.id, label: `${owner.name} 순서 설정 열기` } };
    case "ORDER_WAITING":
      return { text, next: order.holdWorkId ? { kind: "work", workId: order.holdWorkId, label: "기다리는 이슈 보기" } : null };
    case "ORDER_UNKNOWN":
      return { text, next: { kind: "retry", label: "다시 확인" } };
    default:
      return { text, next: null };
  }
}
/** 카드 받기 오류의 detail 에 실린 순서(발급이 순서로 막혔을 때) - 모양이 아니면 null. */
export function orderOfDetail(detail: unknown): OrderView | null {
  const o = (detail as { order?: unknown } | null | undefined)?.order as OrderView | undefined;
  return o && Array.isArray(o.chain) && (o.hold === null || typeof o.hold === "string") ? o : null;
}
