// 배포 오류 코드 → 화면 문장. 서버는 코드 문자열을 그대로 두고(기록·판정에 쓴다), 화면이 여기서 번역한다.
// 표에 없는 글자는 원문 그대로 보인다. 권한을 말하는 문장은 PERMISSION_DENIED_OR_TOKEN_REVOKED 하나뿐이다.
// 예산 입장 코드 → 문장. 이 문장이 보이면 화면이 예산 화면 링크를 같이 그린다(budgetHoldText).
const BUDGET_TEXT: Record<string, string> = {
  BUDGET_UNSET: "예산이 정해지지 않아 배포하지 않았어요. 예산 화면에서 한도를 정하거나 '무제한'을 골라 주세요.",
  BUDGET_HARD: "예산 한도에 닿아 배포하지 않았어요. 예산 화면에서 사용량을 보고, 한도를 올리는 카드로 다시 열어 주세요.",
  BUDGET_UNPRICED: "가격을 모르는 사용량이 지금 예산 창(하루·한 달, UTC 기준)에 있어 배포하지 않았어요 — 모르는 금액을 0원으로 치지 않아요. 예산 화면에서 어떤 실행인지 확인해 주세요.",
  BUDGET_UNSETTLED: "아직 끝나지 않았거나 정산되지 않은 실행이 있어 배포하지 않았어요. 그 실행이 끝난 뒤 다시 해 주세요(예산 화면에서 볼 수 있어요).",
  BUDGET_RESERVED: "지금 도는 실행까지 세면 실행 횟수 한도가 차서 배포하지 않았어요. 예산 화면에서 한도를 확인해 주세요.",
  BUDGET_UNKNOWN_USAGE: "사용량을 모르는 실행이 이 예산 창에 있어 배포하지 않았어요. 예산 화면에서 확인해 주세요.",
};

const DEPLOY_ERROR_TEXT: Record<string, string> = {
  JENKINS_UNREACHABLE: "Jenkins 에 연결하지 못했어요. 주소와 네트워크(또는 SSH 터널)를 확인한 뒤 대상 확인을 다시 해 주세요.",
  TUNNEL_UNAVAILABLE: "SSH 터널을 열지 못해 Jenkins 에 연결하지 못했어요. 터널 원천의 연결 상태를 확인한 뒤 대상 확인을 다시 해 주세요.",
  HTTP_TIMEOUT: "Jenkins 가 제때 답하지 않았어요. 주소와 네트워크(또는 SSH 터널)를 확인해 주세요.",
  JOB_CONFIG_UNVERIFIED: "대상 설정을 확인하지 못했어요. 대상 확인을 먼저 해 주세요.",
  AUTH_REJECTED: "Jenkins 가 사용자 이름이나 토큰을 받아들이지 않았어요. 금고에 넣은 값을 확인해 주세요.",
  PERMISSION_DENIED_OR_TOKEN_REVOKED: "Jenkins 가 이 계정의 권한이 부족하거나 토큰이 취소됐다고 답했어요. 계정의 job 권한과 토큰을 확인해 주세요.",
  CREDENTIALS_MISSING: "금고에 Jenkins 사용자 이름이나 토큰이 비어 있어요. 연결 설정에서 넣어 주세요.",
  CREDENTIALS_UNAVAILABLE: "금고에서 Jenkins 사용자 이름·토큰을 읽지 못했어요. 이 PC 금고 상태를 확인해 주세요.",
  VAULT_UNAVAILABLE: "금고를 쓸 수 없어요. 이 PC 금고 상태를 확인해 주세요.",
  RESERVED_PARAMETER_UNDECLARED: "Jenkins job 에 ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT 파라미터가 선언돼 있지 않아요.",
  TARGET_USED: "배포 카드나 배포 기록이 있는 대상은 지울 수 없어요. 이력을 남기려고 끄기만 할 수 있어요.",
  TARGET_NOT_READY: "켜져 있고 대상 확인을 마친 배포 대상만 기본으로 정할 수 있어요.",
  TARGET_DELETING: "지우는 중인 배포 대상이에요(금고 정리가 끝나지 않음). '완전히 지우기'를 다시 눌러 마무리해 주세요.",
  TARGET_ARCHIVED: "꺼진 배포 대상이에요. '꺼진 대상'에서 다시 켠 뒤 대상 확인을 해 주세요.",
  TRANSPORT_OUTCOME_UNKNOWN: "요청이 Jenkins 에 닿았는지 알 수 없어요. 다시 보내지 않았으니 '상태 다시 확인'으로 알아봐 주세요.",
  // 배포 입장 검사(ESTOP·예산)에서 막힌 코드(ORB-223). 서버는 코드만 보낸다.
  ESTOP: "모두 멈춤(ESTOP) 중이라 배포하지 않았어요. 하트비트 화면에서 모두 멈춤을 푼 뒤 다시 해 주세요.",
  ...BUDGET_TEXT,
};

/** `CODE` → 표 문장, `CODE: 설명` → 설명만(표에 있는 코드일 때), 그 밖에는 원문 그대로. */
export function deployErrorText(message: string): string {
  const m = /^([A-Z][A-Z_]{2,59})(?::\s*([\s\S]*))?$/.exec(message);
  if (!m) return message;
  const sentence = DEPLOY_ERROR_TEXT[m[1]!];
  if (sentence === undefined) return message;
  const detail = m[2]?.trim();
  return detail ? detail : sentence;
}

const BUDGET_SENTENCES = new Set(Object.values(BUDGET_TEXT));
/** 번역된 문장이 예산 입장 막힘이면 true — 그 자리에 예산 화면(#/budget) 링크를 그린다. */
export const budgetHoldText = (text: string): boolean => BUDGET_SENTENCES.has(text);
