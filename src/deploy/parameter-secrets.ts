// Only the v2 shape identifies a token without knowing its value. Legacy tokens and MD5 checksums share a format.
const MIN_JENKINS_TOKEN_LENGTH = 32;
const GENERATED_TOKEN = /(?:^|[^0-9a-f])11[0-9a-f]{32}(?![0-9a-f])/i;

export const looksLikeJenkinsToken = (value: string): boolean => GENERATED_TOKEN.test(value);
export const PARAMETER_MASK = "***";
/**
 * 토큰을 읽지 못한(확인 불가) 대상의 규칙 값 자리에 보내는 글(#435 리뷰 4). 어느 값이 토큰과 같은지 모르니 값을 모두 이 글로 가린다.
 * `***` 와 따로 둔다 - `***` 는 공개 값일 수도 있다(FX18-2). 고칠 때 이 글이 돌아오면 그 자리의 옛 값을 그대로 둔다(FX17-1 왕복).
 */
export const PARAMETER_UNVERIFIED = "(토큰을 확인하지 못해 가렸어요)";
export const parameterMask = (matches: (value: string) => boolean): string => matches(PARAMETER_MASK) ? "" : PARAMETER_MASK;

export function matchesJenkinsToken(value: string, token: string, forms: readonly string[] = [token]): boolean {
  return token.length >= MIN_JENKINS_TOKEN_LENGTH
    ? forms.some(form => value.includes(form))
    : forms.includes(value);
}

/** Shared by the token field, JSON editor and the server's parsed rules. */
export function someParameterValue(parameters: unknown, matches: (value: string) => boolean): boolean {
  if (!parameters || typeof parameters !== "object" || Array.isArray(parameters)) return false;
  return Object.values(parameters).some(rule =>
    rule?.kind === "fixed" && typeof rule.value === "string" && matches(rule.value) ||
    rule?.kind === "enum" && Array.isArray(rule.values) && rule.values.some((value: unknown) => typeof value === "string" && matches(value)));
}
