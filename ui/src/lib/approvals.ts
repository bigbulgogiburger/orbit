/** 표시용 사본만 정렬한다. 서버 옵션·화면 해시는 그대로 둔다. */
export function approveLast<T extends { answer: string }>(options: readonly T[]): T[] {
  return [...options.filter((o) => o.answer !== "approve"), ...options.filter((o) => o.answer === "approve")];
}
