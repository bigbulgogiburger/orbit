# ui/CLAUDE.md — 화면 (React → `web/`)

> 루트 [CLAUDE.md](../CLAUDE.md) 의 공통 규칙·명령 위에 **`ui/` 에만** 해당하는 것을 더한다. 자세한 패턴은 [ui.md](.claude/docs/reference/ui.md), 서버 쪽은 [web-api.md](../.claude/docs/reference/web-api.md).

## Stack
React 19.3 · TypeScript 7 (`moduleResolution: bundler`, `verbatimModuleSyntax`, `noUnused*`) · vite 8 · Tailwind 4 · shadcn 4(`radix-maia`, radix-ui·cmdk·lucide-react) · 글꼴 `pretendard`(번들 안)
- 자체 `package.json`·`package-lock.json`·`node_modules` — 루트와 따로 설치한다. 빌드 결과 `../web/` 만 배포 꾸러미에 든다
- 방향: 콘솔 + 에이전트 피드(사이드바·⌘K·홈 피드·Linear식 목록), 마스코트 "오브"

## 구조
| 경로 | 무엇 |
|------|------|
| `src/main.tsx` | `/api/session` → CSRF 설정 → SSE `/api/events` 하나 → `App` (401 은 로그인 화면) |
| `src/app.tsx` | 사이드바·위 막대·⌘K·만들기 창·`ErrorBoundary`·해시 길 → 페이지 분기 |
| `src/pages/*.tsx` (22) | 홈·승인·프로젝트·저장소·일감·목표·조직·run·하트비트·두뇌·설정·예산·기억·스킬·SI/SM·실행 장소·창구·트래커·관측… |
| `src/components/*.tsx` | 공용(`common.tsx` — `ActionButton`·`PageHeader`·`StateBadge`·`Prose`…)·배포·머지 게이트·출처 판·관측 비밀·두뇌 만들기(`brain-dialog.tsx`) |
| `src/components/ui/` | shadcn 생성 컴포넌트(`npx shadcn add`) |
| `src/hooks/` | `use-api`(읽기 + SSE 다시 읽기)·`use-route`·`use-directory`·`use-mobile` |
| `src/lib/` | `api.ts`(CSRF)·`route.ts`(해시 길)·`store.ts`(작은 저장소)·`decision.ts`(카드 답·효력)·`types.ts`(서버 응답 모양 사본)·`brains.ts`(두뇌 응답 읽기·표시 판정)·`csp-style-singleton.ts` |
| `scripts/stamp.mjs` | `web/.build-stamp` 도장 · `--remember`/`--compare` 재현 확인 |

## Commands
```bash
npm --prefix ui run typecheck     # tsc --noEmit
npm --prefix ui run build         # typecheck + vite build(→ ../web) + stamp — 깨끗한 사본에서
npm --prefix ui run verify        # 다시 빌드해 도장이 같은지
npm test                          # (루트) 화면 시험도 루트 test/ 에 있다
```
- 화면은 `npm run orbit -- up` 데몬이 `web/` 을 내줄 때 본다(vite 설정에 API 프록시 없음)

## Key Rules
- NEVER `web/` 을 손으로 고치지 않는다 — `ui/` 를 고치고 다시 빌드한 `web/` 을 같은 커밋에(`test/web/ui-bundle.test.ts`)
- NEVER 외부 글꼴·CDN·`innerHTML`·`dangerouslySetInnerHTML`·인라인 `<style>`·`data:` 자원을 넣지 않는다 — CSP `default-src 'self'`·Trusted Types `'none'` 이 막는다(`assetsInlineLimit: 0`, `react-style-singleton` 대체)
- NEVER 변경 요청을 `lib/api.ts` 밖에서 보내지 않는다(CSRF 머리) · 서버 권한 검사를 버튼 숨김으로 대신하지 않는다
- NEVER 카드 답을 사람이 본 `seenViewHash` 없이 보내지 않는다(`lib/decision.ts` 의 `*AnswerBody`)
- 비밀 입력은 password 칸, 저장 뒤 비우기, "있음/없음/확인 불가"만 보인다(루트 비밀 규칙의 화면 쪽 방법)
- 서버 글은 `lib/plain.ts` 를 지나 보인다 — `CODE:` 접두는 떼어 작은 표지로, 막힘 코드는 `nextSteps` 다음 길로, 조사는 `ro`·`josa` 로(`(으)로`·`을(를)` 손글 금지, `orb260-tone.test.ts`)
- 두뇌 응답 판정은 `lib/brains.ts` 한 곳에서만 한다 — 두뇌 이름을 박아 두지 말고 `pickableBrains`·`canBlockTools`·`pickBrain` 으로 고른다
- NEVER 서버 소스(`../src`)를 새로 import 하지 않는다 — 지금 허용은 공용 검증기 `src/core/orb-look.ts` 하나(`parseOrbLook` 값 + `OrbLook` 형, 런타임 의존성 없는 순수 함수, 도장 `sourceHash` 에도 포함). 더 필요하면 그 파일처럼 순수·무의존인지 먼저 확인 · 화면 의존성은 이 `package.json` 에만

## 시험
- `ui/` 안에는 시험이 없다. 루트 `test/` 의 19개 파일이 `ui/src/lib` 순수 함수를 import 하거나 소스 글자를 읽는다 → 파일·컴포넌트 이름·문구를 바꾸기 전에 `grep -rl "ui/src" test`
- 실제 화면 확인은 브라우저 UAT(Aside) — 360px·다크는 헤드리스 Edge CDP, 스크린샷의 주소·계정은 가린다

---
Last Updated: 2026-11-09 — 루트 CLAUDE.md·web-api.md·build-config.md 에서 화면 내용을 옮겨 만듦
