// 되돌릴 수 없는 일의 확인창 문구(ORB-251) - 무엇이 사라지고 무엇이 멈추는지 먼저 말한다. 순수 함수.
import type { Agent, Brain } from "./types.ts";
import { josa } from "./plain.ts";

/** 목적격 조사 - 끝 소리에 받침이 있으면 '을', 없으면 '를'(영문·숫자는 읽는 소리로, plain.ts). */
export const objectParticle = (word: string): string => josa(word, "을", "를");
/** 주제 조사 - 끝 소리에 받침이 있으면 '은', 없으면 '는'. */
export const topicParticle = (word: string): string => josa(word, "은", "는");

export type ConfirmText = { title: string; body: string; label: string };

export type FrozenConfirmation<F> = Readonly<{ v: F }>;

/** 확인 창을 여는 순간(창이 없으면 실행 버튼을 누른 순간)의 값을 잡아 둔다. */
export function freezeConfirmation<F>(take?: () => F): FrozenConfirmation<F> {
  return { v: take ? take() : (undefined as F) };
}

export function confirmationChanged<F>(frozen: FrozenConfirmation<F> | null, changed?: (value: F) => boolean): boolean {
  return frozen !== null && changed !== undefined && changed(frozen.v);
}

export const DEPLOY_REQUEST_CONFIRM: ConfirmText = {
  title: "이 배포를 요청할까요?",
  body: "카드에 고정한 커밋·job·파라미터로 보내요.\nJenkins 에 한 번만 요청해요.\n응답이 사라지면 다시 보내지 않고 '모름'으로 남겨요.",
  label: "배포 요청",
};

/** 금고 비밀 하나 지우기(트래커·배포·관측·두뇌 키) - 같은 문구를 모든 곳에서. */
export function secretDeleteConfirm(what: string): ConfirmText {
  return {
    title: `${what}${objectParticle(what)} 시크릿 저장소에서 지울까요?`,
    body: "지우면 다시 넣을 때까지 이 연결을 쓰지 못해요. 되돌릴 수 없어요 - Orbit 에도 값이 남아 있지 않아요.",
    label: "지우기",
  };
}

/** 지울 수 없는 대상의 확인창 제목(ORB-294 S27·S65) - 「닫기」만 두는 blocked 확인창과 함께 쓴다. */
export const CANNOT_DELETE = { title: "지금은 지울 수 없어요", label: "닫기" } as const;

/** 실행 장소 지우기 - 쓰는 프로젝트가 있으면 처음부터 지울 수 없다는 말만(ORB-294 S65). */
export function execDeleteConfirm(name: string, usedBy: number): ConfirmText & { blocked: boolean } {
  if (usedBy > 0) return { ...CANNOT_DELETE, body: `실행 환경 ${name}${objectParticle(name)} 쓰는 프로젝트가 있어요 - 먼저 아래에서 그 프로젝트의 실행 환경을 바꿔 주세요.`, blocked: true };
  return { title: "실행 환경을 지울까요?", body: `실행 환경 ${name}${objectParticle(name)} 지워요. 되돌릴 수 없어요.`, label: "지우기", blocked: false };
}

/** 두뇌 지우기 - 되돌릴 수 없음, 금고 키 두뇌면 키도, 쓰는 에이전트가 있으면 이름(서버가 그때는 지우지 않는다). */
export function brainDeleteConfirm(b: Pick<Brain, "name" | "auth" | "keyPresent">, agents: readonly Pick<Agent, "name" | "brain" | "status">[]): ConfirmText & { users: string[] } {
  const users = agents.filter((a) => a.brain === b.name && a.status !== "retired").map((a) => a.name);
  // 지울 수 없으면(ORB-294 S27) 처음부터 그 말만 - '지울까요?'·'되돌릴 수 없어요'로 시작했다가 뒤집지 않는다.
  if (users.length > 0) {
    const shown = users.slice(0, 3).join(", ") + (users.length > 3 ? ` 외 ${users.length - 3}명` : "");
    return { ...CANNOT_DELETE, body: `모델 ${b.name}${objectParticle(b.name)} 쓰는 에이전트가 있어요: ${shown} - 먼저 에이전트의 모델을 바꿔 주세요.`, users };
  }
  const parts: string[] = [];
  parts.push(`모델 ${b.name}${objectParticle(b.name)} 지워요. 되돌릴 수 없어요.`);
  if (b.auth?.mode === "vault-key" && b.keyPresent !== false) parts.push("시크릿 저장소에 넣어 둔 이 모델의 API 키도 함께 지워져요.");
  return { title: "모델을 지울까요?", body: parts.join(" "), label: "지우기", users };
}

/** 관측 원천 지우기(ORB-295 Z-23·S55) - 다른 되돌릴 수 없는 일과 같은 모양: '…을 지울까요?' + 사라지는 것 + 빨강 행동 이름 버튼. */
export function observeSourceDeleteConfirm(name: string): ConfirmText {
  return {
    title: `${name} 소스를 지울까요?`,
    body: "소스 연결과 시크릿 저장소에 넣어 둔 이 소스의 인증(SSH 키·토큰)을 지워요. 되돌릴 수 없어요 - 이미 만든 모니터링 이슈·진단 기록은 남아요.",
    label: "소스 지우기",
  };
}

/** 은퇴 - 멈추는 것 목록과 되돌릴 수 없음. */
export function retireConfirm(name: string): { title: string; lines: string[]; label: string } {
  return {
    title: `${name}${objectParticle(name)} 은퇴시킬까요?`,
    lines: [
      "하트비트로 깨우지 않아요",
      "일을 맡지도, 스스로 가져오지도 않아요",
      "대화·지침·모델·꾸미기를 더 고칠 수 없어요",
      "되돌릴 수 없어요 - 다시 쓰려면 새 에이전트를 만들어야 해요. 지난 실행 기록은 남아요",
    ],
    label: "은퇴",
  };
}

/** 설명해서 만들기 대화를 닫을 때 물을지 - 입력이나 대화가 있을 때만. */
export function builderDirty(text: string, chatLines: number): boolean {
  return text.trim() !== "" || chatLines > 0;
}
export const CLOSE_CHAT_CONFIRM = "대화를 닫을까요? 지금까지 답은 사라져요.";
/** 확인한 닫기에서 서버 대화를 닫지 못했을 때(ORB-538) - 창은 닫혔다. */
export const CLOSE_CHAT_FAILED = "창은 닫았지만 대화를 닫지 못했어요 - 대화는 아직 열려 있어요.";

/**
 * 만들기 창 닫기 묻기의 상태 전이 - request(Esc·바깥·닫기 버튼)·keep(계속 쓰기)·confirm(닫기)·clean(대화가 비었음:
 * 양식으로 직접·저장 뒤 닫힘). 대화가 비면 묻던 것도 지워 다음 창에 남지 않게 한다.
 */
export type CloseEvent = "request" | "keep" | "confirm" | "clean";
/** closeChat: 사람이 확인한 「닫기」라 서버 대화도 닫는다(ORB-538). 확인 없이 깨끗하게 닫히면 이어 하기 대상이라 닫지 않는다. */
export function closeAsk(ev: CloseEvent, dirty: boolean): { asking: boolean; close: boolean; closeChat: boolean } {
  if (ev === "request") return dirty ? { asking: true, close: false, closeChat: false } : { asking: false, close: true, closeChat: false };
  return { asking: false, close: ev === "confirm", closeChat: ev === "confirm" };
}

/**
 * 만들기 창의 설명 대화(ORB-538) - 열린 대화 id, 첫 요청이 아직 돌아오지 않음(starting), 첫 요청이 id 없이 끝남(gone).
 * 첫 요청마다 번호(token)를 달아, 앞 창의 늦은 응답이 다음 창의 대화 표시를 덮지 않게 한다(Codex r1).
 */
export type BuilderChat = { id: string; token?: number } | { starting: true; token: number } | { gone: number } | null;

/**
 * 확인한 닫기가 서버에서 닫을 대화 - id 를 알면 그 id, 첫 요청이 돌아오는 중이면 그 요청 번호(돌아오면 닫는다).
 * next 는 닫은 뒤의 상태(닫은 대화를 다시 닫지 않게 비운다).
 */
export function chatToClose(chat: BuilderChat): { id: string | null; token: number | null; next: BuilderChat } {
  if (chat === null || "gone" in chat) return { id: null, token: null, next: null };
  if ("id" in chat) return { id: chat.id, token: null, next: null };
  return { id: null, token: chat.token, next: null };
}

/**
 * 하트비트 「깨우기」 확인창 - 검사가 실제로 도는 곳을 프로젝트 실행 장소로 고른다(ORB-318 T070).
 * 격리 장소(docker)면 컨테이너(네트워크 없음) 안, 아니면 이 PC 에서 내 권한으로(보안 샌드박스 아님).
 */
export function wakeConfirm(isolated: boolean): string {
  return isolated
    ? "지금 이 프로젝트의 최신 변경을 검사해요. 검사 명령은 이 프로젝트의 격리 실행 환경(컨테이너, 네트워크 없음) 안에서 돌아요. 다음 틱에 돌아요."
    : "지금 이 프로젝트의 최신 변경을 검사해요. 검사 명령은 저장소 코드를 이 PC 에서 내 권한으로 돌려요(보안 샌드박스 아님). 다음 틱에 돌아요.";
}
