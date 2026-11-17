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
  return `${head} - 이 탭은 옛 로그인이라 바꾸는 일이 막혀요. 「새로 고침」을 누르면 새 로그인으로 다시 열려요(적던 글은 먼저 옮겨 두세요).`;
}

/** 띠가 뜬 동안 꺼진 단추·막힌 요청의 이유(묶음 1 — 옛 탭에서는 바꾸는 일을 화면도 모두 막는다). */
export const SESSION_CHANGED_REASON = "다른 탭에서 로그인이 바뀌었어요 - 새로 고침해 주세요";

/**
 * 내 프로젝트 역할은 **이 탭의 사람 것일 때만** 받는다(묶음 1) — 서버가 응답에 주인(rolesFor)을 싣는다.
 * 같은 브라우저의 다른 탭이 다시 로그인하면 이 탭의 읽기는 새 쿠키(새 사람)로 나간다. 그 응답은 주인이 달라 버리고 이전 값을 그대로 쓴다 —
 * 띠가 뜨기 전이든 뒤든(응답 순서에 기대지 않음) 옛 사람 + 새 역할이 섞이지 않고, 권한 판단이 갑자기 바뀌어 열린 창의 적던 값이 사라지지도 않는다.
 * foreign: 주인이 다른 응답을 받았다 — 로그인이 바뀐 신호이니 세션을 다시 확인한다. 주인을 모르는 응답(옛 서버)도 받지 않는다(fail-closed).
 */
export function rolesForMe<T>(me: string | null, resp: { rolesFor?: unknown; myRoles?: T } | undefined, held: { current: T | null }): { roles: T | null; foreign: boolean } {
  if (resp === undefined) return { roles: held.current, foreign: false };
  if (me !== null && resp.rolesFor === me && resp.myRoles !== undefined) {
    held.current = resp.myRoles;
    return { roles: held.current, foreign: false };
  }
  return { roles: held.current, foreign: me !== null && typeof resp.rolesFor === "string" && resp.rolesFor !== me };
}

/**
 * 이 응답이 다른 사람 기준으로 만들어졌는가(ORB-276) — reader 는 서버가 실은 X-Orbit-Person(사람 id 를 encodeURIComponent).
 * 이 탭 사람을 아직 모르면(첫 세션 읽기 전) 판단하지 않는다. 머리말이 없는 응답은 로그인 확인 전에 끝난 응답(401·종료 중)이라 판단하지 않는다.
 */
export function foreignReader(me: string | null, reader: string | null): boolean {
  return me !== null && reader !== null && reader !== encodeURIComponent(me);
}

/**
 * 다른 사람 응답을 받은 그 자리에서 띠를 먼저 띄운다(ORB-276) — 결과보다 띠가 먼저라 읽기 훅이 결과를 넣지 않는다.
 * 이름은 아직 몰라 일반 문구로 띄우고, 세션을 다시 읽어 알게 되면 이름을 채운다. 이미 띠가 떠 있으면 그대로. 새 세션은 받아들이지 않는다.
 */
export function showForeignReader<S extends SessionLike>(d: CheckDeps<S>): void {
  if (d.shown()) return;
  d.set({ name: null, samePerson: false });
  void d.read().then(
    (latest) => {
      const c = sessionChangeOf(d.current(), latest);
      if (c !== null) d.set(c);
    },
    () => {},
  );
}

/** 옛 탭에서 이 폼 제출을 막을까 — 띠가 떴고, 읽기만 하는 찾기 폼(role="search")이 아니면 막는다. */
export function submitBlocked(changed: boolean, target: unknown): boolean {
  if (!changed) return false;
  const form = target as { matches?: (sel: string) => boolean } | null;
  return !(form !== null && typeof form === "object" && typeof form.matches === "function" && form.matches('[role="search"]'));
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
