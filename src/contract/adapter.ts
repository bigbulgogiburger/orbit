// 호스트 전용 칸. GitHub/GitLab 이름은 이 파일에만 둔다(핵심 계약 파일에는 없다).
// 핵심 기록은 이 값이 없어도(null) 완결된다 - 호스트는 선택 참고값이다.

export type GitLabApiVersion = "v3" | "v4" | "unknown";

/** 변경을 호스트에서 부르는 번호 - GitHub pull request, GitLab merge request. */
export type HostChangeRef =
  | { host: "github"; repo: string; pullRequest: number }
  | { host: "gitlab"; apiVersion: GitLabApiVersion; project: string | "unknown"; mergeRequestIid: number | "unknown" };

/**
 * 호스트가 보고한 검사 증거. 이 증거는 늘 provenance "host-reported" 로만 들어오고,
 * 혼자서는 PASS 가 되지 않는다. PRTruth 는 GitHub 전용 선택 증거 원천이다.
 */
export type HostEvidenceRef =
  | {
      host: "github";
      tool: "check-run";
      checkRunId: number;
      appId: number | "unknown";
      name: string;
      conclusion: string | "unknown";
      completedAt: string | "unknown";
    }
  | { host: "github"; tool: "prtruth"; version: string; verdict: "PROVEN" | "FAILED" | "UNPROVEN" }
  /** 옛 commit status API(Jenkins 등이 이 길로 보고한다). context = 보고한 쪽이 붙인 이름. */
  | { host: "github"; tool: "commit-status"; context: string; state: string | "unknown"; updatedAt: string | "unknown" }
  | { host: "gitlab"; tool: "pipeline"; apiVersion: GitLabApiVersion; pipelineId: number | "unknown"; status: string | "unknown" }
  | { host: "gitlab"; tool: "commit-status"; apiVersion: GitLabApiVersion; name: string; status: string | "unknown" };

/** 사람이 호스트에서 남긴 답 - GitHub 코멘트·리액션, GitLab note. 답의 원본은 Orbit 결정 기록이다. */
export type HostAnswerRef =
  | { host: "github"; kind: "comment"; commentId: number; url: string | null }
  | { host: "github"; kind: "reaction"; reactionId: number; content: string }
  | { host: "gitlab"; kind: "note"; apiVersion: GitLabApiVersion; noteId: number | "unknown" };
