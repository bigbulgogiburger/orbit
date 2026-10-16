// adapter 칸 검사 규칙(데이터 표). 호스트 단어는 adapter.ts 와 이 파일에만 둔다.
// validate.ts 는 이 표를 읽어 host·tool/kind 별로 검사한다(호스트 이름을 모른 채로).

/** 칸 하나의 규칙. 문자열 배열이면 그 값들 중 하나. */
export type FieldRule = "string" | "int" | "int|unknown" | "string|null" | "iso|unknown" | readonly string[];

/** 판별 칸(tag) 값이 모두 같으면 이 갈래다. 허용 키 = tag 키 + fields 키. */
export type Variant = { tag: Readonly<Record<string, string>>; fields: Readonly<Record<string, FieldRule>> };

const GITLAB_API: readonly string[] = ["v3", "v4", "unknown"];

/** HostChangeRef */
export const CHANGE_REF_VARIANTS: readonly Variant[] = [
  { tag: { host: "github" }, fields: { repo: "string", pullRequest: "int" } },
  { tag: { host: "gitlab" }, fields: { apiVersion: GITLAB_API, project: "string", mergeRequestIid: "int|unknown" } },
];

/** HostEvidenceRef */
export const EVIDENCE_REF_VARIANTS: readonly Variant[] = [
  {
    tag: { host: "github", tool: "check-run" },
    fields: { checkRunId: "int", appId: "int|unknown", name: "string", conclusion: "string", completedAt: "iso|unknown" },
  },
  { tag: { host: "github", tool: "prtruth" }, fields: { version: "string", verdict: ["PROVEN", "FAILED", "UNPROVEN"] } },
  { tag: { host: "github", tool: "commit-status" }, fields: { context: "string", state: "string", updatedAt: "iso|unknown" } },
  { tag: { host: "gitlab", tool: "pipeline" }, fields: { apiVersion: GITLAB_API, pipelineId: "int|unknown", status: "string" } },
  { tag: { host: "gitlab", tool: "commit-status" }, fields: { apiVersion: GITLAB_API, name: "string", status: "string" } },
];

/** HostAnswerRef */
export const ANSWER_REF_VARIANTS: readonly Variant[] = [
  { tag: { host: "github", kind: "comment" }, fields: { commentId: "int", url: "string|null" } },
  { tag: { host: "github", kind: "reaction" }, fields: { reactionId: "int", content: "string" } },
  { tag: { host: "gitlab", kind: "note" }, fields: { apiVersion: GITLAB_API, noteId: "int|unknown" } },
];
