// 홈 피드 오브 움직임 상한(ORB-266 S024) - 카드마다 '사람을 기다려요' 오브가 붙어 160개가 쉬지 않고 돌던 것.
// 움직이는 오브는 위에서부터 몇 개만, 같은 에이전트가 이어지면 첫 카드만 표정을 짓고 나머지는 가만히 둔다.
// React 없는 순수 함수(시험이 직접 import). prefers-reduced-motion 이면 CSS 가 모두 멈춘다(index.css).

/** 한 화면에서 동시에 움직이는 피드 오브 수 상한. */
export const FEED_MOTION_MAX = 3;

/** 카드 작성자 키(에이전트 id · 시스템은 "system") 목록 → 카드마다 움직여도 되는지. */
export function feedMotion(authors: readonly string[], max: number = FEED_MOTION_MAX): boolean[] {
  let moving = 0;
  return authors.map((a, i) => {
    if (i > 0 && authors[i - 1] === a) return false;
    if (moving >= max) return false;
    moving += 1;
    return true;
  });
}

/** 바로 앞 카드와 같은 작성자인지 - 이어지는 카드는 표정 없이(쉬는 얼굴) 그린다. */
export const repeatsAuthor = (authors: readonly string[], i: number): boolean => i > 0 && authors[i - 1] === authors[i];
