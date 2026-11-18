// 관측 화면의 표지·문구 판정(ORB-259) — 순수 함수. 상태 원값(skipped·unreadable 등)을 화면에 그대로 내지 않는다.
import { ago, localStamp } from "./format.ts";
import type { StateMeta } from "./labels.ts";
import { heldToast, nextSteps, splitCode, type NextStep } from "./plain.ts";

/** 원천 표지 — '읽었어요' 는 정기 읽기가 한 번이라도 됐을 때만(확인(probe)은 에러를 모으지 않는다). */
export const SOURCE_STATE: Record<string, StateMeta> = {
  ok: { sym: "✓", text: "읽었어요", tone: "ok" },
  catchingUp: { sym: "↻", text: "밀린 로그 따라잡는 중", tone: "info" },
  checked: { sym: "✓", text: "연결 확인됨", tone: "ok" },
  unreadable: { sym: "✕", text: "못 읽음", tone: "warn" },
  stopped: { sym: "⏸", text: "멈춤", tone: "warn" },
  // 예산 한도로 Orbit 이 읽기를 멈춤(ORB-314 H-17) — 서버는 멀쩡하니 '못 읽음'이 아니다.
  budget: { sym: "⏸", text: "멈춤(예산)", tone: "warn" },
  new: { sym: "·", text: "아직 안 읽음", tone: "muted" },
};
export function sourceState(s: { status: string; lastReadAt: string | null; problem?: string | null; catchingUp?: boolean }): string {
  if (s.status === "ok" && s.catchingUp) return "catchingUp";
  if (s.status === "unreadable" && splitCode(s.problem ?? "").code?.startsWith("BUDGET_")) return "budget";
  return s.status === "ok" && !s.lastReadAt ? "checked" : s.status;
}

/** 원천 경고 칸(ORB-314) — 코드 접두는 떼어 작은 표지로, 막힘 코드면 풀러 가는 길. */
export function sourceProblem(problem: string, projectId: string | null | undefined): { text: string; code: string | null; steps: NextStep[] } {
  const { code, text } = splitCode(problem);
  return { text, code, steps: nextSteps(code, projectId) };
}

/** 다음 정기 읽기를 사람 말로 — 이미 지났거나 1분 안이면 "곧". */
export function nextReadText(nextReadAt: string | null | undefined, now = Date.now()): string | null {
  if (!nextReadAt) return null;
  const t = Date.parse(nextReadAt);
  if (!Number.isFinite(t)) return null;
  return t - now < 60_000 ? "곧" : ago(nextReadAt, now);
}

/** 서버 POST /api/observe/sources/:id/probe 응답. */
export type ProbeReply = { status: string; problem: string | null; nextReadAt?: string | null };
/** 서버 POST /api/observe/work/:id/diagnose 응답. */
export type DiagnoseReply = { status: string; data: { summary: string } };

/** 서버에서 찾는 법 — 서비스 이름을 모를 때(#340). */
export const SERVICE_LIST_COMMAND = "systemctl list-units --type=service --state=running";
/** 로그 읽기 종류별로 서버에서 실제로 도는 명령 모양(서버 src/observe/commands.ts readWords 와 같은 꼴, #340) — 넣은 이름을 채워 보인다. */
export function logCommandSample(log: string, target: string, lines: string): string {
  const t = target.trim();
  if (log === "journalctl") return `journalctl -u ${t || "<서비스 이름>"} --since <마지막으로 읽은 때> --no-pager --output=json`;
  if (log === "tail") return `tail -n ${lines.trim() || "200"} -- ${t || "/var/log/app.log"}`;
  return `docker logs --timestamps --since <마지막으로 읽은 때> ${t || "<컨테이너 이름>"}`;
}

/** '연결 시험' 을 누른 뒤 알림 — 확인은 연결만 보고 에러는 정기 읽기에 모은다. */
export function probeResult(r: ProbeReply, now = Date.now()): { text: string; tone: "ok" | "warn"; action?: { label: string; run: () => void } } {
  if ("pendingHost" in r && r.pendingHost && !("hostKey" in r && r.hostKey)) {
    return { text: "서버 지문을 대조한 뒤 아래에서 확인하세요", tone: "warn" };
  }
  if ("reading" in r && r.reading === true) return { text: "읽는 중이에요. 끝나면 결과를 표시해요", tone: "warn" };
  if (r.status === "ok") {
    const when = nextReadText(r.nextReadAt, now);
    return { text: `연결을 확인했어요 - 에러는 정기 읽기${when ? `(다음: ${when})` : ""}에 모아요`, tone: "ok" };
  }
  if (r.status === "stopped") return { text: r.problem ?? "모두 멈춤(ESTOP) 중이에요 - 하트비트에서 풀 수 있어요", tone: "warn" };
  // 코드 접두는 떼고, 예산·멈춤이면 풀러 가는 단추(ORB-314 H-17)
  return heldToast(r.problem ?? "이유를 알 수 없어요", "연결을 확인하지 못했어요", " - ");
}

/** 진단 표지 — 서버 observe_diagnostics 의 상태 넷. */
export const DIAG_STATE: Record<string, StateMeta> = {
  running: { sym: "●", text: "진단 중", tone: "info" },
  succeeded: { sym: "✓", text: "끝남", tone: "ok" },
  skipped: { sym: "⤼", text: "건너뜀", tone: "warn" },
  failed: { sym: "✕", text: "실패", tone: "bad" },
};

export type { NextStep };
/**
 * 진단 요약 → 사람이 읽을 이유 + 다음 길. 서버가 입장 검사 거절을 "<코드>: <이유>" 로 남기므로 앞의 영어 코드를 떼고,
 * 코드로 갈 곳을 고른다(격리 실행 장소 없음 → 실행 장소·프로젝트 무인 허용, 모두 멈춤 → 하트비트, 예산 → 예산).
 */
export function diagnosisNote(summary: string, projectId: string | null | undefined, estopNow?: boolean): { reason: string; links: NextStep[] } {
  const { code, text } = splitCode(summary);
  // 모두 멈춤 때문에 건너뛴 옛 진단인데 지금은 풀렸으면 — 그때 일로 말하고 「모두 멈춤 풀기」를 보이지 않는다(ORB-301). 모르면(undefined) 예전처럼.
  if (code === "ESTOP" && estopNow === false) return { reason: ESTOP_LIFTED, links: [] };
  return { reason: text, links: nextSteps(code, projectId) };
}
export const ESTOP_LIFTED = "그때 모두 멈춤 중이라 건너뛰었어요 - 지금은 풀렸으니 다시 진단할 수 있어요."; // 본문에 영어 코드 없이(ORB-314 사람별 재확인)

/** 진단을 누른 뒤 알림. */
export function diagnoseToast(d: DiagnoseReply): { text: string; tone: "ok" | "warn" | "bad" } {
  if (d.status === "succeeded") return { text: "진단을 마쳤어요 - 모니터링 자료 칸에서 결과를 보세요", tone: "ok" };
  if (d.status === "skipped") return { text: `진단을 건너뛰었어요 - ${diagnosisNote(d.data.summary, null).reason}`.slice(0, 300), tone: "warn" };
  return { text: `진단: ${DIAG_STATE[d.status]?.text ?? "상태를 알 수 없어요"}`, tone: d.status === "failed" ? "bad" : "warn" };
}

/** 관측 원천 카드의 진단 시작 방식 한 줄(ORB-300) — 만들 때 고른 「리드가 진단 시작」과 같은 말. 값을 모르면 사람 단추 쪽(자동이라 말하지 않는다). */
export function diagnoseStartText(autoDiagnose: boolean | undefined): string {
  return autoDiagnose === true
    ? "진단 시작: 새 에러를 보면 자동으로 - 격리 실행 환경이나 적용된 무인 허용 카드가 있어야 돌아요"
    : "진단 시작: 사람이 이슈에서 진단 단추를 누를 때";
}

/** 명령 틀 정적 검사 규칙 키 → 사람이 읽는 이름(ORB-327 — 서버 카드 본문 src/observe/template-card.ts 와 같은 표). 모르는 키는 '검사'. */
const TEMPLATE_RULE_NAME: Readonly<Record<string, string>> = {
  shape: "템플릿 모양", program: "실행 파일", "read-verb": "읽기 명령", arguments: "인자", slots: "빈칸", parse: "결과 읽기", pagination: "쪽 넘김", environment: "환경 변수", profile: "프로필",
};
export const templateRuleName = (rule: string): string => (Object.hasOwn(TEMPLATE_RULE_NAME, rule) ? TEMPLATE_RULE_NAME[rule]! : "검사");

/**
 * 진단 결과 자료를 사람이 읽는 줄로(ORB-327 댓글 1) — journald JSON 한 줄({"MESSAGE":…,"__REALTIME_TIMESTAMP":"<마이크로초>"})은
 * '<이 PC 시각> <MESSAGE>' 로, 아래 '가린 로그 조각'과 같은 꼴. JSON 이 아니거나 MESSAGE 글이 없는 줄은 그대로(원문을 지어내지 않는다).
 * journald 꼴만 — 시각(__REALTIME_TIMESTAMP)이 있고 모든 키가 journald 필드 꼴(대문자·숫자·밑줄)일 때. 앱이 찍은 JSON({"MESSAGE":…,"status":503})은 다른 칸을 잃지 않게 그대로(Codex d1).
 */
export function readableResult(text: string): string {
  return text.split("\n").map((line) => {
    const t = line.trim();
    if (!t.startsWith("{")) return line;
    try {
      const v = JSON.parse(t) as Record<string, unknown>;
      if (typeof v !== "object" || v === null || Array.isArray(v) || typeof v.MESSAGE !== "string") return line;
      if (!Object.keys(v).every((k) => /^_{0,2}[A-Z0-9][A-Z0-9_]*$/.test(k))) return line; // GUARD:orb327-journald-only
      if (typeof v.__REALTIME_TIMESTAMP !== "string" || !/^\d{10,19}$/.test(v.__REALTIME_TIMESTAMP)) return line;
      const ms = Number(v.__REALTIME_TIMESTAMP) / 1000;
      return `${localStamp(new Date(ms).toISOString())} ${v.MESSAGE}`; // GUARD:orb327-journald-line
    } catch {
      return line;
    }
  }).join("\n");
}
