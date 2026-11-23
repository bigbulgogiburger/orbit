// Only the v2 shape identifies a token without knowing its value. Legacy tokens and MD5 checksums share a format.
const MIN_JENKINS_TOKEN_LENGTH = 32;
const GENERATED_TOKEN = /(?:^|[^0-9a-f])11[0-9a-f]{32}(?![0-9a-f])/i;

export const looksLikeJenkinsToken = (value: string): boolean => GENERATED_TOKEN.test(value);
export const PARAMETER_MASK = "***";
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
