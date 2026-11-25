// 관측 화면의 칸 오류·지문·행동 틀 표시(ORB-270) — 순수 함수.

/** 서버가 「칸 이름」 으로 짚는 칸 → 원천 더하기의 단계·칸 열쇠. */
const FIELDS: Record<string, { key: string; step: number }> = {
  "Host 별칭": { key: "alias", step: 2 },
  "서버 주소": { key: "host", step: 2 },
  "포트": { key: "port", step: 2 },
  "사용자 이름": { key: "user", step: 2 },
  "SSH 실행 파일": { key: "sshPath", step: 2 },
  "서버 파일 절대 경로": { key: "target", step: 2 },
  "서비스 이름": { key: "target", step: 2 },
  "컨테이너 이름": { key: "target", step: 2 },
  "읽을 줄 수": { key: "lines", step: 2 },
  "AWS 리전": { key: "region", step: 2 },
  "로그 그룹": { key: "group", step: 2 },
  "필터 패턴": { key: "pattern", step: 2 },
  "서버 지문": { key: "fingerprint", step: 3 },
  "서버 지문(SHA256:… 43자)": { key: "fingerprint", step: 3 },
  "키 파일 절대 경로": { key: "path", step: 3 },
  "프로필 이름": { key: "profile", step: 3 },
};
export type FieldProblem = { key: string; step: number; text: string };
/** 저장 오류에 칸 이름이 있으면 그 단계·칸과 칸 아래에 보일 해요체 문구. 모르는 칸이면 null(맨 아래 오류 그대로). */
export function fieldProblem(message: string): FieldProblem | null {
  const label = /「([^」]+)」 칸/.exec(message)?.[1];
  const at = label === undefined ? undefined : FIELDS[label];
  if (at === undefined) return null;
  return { ...at, text: message.includes("허용 목록과 맞지 않아요")
    ? "이 칸의 값이 받을 수 있는 모양이 아니에요 - 고친 뒤 다시 저장해 주세요" : message };
}

/** 받은 지문이 이미 확인된 지문과 같은지 — 같으면 다시 확인을 요구하지 않는다. */
export function sameFingerprint(s: { pendingHost: { fingerprint: string } | null; hostKey: { fingerprint: string } | null }): boolean {
  return s.pendingHost !== null && s.hostKey !== null && s.pendingHost.fingerprint === s.hostKey.fingerprint;
}

/** 행동 틀 종류 — 고를 때 보인 이름 그대로 목록에도. */
export const ACTION_KIND: Record<string, string> = {
  "systemctl-restart": "서비스 재시작",
  "docker-restart": "컨테이너 재시작",
};
export function actionLine(a: { name: string; kind: string; target: string }): string {
  return `${a.name}: ${ACTION_KIND[a.kind] ?? a.kind} · ${a.target}`;
}
/** 행동 틀 저장 버튼이 꺼진 이유 — 켜질 수 있으면 null. */
const ACTION_WORD = /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,199}$/;
export function actionSaveBlocked(name: string, target: string): string | null {
  if (!name.trim() && !target.trim()) return "액션 템플릿 이름과 대상을 넣으면 저장할 수 있어요";
  if (!name.trim()) return "액션 템플릿 이름을 넣으면 저장할 수 있어요";
  if (!target.trim()) return "대상 서비스·컨테이너를 넣으면 저장할 수 있어요";
  // 서버 규칙(src/observe/commands.ts word)과 같은 글자 — 틀린 칸과 쓸 수 있는 글자를 저장 전에 말한다(ORB-317 S099)
  if (!ACTION_WORD.test(name.trim())) return "액션 템플릿 이름은 영문·숫자로 시작하고 영문·숫자와 _ . @ : - 만 쓸 수 있어요(한글·띄어쓰기 안 돼요)"; // GUARD:orb317-action-name
  if (!ACTION_WORD.test(target.trim())) return "대상 서비스·컨테이너 이름은 영문·숫자로 시작하고 영문·숫자와 _ . @ : - 만 쓸 수 있어요";
  return null;
}
