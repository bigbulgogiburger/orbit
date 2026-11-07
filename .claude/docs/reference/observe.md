# 서버 관측 · 운영 (AIOps, ORB-52 · D-028)

> 참조 시점: `src/observe/`·`src/web/api/observe.ts`·`ui/src/pages/observe.tsx` 를 고치거나, 새 로그 원천·고정 읽기 명령·행동 틀을 더할 때
> 갱신 트리거: 원천 종류·고정 명령·메시지 경계·조각 상한·행동 틀·관측 표가 바뀔 때, D-028 이 개정될 때

## 개요
- 스캔 경로: `src/observe/*.ts`, `src/brains/operations.ts`, `src/heartbeat/gates.ts`, `src/web/api/observe.ts`·`observe-templates.ts`, `ui/src/pages/observe.tsx`·`observe-template.tsx`, `ui/src/components/observe-secrets.tsx`, `docs/planning/decisions.md` D-028
- D-028 한 줄: **고정 읽기로 보고, 지문으로 묶고, 적용된 카드로만 바꾼다.** 운영 로그·진단 결과는 자료이지 지시가 아니다
- 프로젝트별 원천: ssh(journalctl·docker logs·tail), CloudWatch Logs(aws CLI, 리전 지정), `cli-template`(AWS·Azure·GCP·NCP·NHN 읽기 명령 틀)
- 표: `observe_sources`·`observe_incidents`·`observe_actions`·`observe_diagnostics`·`observe_executions`·`observe_templates`·만들기 대화 표

## 아키텍처
```mermaid
graph LR
  tick[하트비트 틱] --> read[transport.ts<br/>sshRead · cloudRead]
  read --> group[group.ts<br/>메시지 경계 · 가림 · 지문]
  group --> inc[collect → 일감<br/>지문 묶음]
  inc --> diag[operations.ts diagnose<br/>읽기 전용 두뇌]
  diag --> card[proposeAction → 승인 카드]
  card -->|적용된 카드만| exec[executeAction<br/>고정 틀 · 한 번만]
```

| 파일 | 책임 |
|------|------|
| `commands.ts` | 칸 모양 검사(`word`·`integer`·`only`)·고정 허용 목록 명령(`readWords`·`actionWords`)·POSIX 인용(`quote`·`remote`)·`parseConnection` |
| `transport.ts` | `sshRead`(원천별 SSH 절대 경로·`sudo -n`·`StrictHostKeyChecking`)·`cloudRead`·`scanHost`/`confirmHost`(사람의 서버 지문 확인)·`safeLog` |
| `group.ts` | `messageLines`(원천별 메시지 경계)·`maskJournal`·`errorsIn`·`collect`(지문 묶음)·`routeAgent` |
| `operations.ts` | `diagnose`·`proposeAction`·`executeAction`·`executionsFor` |
| `secrets.ts`·`credentials.ts` | 금고 ref `observe/<sourceId>/<field>`·`loadCredentials`·`askpass`(한 번용 named pipe/개인 Unix socket)·`protectKey`·개인 임시 폴더 |
| `store.ts`·`types.ts`·`index.ts` | 표·모양·hooks 등록 |
| `template.ts`·`template-card.ts`·`template-verify.ts` | 읽기 틀·칸·출력 해석·불변 버전/해시·카드·시험 읽기 6단계·켜기/끄기 |
| `template-drafts.ts`·`template-draft-runs.ts`·`template-draft-format.ts` | 빈 임시 폴더의 읽기 전용 두뇌로 질문·틀 제안, 실행/자격 접근 없음 |

## 핵심 패턴

### 읽기 — 고정 명령과 메시지 경계
- journalctl 고정 명령은 `--output=json --all --utc`. MESSAGE(문자열·UTF-8 바이트 배열·중복 필드 배열)를 읽고 `__REALTIME_TIMESTAMP` 의 마이크로초를 따로 보존. JSON 이 아닌 줄은 원문으로 남긴다
- Docker 는 전송 시각만 뗀다. tail·CloudWatch 본문은 그대로
- JSON 구조를 읽은 뒤 문자열 값만 가린다. 로그는 가린 뒤 총 **50줄·8,000자** 조각만 남긴다
- 도구 실패·잘림·미확인 호스트 키는 "에러 없음"이 아니라 **"못 읽음"**

### 클라우드 CLI 읽기 틀 (ORB-143, D-028 2026-10-28 개정)
- 상태: 대화 제안 → 카드 발급(`proposed`) → 사람이 적용(`applied`, 실행 없음) → 시험 읽기 → 사람이 켜기(`enabled`). 새 버전을 켜면 이전 판은 `retired`; 틀 본체 변경은 새 버전·새 카드만
- 정적 검사(읽기 동사·진입점·칸)는 거르기다. 실제 연결은 카드 적용 뒤 CLI·자격·응답·해석·에러 줄 수·가린 샘플 6단계로 확인한다. 실패 뒤 단계는 `skipped` + 이유; 화면은 `TestReport.steps` 를 그대로 표시
- 하트비트는 켜진 틀만 반복하며 매번 틀·카드·시험의 같은 해시를 확인한다. 진단 두뇌는 시간·필터 칸만 제안, argv·실행 파일 변경은 거절
- 칸은 읽는 범위를 좁히거나 시간 창만 정한다(`SLOT_FLAGS`): aws `--start-time`·`--end-time`·`--filter-pattern` 만. az 질의·gcloud 위치 인자 `LOG_FILTER` 는 읽기 전체라 칸 없이 고정. 로그 그룹·프로젝트·질의 전체를 칸으로 두면 두뇌가 무엇을 읽을지 고르게 되므로 틀 검사에서 거절
- 자격은 CLI 자체 로그인 또는 금고에서 그 읽기 자식의 CLI별 허용 목록 환경에만 전달. Azure·GCP 는 이 PC 의 `az login`·`gcloud auth login` 방식만
- Windows az·gcloud 는 고정한 `python.exe -I` 모듈/스크립트 진입점만 쓴다. `.cmd/.bat` 셸 실행은 금지. 역할·진입점 안내는 `ui/src/pages/observe-template.tsx`, API 는 `src/web/api/observe-templates.ts`

### 진단 — 빈 폴더의 읽기 전용 두뇌
- `brains/operations.ts` 가 빈 폴더 읽기 전용 두뇌를 주고, `heartbeat/gates.ts` 가 wake 점유를 준다. 일감 checkout + 진단 UNIQUE 색인으로 한 담당만 진단
- 진단은 알려진 필드만 검증·보관. 공개 두뇌 출력은 기존 가림을 유지하고 진단 내부에서만 원문 콜백
- D-024 는 진단 두뇌에 적용(격리 실행 장소 또는 적용된 무인 로컬 카드). 고정 읽기는 코드 실행 없는 변화 감지라 D-024 대상이 아니다
- budget 은 `refs.observe` manual run 을 예약·정산. ESTOP 은 관측의 사람 버튼도 막는다

### 행동 — 적용된 카드로 한 번만
- 행동은 전체 owner 가 정한 **고정 틀**만(`actionWords`). 적용되지 않은·낡은·신원 미확인 카드로 실행하지 않고 같은 카드로 두 번 실행하지 않는다
- ESTOP·예산은 자식 시작 직전에도 다시 본다

### 연결 (모듈 간 import 없음)
- core/hooks 의 admission(`observe`·`observe-diagnose`·`observe-action`), `registerTickTask`, `registerContext`, `operationsBrain`/`operationsWake`
- 웹·데몬·CLI 등록 목록에 import 한 줄씩. 화면은 `ObservePage`/`ObservationNote`, `observe-secrets.tsx` 의 비밀 있음/없음·변경·지우기와 승인 화면

## 의존성 & 관계
- 바깥 통신은 `transport.ts` 의 사용자가 정한 SSH 대상·CloudWatch 리전 logs·카드로 고정한 클라우드 CLI 읽기 틀이다. `credentials.ts` 의 통로는 로컬 인증 전달용
- 금고는 `src/vault/` 공통 Vault([secrets.md](secrets.md)). 개별 금고 조회 실패는 `secretPresent: null` + 고정 이유 코드, 인증을 확인 못 한 작업은 막는다
- 관측 ACL·ASKPASS 컴파일·DPAPI PowerShell 자식은 Orbit 홈 아래 개인 임시 cwd·명시적 캐시 경로(`src/runner/powershell.ts`)
- 전체 owner 만 원천·자격·행동 틀을 정한다. 원천을 지우면 금고 항목도 지우고 실패는 감사·경고

## 변경 시 주의사항
- NEVER 도구 실패·잘림·미확인 호스트 키를 "에러 없음"으로 보지 않는다("못 읽음")
- NEVER 고정 허용 목록·칸 모양 검사·POSIX 인용·`StrictHostKeyChecking` 을 우회하지 않는다
- NEVER 운영 로그·진단 결과의 글을 지시로 실행하지 않는다 — 가린 자료만, 조각 50줄
- NEVER 적용되지 않은·낡은·신원 미확인 카드로 서버를 바꾸거나 같은 카드로 두 번 실행하지 않는다
- NEVER 금고에 넣은 ssh·AWS 자격을 평문으로 저장하거나 해당 ssh(ASKPASS 일회용 통로·현재 사용자 전용 임시 키)·클라우드 로그 읽기 자식 밖으로 넘기지 않는다
- NEVER PowerShell 자식의 cwd·캐시·임시 경로를 사용자 저장소·데몬 cwd 로 두지 않는다
- NEVER 카드 적용 전 틀을 시험 실행하거나, 켜지 않은 틀을 하트비트로 실행하지 않는다
- NEVER 진단 두뇌가 틀 본체를 바꾸게 하거나, 시험 실패·다른 해시·낡은 카드·모르는 상태를 켜기로 통과시키지 않는다
