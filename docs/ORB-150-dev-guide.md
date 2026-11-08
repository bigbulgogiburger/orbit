# ORB-150·ORB-155 개발 가이드 — 배포 bin 줄바꿈과 무인 실행 기록 설명

> **한 줄로**: 실행 파일은 어느 체크아웃에서도 LF로 꺼내 npm 설치 때 바이트가 바뀌지 않게 하고, 무인 실행이 막힌 기록은 자동 검사와 자동 위임을 나눠 설명한다.
>
> 브랜치 `feat/ORB-150-155`, 기준 커밋 `ba95a2fc24bbc00e2fdd387b0477fba7ee46cf9e`. 시험·문서·`.gitattributes`만 바꾼다. 커밋·push·PR과 전체 시험은 오케스트레이터가 이어서 한다.

## 요구

| # | 검증 가능한 요구 | 근거 | DoD |
|---|---|---|---|
| R1 | `.gitattributes`에 이유 주석과 `bin/** text eol=lf`를 더한다. npm이 설치 때 bin의 shebang 끝 CR을 지워 묶음과 설치본이 달라지는 원인을 막는다. | ORB-150 · UAT40 R03 | D2, D5 |
| R2 | `core.autocrlf=true`를 강제한 Git 체크아웃 필터 출력에서 HEAD의 모든 `bin/` 파일에 CR이 없음을 단언한다. 규칙 줄을 지우면 이 단언이 실패해야 한다. | ORB-150 · 레인 지시 | D2, D5 |
| R3 | HEAD의 bin 블롭이 이미 LF인지 확인하고, 이 작업 사본의 bin을 다시 꺼내 LF로 만든다. bin 내용 diff는 없어야 한다. | 레인 지시 | D8 |
| R4 | 명세 wakes 표·§5.3·§8-12·수용 매트릭스 12행과 CLAUDE 규칙 한 줄·brains의 local 행을 두 경로로 구분한다. 두 경로 모두 코드·모델을 실행하지 않고 알린다는 뜻을 유지한다. | ORB-155 · 아래 코드 근거 | D3, D6 |
| R5 | 자동 검사는 wake `skipped(no_isolated_executor)`. 자동 집기→autoStart 위임은 wake `done`(outcome `held:hold`)·run `held`(`admission:no_isolated_executor`)·`delegate.held` 알림이며 조건이 풀리면 대기·막힘 제한에 따라 같은 일감·판을 다시 집는다. | ORB-155 · 아래 코드 근거 | D6 |
| R6 | CLAUDE.md의 줄 수를 늘리지 않는다. `src/`, `docs/planning/decisions.md`, `docs/data-boundary/`, 기존 시험, 런타임 상태 JSON은 바꾸지 않는다. | 레인 경계 | D3, D7 |

## 먼저 확인한 코드 근거

아래는 현재 체크아웃의 정적 근거다. 이 작업에서 실제 모델·데몬 UAT를 실행했다는 뜻은 아니다.

| 사실 | file:line |
|---|---|
| 프로젝트의 격리 장소 또는 적용된 무인 로컬 허용이 없으면 `no_isolated_executor`로 입장을 막는다. 자동 위임은 두뇌 장소도 확인한다. | `src/heartbeat/gates.ts:62`, `src/heartbeat/gates.ts:93`, `src/heartbeat/gates.ts:105` |
| 자동 검사: 입장 실패 알림을 보낸 뒤 `skip`으로 끝내며, 검사 run은 그 다음 줄에서만 만든다. `skip`은 wake를 `skipped`로 닫고 이유를 남긴다. | `src/heartbeat/reconcile.ts:318`, `src/heartbeat/reconcile.ts:329`, `src/heartbeat/reconcile.ts:331`, `src/heartbeat/reconcile.ts:86` |
| autoStart와 허용된 출처가 맞으면 `trigger: "auto"`로 위임을 시작하고, 입장 보류 결과는 `outcome: "held"`와 hold 사유로 돌려준다. | `src/delegate/start-card.ts:182`, `src/delegate/start-card.ts:184` |
| 위임 입장 실패: run은 `held`, outcome은 `admission:${adm.code}`. 일감 checkout·두뇌 실행 전에 반환하며 `warn` 알림은 `delegate.held`다. | `src/delegate/delegate.ts:208`, `src/delegate/delegate.ts:217`, `src/delegate/delegate.ts:220`, `src/delegate/delegate.ts:225`, `src/delegate/delegate.ts:175` |
| 집기 결과는 wake `done`, outcome `${res.outcome}:hold` 즉 `held:hold`, error는 hold 사유로 닫는다. | `src/heartbeat/reconcile.ts:442`, `src/heartbeat/reconcile.ts:443` |
| `heldPickups`가 같은 일감·판의 `:hold` 기록을 세고 다시 집는 열쇠·대기를 정한다. 조건 해소가 즉시 실행을 보장하지는 않으며 대기·에이전트 멈춤 제한도 적용된다. | `src/heartbeat/reconcile.ts:138`, `src/heartbeat/reconcile.ts:165`, `src/heartbeat/reconcile.ts:169`, `src/heartbeat/reconcile.ts:170`, `src/heartbeat/reconcile.ts:445` |

## 설계

### 배포 bin

- 새 시험 `test/build/bin-eol.test.ts`는 `git ls-tree`로 HEAD의 `bin/` 파일을 모두 열거하고 `git -c core.autocrlf=true cat-file --filters HEAD:<파일>`의 바이트에 CR이 없음을 단언한다. 작업 폴더의 `.gitattributes`를 읽으며 HEAD의 과거 규칙을 검사하지 않는다.
- 기존 파일을 그냥 읽는 시험은 이번 작업 사본을 LF로 다시 꺼낸 뒤 규칙을 지워도 통과할 수 있다. 체크아웃 변환을 강제해 그 거짓 통과를 막는다. Git 호출 실패와 CR 단언 실패는 별도로 구분한다.
- 확인 당시 `git ls-files --eol bin`은 `i/lf w/crlf`, Git 필터 출력의 shebang은 `0d 0a`, HEAD 블롭은 `0a`였다. 따라서 원본 내용을 바꾸지 않고 체크아웃 규칙만 고친다.
- `.gitattributes`를 추가해도 **이미 꺼낸 파일은 다시 꺼내기 전까지 CRLF로 남을 수 있다**. 이 레인에서는 블롭이 LF임을 확인한 뒤 `bin/orbit.mjs`만 지우고 `git checkout -- bin/orbit.mjs`로 되살린다. 다른 저장소·작업 폴더를 갱신하지 않는다.

### 문서

- `docs/planning/spec-v0.6.md:141`(wakes), `:204`(§5.3), `:365`(§8-12), `:400`(매트릭스 12행)의 기존 줄만 고친다.
- `CLAUDE.md:71` 한 줄과 `.claude/docs/reference/brains.md:98` local 행만 고친다. 착수 카드의 후보 검사 설명은 유지한다.
- 기록 이름과 재집기 설명만 고친다. 기존 UAT11·UAT18 증거를 자동 위임 UAT 성공으로 바꾸지 않는다. 매트릭스의 자동 위임 기록은 코드 확인 근거로 표시한다.

## 작업 항목

레인은 `bin-docs` 하나, `worktree: false`다. 이 가이드와 sidecar 초안을 먼저 만들고 구현한다.

| # | 작업 | 파일 | 확인 |
|---|---|---|---|
| W1 | 공용 계획·검증 명령 고정 | 이 가이드·지정 scratchpad의 `feat-ORB-150-155.plan.draft.json` | JSON 구조·UTF-8/no-BOM 확인 |
| W2 | 회귀 시험 추가, 기존 규칙에서 실패 확인 | `test/build/bin-eol.test.ts` | CR 단언의 RED |
| W3 | 이유 주석·LF 규칙 추가, bin 작업 사본 갱신 | `.gitattributes`, `bin/orbit.mjs`(내용 변경 없음) | D2·D5·D8 |
| W4 | 실제 기록에 맞춰 두 경로 설명 | 명세·CLAUDE.md·brains.md | D6·줄 수·보호 경계 |
| W5 | sidecar의 문자열 그대로 Git Bash로 순차 검증 | D1·D2·D3·D5·D6·D7·D8 | 주입 사본 복원·최종 status/diff |

## 시험·DoD

정확한 명령은 지정 scratchpad의 sidecar 초안 `dod[].probe`가 원본이다. D4는 인계용이며 이 레인에서는 실행하지 않는다.

| id | 확인 | 기대 |
|---|---|---|
| D1 | `npm run typecheck` | `TYPECHECK_OK` |
| D2 | 이름이 `ORB-150`으로 시작하는 새 시험, TAP + awk | `Tests N passed, 0 failed`, N ≥ 1 |
| D3 | 기존 `test/docs/*.test.ts`, `test/build/package.test.ts`, `test/build/egress.test.ts`, TAP + awk | `Tests N passed, 0 failed`, N ≥ 54 |
| D4 | 전체 시험, `--test-concurrency=4`, TAP + awk | N ≥ 1700; **이 레인 미실행** |
| D5 | `.gitattributes` 규칙 줄 제거 → 새 시험이 `ERR_ASSERTION`으로 실패 → 원본 복구 | `INJECTION_FIRED` |
| D6 | 명세 네 줄·CLAUDE 규칙·brains local 행에서 새 문구 grep, CLAUDE 줄 수 동일 | `DOCS_OK` |
| D7 | `git diff --quiet main -- docs/planning/decisions.md src && echo SCOPE_OK` | `SCOPE_OK` |
| D8 | bin의 HEAD 블롭·작업 사본 CR 0, bin 내용 diff 0 | `BIN_LF_OK` |

주입은 ORB-148 sidecar와 같은 `NO_TOKEN`·백업·sed·`NO_CHANGE`·실패 확인·복원·`INJECTION_FIRED` 순서다. 이 레인의 쓰기 경계를 지키도록 백업·TAP 임시 파일은 `/tmp` 대신 **현재 작업 폴더**에 둔다. trap으로 중단·실패에도 복구하고 파일을 제거한다. D5 동안 다른 프로브를 함께 돌리지 않는다. 종료 코드만으로 잡혔다고 보지 않고 TAP의 `ERR_ASSERTION`도 확인한다.

## 사용자 승인 대기

> 2026-11-08 사용자 승인 — 아래 제안 문구를 decisions.md D-024 머리에 "2026-11-08 변경"으로 덧붙였다.

`docs/planning/decisions.md:740`의 D-024 원문은 "둘 다 아니면 건너뛰고(`skipped(no_isolated_executor)`) 사람에게 알린다"로 모든 경로를 묶는다. 자동 위임의 `held` 기록과 이름이 다르지만 결정 원본은 수정하지 않는다.

사용자 승인 뒤 D-024 머리에 날짜가 붙은 변경 설명으로 덧붙일 **제안 문구**:

> 무인 실행 조건이 없으면 자동 검사는 wake를 `skipped(no_isolated_executor)`로 닫는다. 자동 집기→autoStart 위임은 wake `done`(outcome `held:hold`)과 위임 run `held`(`admission:no_isolated_executor`)를 남기고 `delegate.held`로 알린다. 두 경로 모두 코드·모델을 실행하지 않으며, 자동 집기는 조건이 풀리면 대기·막힘 제한에 따라 같은 일감·판을 다시 집는다. 아래 원문은 보존한다.

## 범위 밖·남은 확인

- `src/`, 결정 원본·공개 경계표·기존 시험·런타임 상태 JSON 변경, 의존성 설치·junction 삭제, 브랜치 조작·커밋·push·PR.
- 다른 OS의 전체 묶음 비교와 실제 npm 설치 전후 전 파일 바이트 대조는 재실행하지 않는다. 이 시험은 CR 원인을 검사하며 UAT40 전체를 재검증하지 않는다.
- 실제 자동 위임·모델·데몬 UAT와 전체 시험 D4는 이 레인 결과에 포함하지 않는다. D-024 개정은 사용자 승인이 필요하다.
