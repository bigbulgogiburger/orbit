# ADR-001: CLAUDE.md 를 루트·`src/`(BE)·`ui/`(FE) 셋으로 나누고 문서는 하이브리드로 둔다

> Status: Accepted
> Date: 2026-11-09
> Scope: cross-cutting (루트 · sub-src · sub-ui)
> 2026-11-28 덧붙임: [ADR-003](0003-ai-claude-md.md) 으로 AI(`src/brains/CLAUDE.md`)를 넷째로 더했다. 아래 결정 3(문서는 루트)은 그대로다

## Context
- 루트 `CLAUDE.md` 가 122줄로 단일 프로젝트 상한(120)을 넘었고, Key Rules 22줄 중 대부분이 `src/` 전용 규칙이었다. 화면(`ui/`)만 고치는 세션에도 계약·러너·두뇌 금지 규칙이 전부 실렸다
- `ui/` 는 자기 `package.json`·`package-lock.json`·`tsconfig.json` 을 가진 다른 스택(React 19 · vite · Tailwind · shadcn)이다. 백엔드는 루트 `package.json`(런타임 의존성 0)이다
- 화면 설명은 `web-api.md`·`build-config.md` 에, 배포(ORB-168) 설명은 `architecture`·`observe`·`secrets`·`testing`·`web-api` 다섯 곳에 흩어져 있었다
- 사용자가 `/organize-claude-md full nested fe/be` 로 BE·FE 분리를 지시했다

## Decision
1. **CLAUDE.md 셋**: 루트(공통 규칙·명령·Git·환경·스킬·전체 문서 목록·하위 인덱스) · `src/CLAUDE.md`(BE 스택·층·BE 전용 NEVER) · `ui/CLAUDE.md`(FE 스택·구조·명령·FE 전용 NEVER·화면 시험 위치)
2. **규칙은 한곳에만**: BE·FE 가 함께 따르는 것(HOLD fail-closed·적용된 답만 효력·비밀 값 비노출·결정 문서·경계표·시험 약화 금지)은 루트, 나머지는 하위로. 같은 NEVER 를 두 곳에 적지 않는다
3. **문서 위치는 패턴 C(하이브리드)**: BE 문서는 기존 루트 `.claude/docs/reference/` 그대로(루트 `package.json` 이 곧 BE 이고, 이슈 가이드 `docs/ORB-*-dev-guide.md` 여러 개가 이 경로를 링크한다). 화면 전용 문서만 `ui/.claude/docs/reference/ui.md` 로 새로 둔다
4. **새 BE 문서 `deploy.md`**: 다섯 곳의 배포 절을 원문 그대로 옮기고, 원래 자리에는 한 줄 링크만 남긴다
5. **문서 목록은 루트에 전부**: 루트는 늘 실리므로 BE·FE 문서까지 한 표에 둔다. 하위 CLAUDE.md 는 목록을 다시 적지 않고 규칙 옆에 링크만 단다
6. 세션은 늘 루트에서 시작한다. 시험·게이트는 루트 `test/`·`npm test` 하나다(화면 시험도 루트에 있다)

## Consequences
- 좋은 점: 루트 112줄, 하위 61·44줄. 화면 세션에는 BE 금지 규칙이 실리지 않는다(`src/` 파일을 읽을 때만 `src/CLAUDE.md` 가 붙음). 배포를 고칠 때 문서 하나만 본다
- 대가: `ui/CLAUDE.md` 는 화면 도장 `sourceHash` 에 들어간다(`ui/scripts/stamp.mjs` 는 `.` 으로 시작하지 않는 `ui/` 파일을 모두 해시) → **이 파일을 고치면 `npm --prefix ui run build` 로 `web/.build-stamp` 를 다시 만든다**. `ui/.claude/` 는 해시에서 빠진다 (2026-11-26 [ADR-002](0002-ui-stamp-excludes-md.md) 로 바뀜: `.md` 는 해시하지 않는다)
- 대가: `test/` 아래 파일만 고칠 때는 하위 CLAUDE.md 가 자동으로 붙지 않는다 → 루트 Sub-Projects 절이 "먼저 읽어라"를 적는다
- `src/CLAUDE.md` 는 `.ts` 가 아니라 `tsc`·배포 꾸러미(`dist/`)·`egress.test.ts` 스캔에 들어가지 않는다

## Alternatives Considered
- **BE 문서를 `src/.claude/docs/reference/` 로 옮김(패턴 A)**: 이슈 가이드 10여 개의 링크가 깨지고, 루트 `package.json`·`test/`·`bin/` 이 BE 인데 문서만 `src/` 아래로 가는 어긋남 → 기각
- **문서 전부 루트(패턴 B)**: 화면 문서가 BE 문서 사이에 섞여 FE 세션의 지연 로딩 이점이 없음 → 화면 문서만 분리
- **단일 CLAUDE.md 유지 + 줄 줄이기**: 사용자 지시(nested fe/be)와 다름

## Related
- 루트 [CLAUDE.md](../../CLAUDE.md) · [src/CLAUDE.md](../../src/CLAUDE.md) · [ui/CLAUDE.md](../../ui/CLAUDE.md)
- [deploy.md](../../.claude/docs/reference/deploy.md) · [ui.md](../../ui/.claude/docs/reference/ui.md)
