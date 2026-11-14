// 다른 탭에서 다시 로그인했을 때 옛 탭이 알아채기(ORB-245) — React 없는 순수 함수, 시험이 직접 부른다.
// 같은 브라우저는 쿠키를 탭끼리 나눠 쓴다: 새 로그인이 쿠키를 바꾸면 옛 탭의 읽기는 새 사람으로 나가고, 바꾸기는 옛 CSRF 라 서버가 SESSION_CHANGED 로 막는다.
// 그때 옛 신원을 계속 보이지 않게 띠를 띄우고, 새로 고침은 사람이 누른다(적던 값은 지우지 않는다). CSRF 값은 비교만 하고 어디에도 쓰지 않는다.

export const SESSION_CHANGED = "SESSION_CHANGED";

type SessionLike = { person: { id: string; name: string }; csrf: string; bootId?: string };
/** 바뀌었으면 새 사람 이름(같은 사람이 다시 로그인했으면 samePerson), 그대로면 null. */
export type SessionChange = { name: string | null; samePerson: boolean };

export function sessionChangeOf(current: SessionLike | null | undefined, latest: SessionLike | null | undefined): SessionChange | null {
  if (current === null || current === undefined || latest === null || latest === undefined) return null;
  if (latest.person.id !== current.person.id) return { name: latest.person.name, samePerson: false };
  if (latest.csrf !== current.csrf) return { name: latest.person.name, samePerson: true };
  return null;
}

/** 위쪽 띠 글. 이름을 모르면(다시 읽기 실패) 일반 문구. */
export function sessionChangeText(c: SessionChange): string {
  const head = c.name === null ? "다른 탭에서 로그인이 바뀌었어요" : c.samePerson ? `다른 탭에서 ${c.name} 님으로 다시 로그인했어요` : `다른 탭에서 ${c.name} 님으로 로그인했어요`;
  return `${head} — 이 탭은 옛 로그인이라 바꾸는 일이 막혀요. 「새로 고침」을 누르면 새 로그인으로 다시 열려요(적던 글은 먼저 옮겨 두세요).`;
}

/** 띠가 뜬 동안 신원 자리에 보일 글 — 옛 이름·역할을 계속 보이지 않는다. */
export const IDENTITY_CHECK = "확인 필요";

/**
 * 다른 탭에서 로그인이 바뀌었는지 다시 읽어 본다(main.tsx 가 SESSION_CHANGED·창 초점 복귀 때 부른다).
 * 새 세션을 이 탭에 받아들이지 않는다 — 읽은 값으로 판정만 하고 set(띠)만 부른다(새 CSRF 를 쓰지 않음).
 * force: 서버가 SESSION_CHANGED 로 막았으면 다시 읽기가 실패하거나 같아 보여도 띠는 띄운다. 이미 띠가 떠 있으면 아무것도 안 한다.
 */
export type CheckDeps<S extends SessionLike> = { read: () => Promise<S>; current: () => S | null; shown: () => boolean; set: (c: SessionChange) => void };
let checking = false;
export async function checkSessionChange<S extends SessionLike>(force: boolean, d: CheckDeps<S>): Promise<void> {
  if (d.shown() || (checking && !force)) return;
  checking = true;
  try {
    const c = sessionChangeOf(d.current(), await d.read());
    if (c !== null || force) d.set(c ?? { name: null, samePerson: false });
  } catch {
    if (force) d.set({ name: null, samePerson: false }); // 401 은 api.ts 가 로그인 화면으로
  } finally {
    checking = false;
  }
}
