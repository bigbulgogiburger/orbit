# ADR-003: AI 영역을 넷째 CLAUDE.md(`src/brains/`)로 나누고 다른 AI 폴더는 `@` 한 줄로 불러온다

> Status: Accepted
> Date: 2026-11-28
> Scope: cross-cutting (루트 · sub-src · sub-ai)

## AI 로 친 폴더 (바로잡기 쉬운 한 줄)
`src/brains` · `src/exec` · `src/clarify` · `src/skills` · `src/memory` · `src/delegate` · `src/heartbeat`. `src/budget` 과 러너의 AI 리뷰(`src/runner/review*.ts`·`agents.ts`)는 넣지 않았다.

## Context
- 사용자가 `/organize-claude-md full nested be/fe/ai` 로 BE · FE · AI 세 하위를 지시했다. [ADR-001](0001-nested-claude-md.md) 은 BE(`src/`)·FE(`ui/`) 둘만 나눴다
- AI 코드는 한 폴더가 아니라 `src/` 아래 일곱 폴더에 흩어져 있다. 코드를 `src/ai/` 로 옮기는 것은 문서 정리의 범위가 아니다
- 하위 CLAUDE.md 는 그 폴더 파일을 읽을 때만 붙는다. 그래서 한 파일로는 일곱 폴더를 덮을 수 없다

## Decision
1. **본문은 `src/brains/CLAUDE.md` 하나**: 두뇌 칸이 AI 의 중심이고 `brains.md` 가 실행 장소까지 다룬다. 나머지 여섯 폴더의 `CLAUDE.md` 는 제목 한 줄과 `@../brains/CLAUDE.md` 한 줄만 둔다
2. **한 번만 실린다는 것을 확인했다**(2026-11-28, 이 PC 의 Claude Code): 하위 CLAUDE.md 안의 `@` 불러오기는 펼쳐지고, 같은 파일은 다시 싣지 않는다 - 본체 폴더 먼저 · 얇은 폴더 먼저 두 순서 모두. 공유 파일을 두 폴더가 불러올 때도 한 번
3. **AI 로 치는 기준**: 그 폴더에서 판정하는 규칙이 AI 파일에 하나 이상 있을 때. 판정 코드가 AI 폴더 밖(`core/`·`approvals/`·`runner/`·`observe/`)에도 있는 규칙(입장 검사 `REQUIRED_ADMISSIONS`, 무인 실행, 격리, 공급자 하나짜리 hook, MCP 끄기, `mustHold`, 자료 울타리, 순서)은 `src/CLAUDE.md` 에 둔다 - AI 파일에만 두면 밖의 파일을 고칠 때 안 실린다. AI 폴더는 `src/` 아래라 `src/CLAUDE.md` 도 늘 함께 실린다
4. **참조 문서는 그대로 루트** `.claude/docs/reference/`(ADR-001 결정 3 유지 - 이슈 가이드 여러 개가 이 경로를 링크한다). 루트 문서 표에서 brains · clarify · skills 를 (AI) 로 표시만 한다
5. **변경 기록은 `.claude/docs/CHANGELOG.md` 한 장**: 스킬 기본은 "CLAUDE.md 옆 CHANGELOG" 지만, 저장소 루트의 `CHANGELOG.md` 는 제품 릴리스 노트로 읽히고 하위마다 한 장씩이면 넷이 된다. 항목마다 범위(루트 · src · AI · ui)를 적는다

## Consequences
- 좋은 점: BE 만 고치는 세션에 AI 전용 규칙(스킬 · 되묻기 · 위임 작업공간 · 메모리)이 실리지 않는다. AI 폴더를 고치면 루트 + `src/CLAUDE.md` + AI 파일이 실린다
- 대가: 얇은 파일 여섯 장. 새 AI 폴더를 만들면 같은 두 줄짜리 `CLAUDE.md` 를 둔다. 폴더를 AI 에서 빼거나 넣을 때는 이 ADR 위 한 줄과 루트 Sub-Projects 표를 같이 고친다
- `src/**/CLAUDE.md` 는 `.ts` 가 아니라 `tsc` · 배포 꾸러미 · `egress.test.ts`·`orb340-terms` 스캔에 들어가지 않는다(ADR-001 과 같음)

## Alternatives Considered
- **코드를 `src/ai/` 로 옮김**: import 경로 수백 곳 · 시험 · 문서가 흔들린다, 문서 정리에서 할 일이 아님 → 기각
- **AI 폴더마다 규칙을 따로 적음**: 같은 규칙이 일곱 곳 → 하나만 고쳐지는 어긋남 → 기각
- **공유 파일을 CLAUDE.md 가 아닌 이름으로**(예: `src/ai-rules.md`) **두고 일곱 폴더 모두 얇게**: 동작은 같지만 "AI CLAUDE.md" 가 어디인지 덜 분명하다 → 본체를 `brains/` 에 둠
- **참조 문서를 `src/.claude/docs/reference/` 로 옮김(패턴 A)**: ADR-001 에서 기각한 그대로

## Related
- [ADR-001](0001-nested-claude-md.md) · 루트 [CLAUDE.md](../../CLAUDE.md) · [src/CLAUDE.md](../../src/CLAUDE.md) · [src/brains/CLAUDE.md](../../src/brains/CLAUDE.md) · [ui/CLAUDE.md](../../ui/CLAUDE.md)
- [변경 기록](../../.claude/docs/CHANGELOG.md)
