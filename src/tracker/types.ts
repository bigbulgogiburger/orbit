// 트래커 어댑터 공통 모양 — 어댑터(github·gitlab·jira)는 바깥 이슈를 이 모양으로만 돌려준다. 글은 아직 다듬기 전 원문(자료)이다.

/** 바깥 이슈 하나. number = GitHub 번호·GitLab iid·Jira id. Jira 는 key·외부 assignee 도 자료로 남긴다. state 는 열림·닫힘 둘만. */
export type ExtIssue = { number: number; key?: string; assignee?: string | null; title: string; body: string; labels: string[]; url: string | null; updatedAt: string | null; state: "open" | "closed" };

/** 가져오기 결과. 실패는 unavailable(도구 없음) · failed(그 밖 — 네트워크·인증·출력 모양). note 는 결과 글에 덧붙일 한 줄(남은 한계 등). */
export type FetchOutcome =
  | { ok: true; issues: ExtIssue[]; cursor: string | null; truncated: boolean; skipped: number; note?: string }
  | { ok: false; status: "unavailable" | "failed"; code: string; message: string };

/** 바깥 트래커에 이슈 하나 만들기(ORB-236). sent=false 면 분명히 안 만들어졌고, true 면 만들어졌는지 모른다(다시 보내면 중복이 날 수 있음). 글은 비밀 값을 담지 않는다. */
export type WriteOutcome = { ok: true; number: number; key: string; url: string | null } | { ok: false; sent: boolean; message: string };
