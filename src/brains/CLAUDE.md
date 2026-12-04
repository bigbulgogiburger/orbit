# src/brains/CLAUDE.md - AI (두뇌 · 에이전트 실행)

> 루트 [CLAUDE.md](../../CLAUDE.md) · [src/CLAUDE.md](../CLAUDE.md) 위에 **AI 영역에만** 해당하는 것을 더한다. 이 파일이 본문이고, `exec/`·`clarify/`·`skills/`·`memory/`·`delegate/`·`heartbeat/` 의 `CLAUDE.md` 는 한 줄로 이 파일을 불러온다(`@../brains/CLAUDE.md` - 여러 폴더를 읽어도 한 번만 실린다, [ADR-0003](../../docs/adr/0003-ai-claude-md.md)). AI 규칙은 여기 한 곳에만 쓴다.

## 범위
| 폴더 | 무엇 | 문서 |
|------|------|------|
| `brains/` | 두뇌 칸: `claude-code`·`codex`·`orbit`(모델 API 직접), 개발 모드만 `fake` · 로그인 확인 · 읽기 전용 확인 · 활동 신호 · 모델 주소 | [brains](../../.claude/docs/reference/brains.md) |
| `exec/` | 실행 장소 `local`·`ssh`·`docker` 와 격리 판정 · 자식에 넘길 모델 키 방식 | [brains "실행 장소"](../../.claude/docs/reference/brains.md) |
| `clarify/` | 되묻기 대화 - 에이전트 만들기 · 일감 · 기존 이슈 정리 | [clarify](../../.claude/docs/reference/clarify.md) |
| `skills/` | 스킬 꾸러미 · 만들기 대화 · 시험 · 채점 · 자동 요약 | [skills](../../.claude/docs/reference/skills.md) |
| `memory/` | 메모리(FTS · 결정 기억 · 인계 문서) | [architecture "모듈별 메모"](../../.claude/docs/reference/architecture.md) |
| `delegate/` | 위임: 후보 worktree → 두뇌 → 후보 커밋 → 검사 · 리뷰 · 결정 카드, 앞 이슈 블록(#473) | 같은 곳 |
| `heartbeat/` | 틱 · ESTOP · 자동 집기(기다림 · 저장소 미정 건너뜀, `pickup-scope.ts`) · 재시도 | 같은 곳 |
- 두뇌는 모두 `runBrain` 하나로 부른다(위임 · 스킬 · 되묻기 · 모니터링 진단 · `brains/orb-look.ts`). 새 두뇌는 `brains/registry.ts` `registerAdapter` + `brains/index.ts` import 한 줄
- AI 영역 밖에서 두뇌를 쓰는 곳: 러너의 AI 리뷰(`runner/review*.ts`·`agents.ts`) · 모니터링 진단(`registerOpsBrain`, [observe](../../.claude/docs/reference/observe.md)). 그 규칙은 `src/CLAUDE.md` 와 그 문서에 있다
- 입장 검사(`REQUIRED_ADMISSIONS`) · 무인 실행 조건 · 격리 · 공급자 하나짜리 hook · 자식 환경 · MCP · `mustHold` 규칙은 `core/`·`approvals/`·`runner/` 에서도 판정하므로 `src/CLAUDE.md` 에 있다(여기에 다시 적지 않는다)

## 시험
- `test/brains`·`clarify`·`skills`·`memory`·`budget` 은 게이트 조각 s5, `test/delegate`·`heartbeat`·`exec` 은 s3. 파일 하나는 `npx tsx --test --test-reporter=tap test/brains/<파일>.test.ts`
- 진짜 모델 대신 `fake`(`brains/fake.ts`) - 개발 모드(`ORBIT_DEV=1`, `developmentMode(app)`)에서만 고를 수 있다
- 사람에게 보이는 글에서는 「모델」, 코드 · 문서 · DB 이름은 두뇌 그대로(#340)

## Key Rules
두뇌 · 실행 장소 → [brains](../../.claude/docs/reference/brains.md)
- NEVER 모델 주소에 사용자 정보·질의·조각을 받아 저장하거나, 공개 응답에 원래 주소를 싣지 않는다(#412) - 새 입력은 `parseProfile`(거절), 저장된 줄은 `readProfile(…, true)`, 응답은 `publicBrainProfile`. 셋을 섞지 않는다
- CLI 로그인 상태가 "모름"이면 실패로 바꾸지 말고 warn 그대로 - 상한을 줄이거나 다시 해 보기 고리를 넣지 않는다(#377, 바쁜 PC 에서 로그인된 CLI 가 "모름"이 된다)
- 모델 키는 local 이면 vault-key(금고 스냅샷), docker 면 env 방식 `envAllow` + `brainNetwork: bridge`. ssh·docker 에 vault-key 는 거절한다

되묻기 대화 → [clarify](../../.claude/docs/reference/clarify.md)
- NEVER 초안에 권한·autoPickup·autoStart·heartbeatSec·brain·reviewBrain·reportsTo 키를 더하지 않는다 - 모르는 키는 형식 오류 → 대체 초안. 화면은 스위치를 늘 꺼진 채로 시작한다
- NEVER `clarify/` 에서 `createAgent`·`createWork`·`beginDelegate`·`updateWork` 를 import 하지 않는다 - 만들기·맡기기·반영은 웹 API 층(`src/web/api/clarify.ts`)만
- NEVER 감사(`clarify.start|turn|draft|result|close|saved|apply`)에 사람·두뇌 원문을 넣지 않는다 - id·목적·턴 번호·결과·run id·사람만(웹 API 층의 `saved`·`apply` 도)
- 되묻기 두뇌는 `claude-code`·`codex`(바꿀 수 없게 띄움, ORB-219)와 개발 모드 `fake` 만 - `orbit` 이나 고를 두뇌가 없으면 HOLD `NO_TOOL_GUARANTEE`
- 글 검사는 `clarify/format.ts`·`skills/draft-format.ts`·`observe/template-draft-format.ts` 셋이 같은 규칙의 자기 복사본이다(기능 모듈끼리 import 금지) - 하나를 바꾸면 셋을 같이 본다

스킬 → [skills](../../.claude/docs/reference/skills.md)
- NEVER 스킬 꾸러미의 파일을 실행하거나 scripts·assets 본문을 두뇌에 넣지 않는다 · 적용 직전 해시 재확인으로 사람이 본 바이트만 켠다
- NEVER 주입되는 파일(skill·reference)이나 실행 코드 이름을 카드에서 "외 N개"로 숨기지 않는다(ORB-138) · `allowed-tools` 를 권한으로 해석하지 않는다(글로 보관만)
- NEVER 채점 통과를 승인으로 치지 않는다 - 카드 적용만 active. 채점 결과가 없으면 0점도 통과도 아닌 `held`(분모에서 뺀다)

위임 · 하트비트 · 메모리 → [architecture "모듈별 메모"](../../.claude/docs/reference/architecture.md)
- NEVER 위임 작업공간을 `git worktree remove --force` 로 지우지 않는다 - Windows 에서 안의 junction 을 따라가 바깥을 지웠다. fs 로 먼저 지우고(링크 안 따라감) `worktree prune`. 후보 worktree 는 저장소 밖 `<ORBIT_HOME>/worktrees/<run>`(`.git` 안이면 Claude Code 가 쓰기를 거절)
- 앞 이슈 블록(`## 앞 이슈에서 바뀐 것`, #473)은 done 인 앞 이슈만, 「자료」 울타리 안에, 모델 요약은 "요약:" 머리 그대로 - 모으다 실패하면 블록 없이 간다(기다림 확인은 시작 때 끝났다)
- 위임 진행 단계(brain·check·review·card)는 실제 근거(답 검사 · 리뷰 자식 시작)가 있을 때만 적는다(#375)
- NEVER 모르는 종료를 성공·실패로 세지 않는다 - 후보 성공만 실패 횟수를 지우고 모르는 종료는 결정 카드로 멈춘다. 막힘 카드의 옛 답은 다시 쓰지 않는다(#67). 기다림(`waiting_on`·`repo_unset`, #471·#469)과 사람이 멈춘 이슈(`stopped_by_person`, #522 - 사람이 다시 위임할 때까지 자동으로 집지 않는다)는 실패로 세지 않는다
- NEVER 색인이 낡은(stale) 동안 결정 기억을 두뇌 입력에 넣지 않는다 - 빼고 이유를 자료 블록에 남긴다(#73)

---
Last Updated: 2026-11-28 - 새로 만듦(ADR-0003, AI 를 넷째 CLAUDE.md 로) → [변경 기록](../../.claude/docs/CHANGELOG.md)
