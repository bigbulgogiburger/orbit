// 꺼진 단추의 이유(ORB-265) — 단추를 끄는 조건과 보이는 이유 글을 한 목록에서 같이 만든다(조건만 있고 이유가 없는 단추가 생기지 않게).
// React 없는 순수 함수라 시험이 직접 부른다.
import { josa } from "./plain.ts";

/** [조건, 이유] 또는 이미 계산한 이유(글·null)를 차례로 보고 처음 걸린 이유 하나. 아무것도 안 걸리면 null(켜짐). */
export function firstWhy(...rules: readonly (readonly [boolean, string] | string | null)[]): string | null {
  for (const r of rules) {
    if (r === null) continue;
    if (typeof r === "string") return r;
    if (r[0]) return r[1];
  }
  return null;
}

/** 서버 배포 대상 job 규칙(src/deploy/store.ts)과 같은 판정 — 틀리면 무엇이 틀렸고 어떻게 고치는지. 비었으면 null(빈 칸은 따로 말한다). */
export const JOB_PATH_WHY = "job 경로는 '/' 로 나눈 이름(영문·숫자·_ . - 와 띄어쓰기)만 쓸 수 있고 '.'·'..'·빈 조각은 안 돼요 - 예: folder/job";
/** 저장 단추 아래 이유 줄 — job 규칙 전문은 칸 바로 아래에 한 번만 있다(ORB-316 G-05: 같은 안내가 두 번 나왔다). */
export const JOB_FIX_WHY = "위 고정 job 칸의 안내대로 경로를 고쳐 주세요";
/** 새 예산 정책 「만들기」 아래 이유 줄 — '같은 정책이 이미 있어요' 전문은 위 노란 상자에 한 번만(ORB-316 재확인 5). */
export const BUDGET_DUP_WHY = "위 「그 정책 고치기」로 있는 정책을 고쳐 주세요";
export function jobPathWhy(job: string): string | null {
  const t = job.trim(); // 서버도 앞뒤 공백을 떼고 본다(text())
  if (t === "") return null;
  return t.split("/").some((p) => !/^[A-Za-z0-9_ .-]+$/.test(p) || p === "." || p === "..") ? JOB_PATH_WHY : null;
}

/** 비어 있는 필수 칸 이름을 모아 한 줄로 — 브라우저 기본 풍선('이 입력란을 작성하세요') 대신 앱 안내. */
export function missingWhy(fields: readonly (readonly [string, string])[]): string | null {
  const empty = fields.filter(([, v]) => v.trim() === "").map(([label]) => label);
  return empty.length ? `${empty.join("·")}${josa(empty.at(-1), "을", "를")}${empty.length > 1 ? " 모두" : ""} 채워 주세요` : null; // 조사는 마지막 이름의 받침으로(ORB-260)
}

/** 스킬 시험 문장 — 사례마다 문장·채점 기준(줄마다 하나, 최대 8개, 빈 줄 없음). 서버 규칙과 같다. */
export const MAX_EXPECTATIONS = 8;
export function evalsWhy(items: readonly { id: number; prompt: string; expectations: readonly string[] }[]): string | null {
  for (const e of items) {
    if (!e.prompt.trim()) return `사례 ${e.id}: 시험 문장을 적어 주세요`;
    if (e.expectations.length > MAX_EXPECTATIONS) return `사례 ${e.id}: 채점 기준은 문장당 ${MAX_EXPECTATIONS}개까지예요(지금 ${e.expectations.length}개)`;
    if (e.expectations.some((s) => !s.trim())) return `사례 ${e.id}: 채점 기준에 빈 줄이 있어요 - 빈 줄을 지우거나 기준을 적어 주세요`;
  }
  return null;
}

export const DRAFT_CLOSED_WHY = "닫힌 대화예요 - 새 대화를 시작해 주세요";
/** 닫힌 대화는 머리에 한 번 알리고 꺼진 단추마다 같은 이유를 되풀이하지 않는다(ORB-316 재확인 9) — 닫힘이 아닌 이유는 그대로. */
export function draftButtonWhy(why: string | null, closed: boolean): string | null {
  return closed ? null : why;
}
/** 스킬 만들기 대화가 지금 손댈 수 없는 이유 — 닫힘·진행 중. */
export function draftLockWhy(d: { status: string; busy: string | null }): string | null {
  return firstWhy(
    [d.status === "closed", DRAFT_CLOSED_WHY],
    [d.busy === "test", "시험·채점 중이에요 - 끝나면 할 수 있어요"],
    [d.busy !== null, "AI 가 답을 만드는 중이에요 - 끝나면 할 수 있어요"],
  );
}
export const OLD_ITERATION_WHY = "지난 반복을 보고 있어요 - 맨 끝 반복으로 가야 고칠 수 있어요";
export const NO_DRAFT_WHY = "초안이 아직 없어요 - 대화로 초안을 먼저 만들어 주세요";

/** 크기 상한(바이트)을 넘었을 때. */
export function overSizeWhy(bytes: number, limitKb: number): string | null {
  return bytes > limitKb * 1024 ? `${limitKb}KB 를 넘었어요(지금 ${(bytes / 1024).toFixed(1)}KB) - 줄여 주세요` : null;
}

/** 칸 이름 — aria-label, 이어진 label 글, 자리글 순. ' 새 값' 꼬리와 필수 별표(*)는 뗀다(ORB-293 S66). */
export type FieldLike = { getAttribute(name: string): string | null; labels?: ArrayLike<{ textContent: string | null }> | null };
export function fieldName(f: FieldLike): string {
  const raw = f.getAttribute("aria-label") ?? f.labels?.[0]?.textContent ?? f.getAttribute("placeholder") ?? "";
  const name = raw.replace(/\s+/g, " ").trim().replace(/(\s*\*)+$/, "").replace(/ 새 값$/, "").trim(); // 별표 뒤 공백·줄바꿈이 있어도 뗀다(Codex r1)
  return name === "" ? "필수 칸" : name;
}

/**
 * 브라우저 기본 풍선('이 입력란을 작성하세요') 대신 보일 앱 안내 한 줄(ORB-265).
 * 빈 필수 칸이 있으면 그 이름들을, 아니면(형식 틀림 등) 틀린 칸 이름과 '형식을 확인해 주세요'.
 */
export function invalidWhy(fields: readonly { name: string; empty: boolean }[]): string | null {
  if (fields.length === 0) return null;
  const empty = fields.filter((f) => f.empty);
  if (empty.length) return missingWhy(empty.map((f) => [f.name, ""] as const));
  return `${fields.map((f) => f.name).join("·")}의 형식을 확인해 주세요`;
}
