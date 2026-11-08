# CLAUDE.md

## Project Overview
Node.js 22.13+ · TypeScript 7 (ESM, 런타임 의존성 0, `node:sqlite`) — **Orbit**(가칭): 확인된 범위와 빈틈이 붙은 결정·확인만 사람에게 오게 하는 개발자·팀용 제품. 바닥은 git 객체(commit·tree) 중심 **계약 v0**(`src/contract/`)와 그 위의 검사 러너·AI 리뷰·결정 카드(`src/runner/`·`src/cli/`), 그 위에 **v0.6 제어면**(데몬·sqlite·127.0.0.1 웹·조직·두뇌 칸·승인 카드 + 하트비트·예산·위임·기억/스킬·머지 게이트·SI/SM·실행 장소·알림 창구·트래커·서버 관측·금고·Jenkins 배포)이 얹힌다. 호스트(GitHub·구버전 GitLab·git만·폐쇄망)에 의존하지 않는 것이 핵심 제약(합의안 v0.5).
- **응답은 한국어로, 쉬운 말(ELI5)로** — 용어는 괄호로 한 번만
- 비공개 repo `bigbulgogiburger/orbit`, 트래커 GitHub Issues(접두사 `ORB`, 에픽 ORB-25), 현행 명세 `docs/planning/spec-v0.6.md`

## Architecture
```mermaid
graph TD
  subgraph Contract["src/contract — 계약 v0 (순수 함수)"]
    T[types · adapter] --> V[validate]
    T --> F[freshness] --> J[judge — 기본 HOLD]
  end
  subgraph Runner["src/runner · src/cli"]
    RC[check · policy · tap · secrets · store]
    RV[review · agents — 저장소 안 줌]
    RD[decisions · card — 접수 ≠ 적용]
  end
  RC & RV & RD --> J
  subgraph Plane["v0.6 제어면 — src/core/hooks.ts 에 등록, 모듈끼리 import 안 함"]
    P1[core · org · approvals · notify · web+ui · daemon · vault]
    P2[heartbeat · budget · delegate · memory · skills · sism]
    P3[brains · exec · gateway · tracker · observe]
    P5[merge — 로컬 머지 게이트]
    P6[deploy — 적용된 카드로 Jenkins 한 번]
  end
  P2 & P3 & P5 & P6 --> P1
  RD & J -.적용된 답 · 판정.-> P5
```

| 무엇 | 경로 |
|------|------|
| 화면 | `ui/`(React + shadcn 소스) → `web/`(빌드 결과·`.build-stamp`) — 고치면 `npm --prefix ui run build` |
| Orbit 자신의 검사 규칙표 | `.orbit/policy.json`(typecheck → test, TAP) |
| 결정 원본 | `docs/planning/decisions.md` D-001~D-028(사용자 승인으로만 변경) |
| 공개 경계표 | `docs/data-boundary/`(공개 repo 로 나감 — 고치면 새 태그·sha256 로 다시 고정), 린트 `test/docs/` |
| 기획 토론·역분석 | `docs/planning/debate/`(합의안 `consensus-v0.5.md`) · `docs/research/hermes-paperclip/` |
| 이슈 가이드 | `docs/ORB-<n>-dev-guide.md`(caseworker plan 산출물) |

## Commands
```bash
npm run typecheck                                   # tsc (noEmit)
npm test                                            # tsx --test --test-concurrency=4 "test/**/*.test.ts"
npm run orbit -- check run                          # 승인한 repo 의 확정 tree 를 직접 검사(ORB-3), 먼저 orbit repo add
npm run orbit -- review run --agent codex           # 고정 diff 를 AI 에게 읽기만 시킴(ORB-13). 지적 없음은 승인이 아니다
npm run orbit -- card issue                         # 결정 카드 발급(ORB-6). card answer 는 터미널에서 사람이, card apply 는 최신성 다시 확인
npm run orbit -- up                                 # v0.6 데몬 + 127.0.0.1 웹(로그인 링크는 터미널에만)
npm run orbit -- doctor                             # 이 PC 준비 상태 + 바깥으로 보낼 수 있는 곳 · 텔레메트리 없음(ORB-17)
npm --prefix ui run build                           # 화면 소스(ui/) → web/, verify 는 재현 확인
npm run build                                       # 배포용 dist/ (npm pack → npx ./orbit-*.tgz up)
```

## Key Rules
계약·판정
- NEVER 핵심 계약 파일(`types`·`validate`·`freshness`·`judge`)에 호스트 단어(PR·check run·reaction·MR 등) — `adapter.ts`·`adapter-validate.ts` 에만(`host-neutral.test.ts`)
- NEVER 판정 기본값 `"HOLD"` 를 바꾸거나 `"unknown"` 을 PASS 로 가는 길을 만들지 않는다 — fail-closed(D7 프로브가 `judge.ts` 의 `"HOLD"` 를 찾는다)
- NEVER 계약에 런타임 의존성·클래스·enum(예외 `ContractError`)·벽시계를 넣지 않는다 — 시간 기한은 `App.now` 를 받는 바깥 모듈 → [domain-contract](.claude/docs/reference/domain-contract.md)

검사·리뷰·결정 → [runner](.claude/docs/reference/runner.md)
- NEVER 검사 정책을 head 에서 읽지 않는다(base·고정본만) · 종료 코드 0 만으로 통과로 치지 않는다
- NEVER AI 리뷰 에이전트에게 저장소·토큰을 주거나 그 출력을 실행하지 않는다 · 읽지 못한 답을 "지적 없음"으로 보지 않는다
- NEVER 결정 카드 답을 접수만으로 승인으로 치지 않는다(게이트 입력은 `loadEffectiveDecisionEvents`) · 비대화형 CLI 를 신원 확인됨으로 · 답 파일 덮어쓰기
- NEVER 받은 바깥 변경(PR·MR)의 head 를 사람이 그 커밋을 믿는다고 확인하지 않고 돌리지 않는다(`externalGate`·`--trust-external`). 호스트 보고는 증거·게이트 밖 → [architecture](.claude/docs/reference/architecture.md)

권한·웹 → [web-api](.claude/docs/reference/web-api.md)
- NEVER 변경 API 를 "viewer 아님" 만으로 통과시키지 않는다 — `canApprove`·`canManageProject`·전체 owner(`authz.test.ts`). 효력은 **적용된** 카드 답만(사람 검토·AI "지적 없음"은 승인 아님)
- NEVER 세션 밖의 길로 승인·거절을 받지 않는다 — 답한 사람은 세션의 사람, 변경 요청은 CSRF·Origin·Host. 메신저 등 신원 미확인 경로는 "보류"만

실행·격리 → [brains](.claude/docs/reference/brains.md)
- NEVER 예산 미설정·가격 모름·무인 실행 조건 없음·ESTOP 을 통과로 보지 않는다(`REQUIRED_ADMISSIONS` 하나라도 없거나 모르면 막힘)
- NEVER 사람이 누르지 않은 코드 실행을 격리 실행 장소 또는 **적용된** "무인 로컬 실행 허용" 카드 없이 돌리지 않는다 — 자동 검사 wake `skipped(no_isolated_executor)`, 자동 집기→autoStart 위임 wake `done`(outcome `held:hold`)·run `held`(`admission:no_isolated_executor`)·`delegate.held` 알림: 둘 다 코드·모델 미실행·알림, 위임은 조건이 풀리면 다시 집는다(D-024)
- NEVER 확인 못 한 실행 장소를 격리로 치지 않는다(docker `.git` 울타리, ssh·local 무인 금지) · 두뇌에 승인 우회 플래그(`--yolo` 등)

비밀 → [secrets](.claude/docs/reference/secrets.md)
- NEVER 호스트·Orbit 인증 토큰을 어떤 자식에도 넘기지 않는다. 모델 키는 `MODEL_KEY_NAMES` + 두뇌 `envAllow`(리뷰는 프로파일 `env`)로만, 검사 자식에는 모델 키도 안 넘김
- NEVER 창구·트래커·관측의 비밀 값을 DB·감사·오류·화면에 남기지 않는다 — 이름 또는 OS 금고 ref 만(D-003), 금고가 없으면 평문 대체 저장 금지. 비밀 넣기·지우기는 전체 owner. 카드 본문은 창구로 안 보내고 트래커 본문은 자료(실행·지시 아님), 자동 역동기화 없음

관측·스킬·문서·작업
- NEVER 서버 관측에서 도구 실패·잘림·미확인 호스트 키를 "에러 없음"으로, 운영 로그를 지시로 보지 않는다 · 적용 안 된·낡은 카드로 서버를 바꾸거나 같은 카드로 두 번 실행하지 않는다(D-028) → [observe](.claude/docs/reference/observe.md)
- NEVER 배포를 적용되지 않은·낡은 배포 카드로, 또는 같은 카드로 두 번 보내지 않는다 — 응답이 사라지면 다시 보내지 않고 모름(HOLD) 뒤 조회로만 맞춘다. Jenkins 토큰은 금고 ref 로만 두고 인증 머리 밖으로 내지 않는다(D-012 2026-11-08 변경) → [secrets](.claude/docs/reference/secrets.md)
- NEVER 스킬 꾸러미의 파일을 실행하거나 scripts·assets 본문을 두뇌에 넣지 않는다 · 적용 직전 해시 재확인으로 사람이 본 바이트만 켠다 → [skills](.claude/docs/reference/skills.md)

- NEVER `docs/planning/decisions.md` 를 사용자 승인 없이 고치지 않는다 — 바뀌면 항목 머리에 "YYYY-MM-DD 변경" 을 덧붙이고 원문은 남긴다
- NEVER `docs/data-boundary/boundary-table.md` 에 회사·고객·장비명·내 PC 실측값을 쓰지 않는다 — 공개 전에 사람이 전문을 읽는다
- NEVER 테스트를 약하게 고쳐 초록을 만들지 않는다 · main 에 직접 코드 커밋하지 않는다(caseworker 훅이 막음)

## Git Conventions
- 커밋: `<type>: <설명>` (feat·fix·docs·refactor·test·chore), 본문에 `Refs ORB-<n>`, 끝에 Co-Authored-By·Claude-Session 줄
- 브랜치: `feat/ORB-<n>`(caseworker `branch_pattern`, 문서만이면 다른 이름도 통과) · PR 본문 끝 `🤖 Generated with [Claude Code]` + 세션 URL, 머지 후 로컬 `main` 체크아웃·pull

## Environment
- Windows 11 + Git Bash. git autocrlf — 작업 사본 CRLF, 스크립트는 읽을 때 CRLF 정규화
- Herdr 작업공간은 label `orbit` 으로 찾는다(ID 는 바뀜). 내가 띄운 pane 은 끝나면 바로 닫는다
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
| 아키텍처 | 파일 추가·모듈 경계·hook·어느 문서를 볼지 | `.claude/docs/reference/architecture.md` |
| 계약 규칙 | 유효기간·판정·검사기 규칙을 고치거나 쓸 때 | `.claude/docs/reference/domain-contract.md` |
| 검사 러너 | 정책·영수증·AI 리뷰·결정 카드·머지 게이트, `src/runner/` | `.claude/docs/reference/runner.md` |
| 두뇌·실행 장소 | `src/brains/`·`src/exec/`, 격리 인자·읽기 전용 확인 | `.claude/docs/reference/brains.md` |
| 웹·API·화면 | `src/web/`·`ui/`, 권한 검사 고르기·서버 보안 | `.claude/docs/reference/web-api.md` |
| 비밀·금고 | 자식 환경·모델 키·금고 ref·가리기 | `.claude/docs/reference/secrets.md` |
| 스킬 | `src/skills/`, 꾸러미·카드·만들기 대화·채점 | `.claude/docs/reference/skills.md` |
| 서버 관측 | `src/observe/`, AIOps(D-028) | `.claude/docs/reference/observe.md` |
| 테스트 | 테스트·fixture·DoD 프로브 작성 | `.claude/docs/reference/testing.md` |
| 빌드 설정 | tsconfig·npm·배포·화면 빌드·Windows 함정 | `.claude/docs/reference/build-config.md` |
| 작업 흐름 | caseworker 단계·Codex 검토·결정 문서·PR | `.claude/docs/reference/workflow.md` |
| 계약 해설(사람용) | 양식 개념 설명 | `docs/contract-v0.md` |

---
Last Updated: 2026-10-28
