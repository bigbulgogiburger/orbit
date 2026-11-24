import { looksLikeJenkinsToken } from "./deploy-guide.ts";
import { parseJenkinsUrl } from "./paste-connect.ts";
import type { JenkinsVerification, JenkinsVerifyStep, JobParameter, ParameterRule, Target } from "../../../src/deploy/types.ts";

export const deployWizardHref = (projectId: string, step = 1, targetId?: string) =>
  `#/projects/${encodeURIComponent(projectId)}?deploy=add&step=${step}${targetId ? `&deployTarget=${encodeURIComponent(targetId)}` : ""}`;
export const DEPLOY_OWNER_REASON = "전체 owner만 배포 대상을 붙일 수 있어요. 전체 owner에게 부탁해 주세요.";
export const trimJenkinsCredential = (value: string) => value.trim();

/** 새 대상은 1번 판에서 시작해 비밀을 바꿀 때 두 번호를 같이 올려요. 설정을 고친 적 있으면 이전 연결의 비밀을 그대로 쓰지 않아요. */
export function draftCredentialsStillMatch(target: Pick<Target, "version" | "credentialRevision" | "configHash">): boolean {
  return target.configHash === null && target.version === target.credentialRevision + 1;
}

export function jenkinsTokenLink(endpoint: string, kind: Target["transport"]["kind"]): string | null {
  const parsed = parseJenkinsUrl(endpoint);
  if (kind !== "https" || !parsed || !("endpoint" in parsed) || parsed.removedCredentials || !parsed.endpoint.startsWith("https://")) return null;
  return `${parsed.endpoint}/me/security`;
}

const stages = {
  reach: ["Jenkins 에 닿기", "응답했어요."], auth: ["로그인", "로그인했어요."],
  job: ["job 찾기", "job 을 찾았어요."], parameters: ["매개변수 읽기", "job 에서 매개변수를 읽었어요."],
} as const;
const fixes = {
  unreachable: ["Jenkins 에 닿지 못했어요.", "주소와 연결 방식을 확인한 뒤 다시 시험해 주세요."],
  "credentials-missing": ["로그인 정보를 쓸 수 없어요.", "시크릿 저장소 상태와 사용자 이름·토큰을 확인해 주세요."],
  "auth-rejected": ["Jenkins 가 이 토큰을 받지 않았어요.", "토큰을 새로 만들어 붙여 주세요. 토큰을 만든 계정 이름을 넣어 주세요."],
  "job-not-found": ["이 job 을 찾지 못했어요.", "job 주소를 다시 복사하고 계정에 읽기 권한이 있는지 확인해 주세요."],
  "required-parameters-missing": ["job 에 Orbit 이 쓸 매개변수가 맞게 들어 있지 않아요.", "job 에 ORBIT_DEPLOYMENT_ID 와 ORBIT_COMMIT 을 문자열 매개변수로 하나씩 만들어 주세요."],
  unverified: ["이 단계를 확인하지 못했어요.", "Jenkins 설정과 계정의 읽기 권한을 확인한 뒤 다시 시험해 주세요."],
} as const;
const states = { ok: "ok", blocked: "fail", skipped: "skip", unknown: "unknown" } as const;

export function jenkinsRows(steps: readonly JenkinsVerifyStep[] | null, busy: boolean, manual = false) {
  return (Object.keys(stages) as JenkinsVerifyStep["step"][]).map((step, i) => {
    const item = steps?.find(row => row.step === step);
    const state: typeof states[keyof typeof states] | "run" | "wait" = item ? states[item.state] ?? "unknown" : steps ? "unknown" : busy && i === 0 ? "run" : "wait";
    const fix = item && Object.hasOwn(fixes, item.reason) ? fixes[item.reason as keyof typeof fixes] : fixes.unverified;
    const detail = state === "ok" ? stages[step][1] : state === "skip" ? "앞 단계가 막혀서 하지 않았어요."
      : state === "fail" || state === "unknown" ? fix[0] : undefined;
    const next = state === "fail" || state === "unknown" ? manual && step === "parameters"
      ? "job 에서 보낼 값을 다음 단계에 직접 써 주세요." : fix[1] : undefined;
    return { step, reason: item?.reason, label: stages[step][0], state, ms: item?.ms, detail, next };
  });
}

export function jenkinsProof(verification: JenkinsVerification["verification"] | undefined, requiredParametersConfirmed: boolean): "table" | "manual" | null {
  if (!verification?.configHash || !(["reach", "auth", "job"] as const).every(name => verification.steps.some(s => s.step === name && s.state === "ok"))) return null;
  const parameters = verification.steps.find(s => s.step === "parameters");
  return parameters?.state === "ok" ? "table" : requiredParametersConfirmed && parameters?.state === "unknown" ? "manual" : null;
}

export const RESERVED_JENKINS_PARAMETERS = ["ORBIT_COMMIT", "ORBIT_DEPLOYMENT_ID"] as const;
const validName = (name: string) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) && !name.startsWith("ORBIT_");
const validValue = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 200 && ![...value].some(char => char.charCodeAt(0) < 32) && !looksLikeJenkinsToken(value);
export const tableChoices = (definition: JobParameter): string[] =>
  definition.type === "enum" ? (definition.choices ?? []).filter(validValue) : definition.type === "fixed" ? ["true", "false"] : [];

function validRule(input: unknown, definition?: JobParameter): input is ParameterRule {
  if (!input || typeof input !== "object" || Array.isArray(input) || definition?.type === "secret") return false;
  const r = input as ParameterRule;
  const size = Object.keys(r).length;
  const choices = definition ? tableChoices(definition) : [];
  switch (r.kind) {
    case "fixed": return size === 2 && validValue(r.value) && (!definition || !["fixed", "enum"].includes(definition.type) || choices.includes(r.value));
    case "enum": return size === 2 && Array.isArray(r.values) && r.values.length > 0 && r.values.length <= 30 &&
      new Set(r.values).size === r.values.length && r.values.every(validValue) && (!definition || definition.type === "enum" && r.values.every(v => choices.includes(v)));
    case "string": return size === 2 && Number.isSafeInteger(r.max) && r.max >= 1 && r.max <= 500 && (!definition || definition.type === "string");
    case "integer": return size === 3 && Number.isSafeInteger(r.min) && Number.isSafeInteger(r.max) && r.min <= r.max && (!definition || definition.type === "integer");
    default: return false;
  }
}

export function readWizardRules(text: string, definitions: readonly JobParameter[] | null): { rules: Target["parameters"]; error?: never } | { rules?: never; error: string } {
  let input: unknown;
  try { input = JSON.parse(text); } catch { return { error: "규칙을 읽지 못했어요. JSON 의 괄호와 쉼표를 확인해 주세요." }; }
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const entries = Object.entries(input);
    const available = new Map(definitions?.map(definition => [definition.name, definition]));
    if (entries.length <= 20 && entries.every(([name, rule]) => validName(name) && validRule(rule, available.get(name)))) {
      return { rules: input as Target["parameters"] };
    }
  }
  return { error: "보낼 값의 규칙을 확인해 주세요. 규칙은 20개까지 넣을 수 있어요. 비밀값은 넣을 수 없어요." };
}
