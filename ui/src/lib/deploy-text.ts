// 배포 오류 코드 → 화면 문장. 서버는 코드 문자열을 그대로 두고(기록·판정에 쓴다), 화면이 여기서 번역한다.
// 표에 없는 글자는 원문 그대로 보인다. 권한을 말하는 문장은 PERMISSION_DENIED_OR_TOKEN_REVOKED 하나뿐이다.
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
  TRANSPORT_OUTCOME_UNKNOWN: "요청이 Jenkins 에 닿았는지 알 수 없어요. 다시 보내지 않았으니 '상태 다시 확인'으로 알아봐 주세요.",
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
