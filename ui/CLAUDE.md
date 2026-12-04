# ui/CLAUDE.md - 화면 (React → `web/`)

> 루트 [CLAUDE.md](../CLAUDE.md) 의 공통 규칙·명령 위에 **`ui/` 에만** 해당하는 것을 더한다. 자세한 패턴은 [ui.md](.claude/docs/reference/ui.md), 화면 말·틀 규칙은 [ui-copy.md](.claude/docs/reference/ui-copy.md), 서버 쪽은 [web-api.md](../.claude/docs/reference/web-api.md).

## Stack
React 19.3 · TypeScript 7 (`moduleResolution: bundler`, `verbatimModuleSyntax`, `noUnused*`) · vite 8 · Tailwind 4 · shadcn 4(`radix-maia`, radix-ui·cmdk·lucide-react) · 글꼴 `pretendard`(번들 안)
- 자체 `package.json`·`package-lock.json`·`node_modules` - 루트와 따로 설치한다. 빌드 결과 `../web/` 만 배포 꾸러미에 든다
- 방향: 콘솔 + 에이전트 피드(사이드바·⌘K·홈 피드·Linear식 목록), 마스코트 "오브"

## 구조
| 경로 | 무엇 |
|------|------|
| `src/main.tsx` | `/api/session` → CSRF 설정 → SSE `/api/events` 하나 → `App` (401 은 로그인 화면) |
| `src/app.tsx` | 사이드바·위 막대·⌘K·만들기 창·`ErrorBoundary`·해시 길 → 페이지 분기 |
| `src/pages/*.tsx` (25) | 홈·승인·프로젝트·저장소·이슈(`work`)·목표·조직·run·하트비트·모델(`brains`)·설정·예산·메모리·스킬·SI/SM·실행 환경(`exec`·`exec-add`)·창구·트래커·모니터링(`observe`·`observe-wizard`·`observe-cloud-add`·`observe-template`)·로그인… |
| `src/components/*.tsx` | 공용(`common.tsx` - `ActionButton`·`PageHeader`·`StateBadge`·`Prose`…)·한 번에 끝나는 결정(`one-act.tsx`)·연결 마법사(`connect-wizard.tsx`)·활동(`live-band`·`live-strip`·`activity-stream`·`run-line`)·배포·merge 게이트·출처 판·모니터링 비밀·모델 만들기(`brain-dialog.tsx`)·이슈 기다림 표지(`work-wait.tsx`) |
| `src/components/ui/` | shadcn 생성 컴포넌트(`npx shadcn add`) |
| `src/hooks/` (7) | `use-api`(공용 읽기 + SSE 다시 읽기)·`use-activity`·`use-directory`·`use-route`·`use-permit`·`use-hash-close`·`use-mobile` |
| `src/lib/` (61) | 역할별 묶음은 [ui.md "lib 묶음"](.claude/docs/reference/ui.md). 꼭 알 것: `api.ts`(CSRF)·`store.ts`·`route.ts`(해시 길)·`decision.ts`(카드 답·효력)·`one-act.ts`·`plain.ts`(서버 글 읽기)·`types.ts`(서버 응답 모양 사본)·`brains.ts`(모델 응답 판정)·`work-links.ts`(이슈 저장소·먼저·메모·하위 이슈, #469~#473)·`csp-style-singleton.ts` |
| `scripts/stamp.mjs` | `web/.build-stamp` 도장 · `--remember`/`--compare` 재현 확인 · `public/` 밖의 `.md` 는 해시하지 않는다(#443, ADR-0002 - 전제인 `index.css` 의 `@source not "../**/*.md";` 를 지우지 않는다) |

## Commands
```bash
npm --prefix ui run typecheck     # tsc --noEmit
npm --prefix ui run build         # typecheck + vite build(→ ../web) + stamp - 깨끗한 사본에서
npm --prefix ui run verify        # 다시 빌드해 도장이 같은지
npm run test:s4                   # (루트) 화면 시험 조각 - 화면 이슈는 이 조각 통째
```
- 화면은 `npm run orbit -- up` 데몬이 `web/` 을 내줄 때 본다(vite 설정에 API 프록시 없음)
- 이 파일·참조 문서처럼 `.md` 만 고치면 다시 빌드하지 않는다(도장 밖)

## Key Rules
- NEVER `web/` 을 손으로 고치지 않는다 - `ui/` 를 고치고 다시 빌드한 `web/` 을 같은 커밋에(`test/web/ui-bundle.test.ts`)
- NEVER 외부 글꼴·CDN·`innerHTML`·`dangerouslySetInnerHTML`·인라인 `<style>`·`data:` 자원을 넣지 않는다 - CSP `default-src 'self'`·Trusted Types `'none'` 이 막는다(`assetsInlineLimit: 0`, `react-style-singleton` 대체)
- NEVER 변경 요청을 `lib/api.ts` 밖에서 보내지 않는다(CSRF 머리) · 서버 권한 검사를 버튼 숨김으로 대신하지 않는다
- NEVER 카드 답을 사람이 본 `seenViewHash` 없이 보내지 않는다(`lib/decision.ts` 의 `*AnswerBody`) · 배포 카드는 사람에게 보인 commit 을 고정해 보내고, 다시 읽은 값이 다르면 말없이 갈아 끼우지 않고 멈춘다(#434)
- 비밀 입력은 password 칸, 저장 뒤 비우기, "있음/없음/확인 불가"만 보인다(루트 비밀 규칙의 화면 쪽 방법) · 토큰을 확인 못 한 배포 대상은 규칙 값을 그리지 않는다(`parametersHidden`, #435)
- 서버 글은 `lib/plain.ts` 를 지나 보인다 - `CODE:` 접두는 떼어 작은 표지로, 막힘 코드는 `nextSteps` 다음 길로, 조사는 `ro`·`josa` 로(`(으)로`·`을(를)` 손글 금지, `orb260-tone.test.ts`). 금지 낱말·말투 시험은 [ui-copy.md](.claude/docs/reference/ui-copy.md)
- 모델 응답 판정은 `lib/brains.ts` 한 곳에서만 한다 - 모델 이름을 박아 두지 말고 `pickableBrains`·`canBlockTools`·`pickBrain` 으로 고른다
- NEVER 서버 소스(`../src`) 값 import 를 새로 늘리지 않는다 - 지금 값으로는 import 없는 순수 파일 넷(`src/core/orb-look.ts`·`src/brains/address.ts`·`src/brains/pricing.ts`·`src/deploy/parameter-secrets.ts`), 형만 `src/deploy/types.ts`·`src/deploy/store.ts`. 늘려야 하면 순수·무의존인지 보고 `stamp.mjs` `sourceHash`·`ui-bundle.test.ts` 의 공용 파일 목록에도 넣는다 · 화면 의존성은 이 `package.json` 에만

## 시험
- `ui/` 안에는 시험이 없다. 루트 `test/` 의 파일 220여 개(`grep -rl "ui/src" test` 로 센다)가 `ui/src/lib` 순수 함수를 import 하거나, 소스 글자를 읽거나, esbuild + node:vm 하네스(`test/helpers/`, [testing.md](../.claude/docs/reference/testing.md))로 그린다 → 파일·컴포넌트 이름·문구를 바꾸기 전에 그 grep 부터
- 실제 화면 확인은 브라우저 UAT(Aside) - 1920·1280·768·360 과 다크, 360px·다크는 헤드리스 Edge CDP, 스크린샷의 주소·계정은 가린다

---
Last Updated: 2026-11-30 - 좁은 폭 줄바꿈(#488 · #498) · `waitTitle`(#499) 을 참조 문서에 → [변경 기록](../.claude/docs/CHANGELOG.md)
