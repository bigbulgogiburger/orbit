# CLAUDE.md

## Project Overview
Node.js 22.13+ + TypeScript 7 (ESM, 런타임 의존성 0) — **Orbit**(가칭): 확인된 범위와 빈틈이 붙은 결정·확인만 사람에게 오게 하는 개발자·팀용 제품. 지금은 0a-2 단계로, git 객체(commit·tree) 중심 **계약 v0**(`src/contract/`)와, 그 위에서 확정한 tree 를 직접 검사해 영수증을 남기는 **검사 러너·CLI**(`src/runner/`·`src/cli/`, ORB-3)와 **읽기 전용 로컬 AI 리뷰**(ORB-13)와 **결정 카드·접수/적용 상태기계**(ORB-6)가 있다. 그 위에 v0.6 **제어면**(ORB-27 뼈대: 데몬·sqlite·127.0.0.1 웹·조직·두뇌 칸·승인 카드)과 3단(하트비트·예산·위임·기억/스킬·로컬 머지 게이트·SI/SM), 4단(실행 장소·알림 창구·외부 트래커·두뇌 hermes·orbit)이 얹힌다 — `.claude/docs/reference/architecture.md`, 현행 명세는 `docs/planning/spec-v0.6.md`. 호스트(GitHub·구버전 GitLab·git만·폐쇄망)에 의존하지 않는 것이 핵심 제약(합의안 v0.5).
- **응답은 한국어로, 쉬운 말(ELI5)로** — 용어는 괄호로 한 번만
- 비공개 repo `bigbulgogiburger/orbit`, 트래커 GitHub Issues(접두사 `ORB`), 에픽 ORB-25

## Architecture
```mermaid
graph TD
  subgraph Contract["src/contract — 계약 v0 (순수 함수)"]
    T[types.ts<br/>양식·이름표 5종·HoldReason]
    A[adapter.ts<br/>호스트 전용 칸]
    AV[adapter-validate.ts<br/>호스트 칸 규칙 표]
    V[validate.ts<br/>parse* · ContractError]
    F[freshness.ts<br/>observeHead · freshnessOf · sameRepo]
    J[judge.ts<br/>judgeEvidence · judgeMergeGate]
  end
  A --> T
  T --> V
  AV --> V
  T --> F --> J
  subgraph Runner["src/runner·src/cli — 검사 러너 (ORB-3)"]
    RC[check.ts<br/>임시 worktree 검사·영수증]
    RP[policy.ts · tap.ts · secrets.ts]
    RS[store.ts · status.ts]
    RV[review.ts · agents.ts<br/>AI 리뷰(저장소 안 줌)]
    RD[decisions.ts · card.ts<br/>결정 카드·접수/적용]
  end
  RC --> RP
  RS --> J
  RV --> RS
  RD --> RS
  RD --> J
  subgraph Plane["v0.6 제어면 — 끼우는 지점(src/core/hooks.ts)에 등록"]
    P1[core·org·brains·approvals·notify·web·daemon<br/>ORB-27 뼈대]
    P2[heartbeat·budget·delegate<br/>memory·skills·sism]
    P5[merge<br/>로컬 머지 게이트 ORB-15]
    P3[exec·gateway·tracker<br/>실행 장소·알림 창구·트래커 ORB-32·33]
  end
  P2 --> P1
  P5 --> P1
  P3 --> P1
  RD -.적용된 답만.-> P5
  J -.판정.-> P5
```

| 영역 | 경로 | 용도 |
|------|------|------|
| 계약 코드 | `src/contract/` | 양식·검사기·유효기간·도장 판정 |
| 테스트 | `test/contract/` | 불변식·유효기간·검사기·호스트 중립·예제·반례 |
| 공개 경계표 | `docs/data-boundary/` | 누가 보고·어디에 남고·열쇠는 누가 갖는지(ORB-9). 공개 repo 로 나가는 파일 — 고치면 새 태그·sha256 로 다시 고정 |
| 경계표 테스트 | `test/docs/` | 표 모양·칸별 근거·금지어 린트(통과 + 망가뜨린 사본 `reject:`) |
| 검사 러너 | `src/runner/` | 승인 repo·정책(고정본 > base)·임시 worktree 검사·TAP 해석·영수증 저장·상태 판정·비밀 가리기(ORB-3), 에이전트 프로파일·AI 리뷰 실행·기록·상태(ORB-13), 결정 카드 발급·답 접수·적용·만료(ORB-6) |
| CLI | `src/cli/`, `bin/orbit.mjs` | `orbit repo·policy·check·review·card` 명령, 종료 코드 0·1·2·64 · v0.6 `orbit up·down·status·doctor·heartbeat·budget·delegate·memory·skill·merge·sm·exec·channel·tracker·change` |
| v0.6 제어면 | `src/core·org·brains·approvals·notify·web·daemon` + `src/heartbeat·budget·delegate·memory·skills·merge·sism` + `src/exec·gateway·tracker·observe` | 데몬·로컬 웹 API·조직도·두뇌 칸·승인 카드(적용만 효력)·하트비트·예산·위임·기억·스킬·머지 게이트·SI/SM·실행 장소(local·ssh·docker)·알림 창구(telegram·slack·webhook)·외부 트래커(GitHub Issues·GitLab·Jira)·서버 관측(ssh·CloudWatch 로그 → 일감·진단·카드로만 바꾸기, D-028) — 모듈은 서로 import 하지 않고 hooks 에 등록 |
| 화면 | `ui/`(React + shadcn 소스) → `web/`(빌드 결과·`.build-stamp`) | 콘솔 + 에이전트 피드. 화면을 고치면 `npm --prefix ui run build` |
| 정책 | `.orbit/policy.json` | Orbit 자신의 검사 규칙표(typecheck → test, TAP) |
| 러너 테스트 | `test/runner/` | 임시 git 저장소에서 E1·E2·낯선 파일·정책 변경·시간 초과·비밀 시험 |
| 명세 | `docs/planning/spec-v0.6.md` | 현행 기획(담당 에이전트·두뇌 칸, 구현 표시 [뼈대]/[ORB-n]) — 합의안 v0.5(`docs/planning/debate/consensus-v0.5.md`, 호스트·네트워크 독립 MVP)를 이어받음 |
| 결정 | `docs/planning/decisions.md` | D-001~D-027 (원본, 사용자 승인으로만 변경) |
| 역분석 | `docs/research/hermes-paperclip/` | Hermes Agent·Paperclip 정적 역분석 보고서·비판 심사(critic) |
| 이슈 가이드 | `docs/ORB-<n>-dev-guide.md` | caseworker plan 산출물 |

## Commands
```bash
npm run typecheck                                   # tsc (noEmit)
npm test                                            # tsx --test --test-concurrency=4 "test/**/*.test.ts"
npx tsx --test --test-reporter=tap test/contract/invariants.test.ts   # 파일 하나
npm run orbit -- check run                          # 승인한 repo 의 확정 tree 를 직접 검사(ORB-3), 먼저 orbit repo add
npm run orbit -- review run --agent codex           # 고정 diff 를 AI 에게 읽기만 시킴(ORB-13). 지적 없음은 승인이 아니다
npm run orbit -- card issue                         # 결정 카드 발급(ORB-6). card answer <approve|reject|hold> 는 터미널에서 사람이, card apply 는 최신성 다시 확인
npm run orbit -- up                                 # v0.6 데몬 + 127.0.0.1 웹(로그인 링크는 터미널에만)
npm run orbit -- doctor                             # 이 PC 준비 상태 + 바깥으로 보낼 수 있는 곳 · 텔레메트리 없음(ORB-17)
npm --prefix ui run build                           # 화면 소스(ui/) → web/ 다시 만들기, verify 는 재현 확인
```

## Key Rules
- NEVER 핵심 계약 파일(`types.ts`·`validate.ts`·`freshness.ts`·`judge.ts`)에 호스트 단어(PR·check run·reaction·MR 등)를 쓰지 않는다 — `adapter.ts`·`adapter-validate.ts` 에만. `host-neutral.test.ts` 가 막는다
- NEVER 판정 기본값 `"HOLD"` 를 바꾸거나 `"unknown"` 을 PASS 로 가는 길을 만들지 않는다 — fail-closed. D7 위반 주입 프로브가 `judge.ts` 의 `"HOLD"` 글자를 찾는다
- NEVER 런타임 의존성·클래스·enum 을 계약에 넣지 않는다 — 타입은 별칭·리터럴 유니온·평범한 객체만(나중 JSON Schema 전환). 예외는 `ContractError`
- NEVER `docs/planning/decisions.md` 를 사용자 승인 없이 고치지 않는다 — 바뀌면 항목 머리에 "YYYY-MM-DD 변경" 으로 덧붙이고 원문은 남긴다
- NEVER `docs/data-boundary/boundary-table.md` 에 회사·고객·장비명·내 PC 실측값을 쓰지 않는다 — 공개 repo 로 나가는 파일이고, `test/docs/boundary-table.test.ts` 가 막은 뒤에도 공개 전에 사람이 전문을 읽는다
- NEVER 검사 정책을 head 에서 읽지 않는다(base 커밋·사용자 고정본만) · 검사 자식 프로세스에 토큰류 환경변수를 넘기지 않는다 · 종료 코드 0 만으로 통과로 치지 않는다 — `.claude/docs/reference/runner.md`
- NEVER AI 리뷰 에이전트에게 저장소·토큰을 주지 않고 그 출력을 실행하지 않는다, 읽지 못한 답을 "지적 없음"으로 보지 않는다 — `.claude/docs/reference/runner.md`
- NEVER 결정 카드 답을 접수만으로 승인으로 치지 않는다(머지 게이트 입력은 적용된 답만 — `loadEffectiveDecisionEvents`), 비대화형 CLI 가 신원 확인됨으로 접수하게 하지 않는다, 답 파일을 덮어쓰지 않는다 — `.claude/docs/reference/runner.md`
- NEVER 변경 API 를 "viewer 아님" 만으로 통과시키지 않는다 — 프로젝트에 묶인 일은 `canApprove`, 프로젝트 설정·자동 실행 켜기는 `canManageProject`, 이 PC 전체 설정은 전체 owner(`test/web/authz.test.ts`). 승인 카드·머지 게이트의 효력은 **적용된** 카드 답만이고, 사람 검토 기록·AI "지적 없음"은 승인이 아니다
- NEVER 예산 미설정·가격 모름·무인 실행 조건 없음·ESTOP 을 통과로 보지 않는다 — 입장 검사(`src/core/hooks.ts` `REQUIRED_ADMISSIONS`)가 하나라도 없거나 모르면 막힌다
- NEVER 확인 못 한 실행 장소를 격리로 치지 않는다 — docker 는 넘기기 전·끝난 뒤 `.git` 울타리(`src/exec/seal.ts`)가 깨지면 결과를 믿지 않고, ssh·local 은 무인 실행을 열지 않는다. 두뇌 인자에 승인 우회 플래그(hermes `--yolo` 등)를 붙이지 않는다
- NEVER 알림 창구·트래커의 비밀 값을 DB·감사·오류·화면에 남기지 않는다 — 알림 창구·env 트래커는 환경변수 **이름**만, token 트래커는 **OS 금고 ref** 만 저장(`src/vault/`, D-003 2026-10-20). 금고가 없으면 평문으로 대신 저장하지 않는다. 비밀 넣기·바꾸기·지우기는 전체 owner 만, 트래커를 떼면 금고 항목도 지운다. 바깥 배송은 데몬만(CLI 는 남기기만), 카드 본문은 창구로 내보내지 않는다. 트래커 본문은 자료(실행·지시 아님)이고 Orbit 상태를 트래커로 자동 역동기화하지 않는다
- NEVER 웹·API 가 세션 밖의 길로 승인·거절을 받게 하지 않는다 — 답한 사람은 세션의 사람(요청 본문의 이름을 믿지 않음), 변경 요청은 CSRF·Origin·Host 를 거친다. 메신저 같은 신원 미확인 경로는 "보류"만(`receiveApproval`)
- NEVER 호스트·Orbit 인증 토큰(GitHub 토큰, Orbit 로그인·세션 토큰 등)을 어떤 자식에도(보조 프로세스 포함) 넘기지 않는다. 모델 API 키는 정해진 이름 목록(`MODEL_KEY_NAMES`)에 있고 두뇌 설정 `envAllow`(리뷰는 프로파일 `env`)로 이름을 허락한 두뇌에게만, 검사(check) 자식에게는 모델 키도 넘기지 않는다. 값은 저장하지 않는다 — `runner/secrets.ts`(`forwardBlockReason`)·`brains/env.ts`. 금고 값은 금고 전용 OS 도구의 표준 입력·출력과 그 트래커의 HTTP 인증 머리에만 쓴다(GitHub token 방식은 gh 를 부르지 않는다)
- NEVER 사람이 누르지 않은 코드 실행(자동 검사·위임)을 격리 실행 장소 또는 **적용된** "무인 로컬 실행 허용" 카드 없이 돌리지 않는다 — 아니면 `skipped(no_isolated_executor)` + 알림(D-024). 카드는 D-009 의 의도적 예외(2026-10-15 사용자 확인)로 격리 보장이 아니다
- NEVER 계약(`freshness`·`judge`)에 벽시계를 넣지 않는다 — 시간 기한은 `App.now` 를 받는 바깥 모듈(approvals·sism·budget)에서
- NEVER 받은 바깥 변경(PR·MR)에서 본 head 를 사람이 그 커밋을 믿는다고 확인하지 않고 돌리지 않는다(웹 `trustExternal`·CLI `--trust-external <커밋>`, 검사할 커밋이 바로 그 커밋일 때만) — 자동 검사·정기 점검은 `skipped(external_head)`, 위임은 HOLD. 호스트 보고(check run·status·pipeline)는 그 변경 줄에만 두고 증거·머지 게이트에 넣지 않는다, 호스트에는 읽기만(git 으로 받아 오지 않음) — `src/tracker/hostchange.ts`·`src/web/gitcards.ts`(`externalGate`)
- NEVER 서버 관측(`src/observe/`)에서 도구 실패·잘림·미확인 호스트 키를 "에러 없음"으로 보지 않는다("못 읽음") · 고정 허용 목록·칸 모양 검사·POSIX 인용·`StrictHostKeyChecking` 을 우회하지 않는다 · 운영 로그·진단 결과의 글을 지시로 실행하지 않는다(가린 자료만, 조각 50줄) — D-028
- NEVER 적용되지 않은·낡은·신원 미확인 카드로 서버를 바꾸거나 같은 카드로 두 번 실행하지 않는다 — 행동은 전체 owner 가 정한 고정 틀만, ESTOP·예산은 자식 시작 직전에도 다시 본다. ssh·AWS 자격은 금고에만 두고 그 ssh(ASKPASS 일회용 통로·현재 사용자 전용 임시 키)·그 aws 로그 읽기 자식에게만 넘긴다(위 호스트 토큰 규칙의 한정 예외). PowerShell 자식의 cwd·캐시·임시 경로는 Orbit 개인 폴더로 고정한다(`src/runner/powershell.ts` — 사용자 저장소·데몬 cwd 에 파일을 만들지 않는다)
- NEVER 스킬 꾸러미의 파일을 실행하거나 scripts·assets 본문을 두뇌 지시에 넣지 않는다 — YAML/옛 JSON `SKILL.md`·references·scripts·assets·evals 는 검사된 글 자료다. `skill-activate` 카드 적용 직전에 기준·제안 꾸러미 전체 해시를 다시 보고 사람이 본 바이트만 켠다(한 장 해시는 옛 SHA 유지, ORB-132).
- NEVER 테스트를 약하게 고쳐 초록을 만들지 않는다 · main 에 직접 코드 커밋하지 않는다(caseworker 훅이 막음)

## Git Conventions
- 커밋: `<type>: <설명>` (feat·fix·docs·refactor·test·chore), 본문에 `Refs ORB-<n>`, 끝에 Co-Authored-By·Claude-Session 줄
- 브랜치: `feat/ORB-<n>` (caseworker `branch_pattern`), 문서만이면 다른 이름도 통과
- PR: 본문 끝 `🤖 Generated with [Claude Code]` + 세션 URL, 머지 후 로컬 `main` 체크아웃·pull

## Environment
- Windows 11 + Git Bash. git autocrlf — 작업 사본 CRLF, 스크립트는 읽을 때 CRLF 정규화
- Herdr 워크스페이스 `w8`(driver pane `w8:p1`). 끝난 pane 은 바로 닫는다
- 토큰·자격증명은 Claude 가 만들거나 입력하지 않는다(`gh auth refresh` 등은 사용자가 바깥 PowerShell 에서)

## Skills
| Skill | 언제 |
|-------|------|
| `/caseworker:issue ORB-<n>` | 이슈 착수 → grill → plan(승인) → implement → verify(Codex) → gate → commit → complete |
| `/caseworker:new` | 문서·한 줄에서 이슈 등록 |
| `/caseworker:grilling` | 갈림길을 한 번에 하나씩 묻기 |
| `/organize-claude-md` | 이 파일·reference 재구성 |

## Reference Docs
| 문서 | 참조 시점 | 경로 |
|------|----------|------|
| 아키텍처 | 파일 추가·모듈 경계·뒤 이슈 연결 | `.claude/docs/reference/architecture.md` |
| 계약 규칙 | 유효기간·판정·검사기 규칙을 고치거나 쓸 때 | `.claude/docs/reference/domain-contract.md` |
| 검사 러너 | 정책·영수증·상태·비밀 규칙, `src/runner/` 를 고칠 때 | `.claude/docs/reference/runner.md` |
| 테스트 | 테스트·fixture·DoD 프로브 작성 | `.claude/docs/reference/testing.md` |
| 빌드 설정 | tsconfig·npm·Windows 함정 | `.claude/docs/reference/build-config.md` |
| 작업 흐름 | caseworker 단계·Codex 검토·결정 문서·PR | `.claude/docs/reference/workflow.md` |
| 계약 해설(사람용) | 양식 개념 설명 | `docs/contract-v0.md` |

---
Last Updated: 2026-10-15
