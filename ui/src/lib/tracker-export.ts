// 새 일감을 트래커에도 만든 결과(ORB-236) → 화면 한 줄. 서버는 상태·키·주소·이유만 보낸다.
export type WorkExport = { trackerId: string; kind: string; display: string; status: "pending" | "sending" | "created" | "failed" | "unknown"; externalKey: string | null; url: string | null; reason: string | null; at: string };

const KIND: Record<string, string> = { github: "GitHub", gitlab: "GitLab", jira: "Jira" };

/** 상태별 문장·색. 만듦만 ok, 못 만듦은 bad, 모름은 warn — 모름을 만듦으로 보이지 않는다. */
export function exportLine(e: WorkExport): { tone: "ok" | "bad" | "warn" | "muted"; text: string } {
  const where = `${KIND[e.kind] ?? e.kind} ${e.display}`;
  switch (e.status) {
    case "created": return { tone: "ok", text: `${where} 에 만듦${e.externalKey ? ` · ${e.externalKey}` : ""}` };
    case "failed": return { tone: "bad", text: `${where} 에 못 만듦 - ${e.reason ?? "이유를 모름"}` };
    case "unknown": return { tone: "warn", text: `${where} 에 만들었는지 모름 - ${e.reason ?? "트래커에서 확인해 주세요"}` };
    default: return { tone: "muted", text: `${where} 에 보내는 중` };
  }
}

export const EXPORT_SWITCH_HELP = "켜면 모니터링 에러 이슈와 만들기 대화로 만든 이슈를 이 트래커에도 이슈로 하나 만들어요. 요약과 Orbit 링크만 보내고, 로그 조각·이슈 본문은 보내지 않아요. 같은 에러가 다시 나면 새로 만들지 않아요. 실패해도 Orbit 이슈는 그대로 생겨요.";
export const EXPORT_SWITCH_CONFIRM = "이 트래커로 글이 나가요(요약과 Orbit 링크만). 트래커의 다른 사람들이 그 이슈를 볼 수 있어요. 켤까요?";
