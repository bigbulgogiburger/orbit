# 서버 관측 · 운영 (AIOps, ORB-52 · D-028)

> 참조 시점: `src/observe/`·`src/web/api/observe.ts`·`ui/src/pages/observe.tsx` 를 고치거나, 새 로그 원천·고정 읽기 명령·행동 틀을 더할 때
> 갱신 트리거: 원천 종류·고정 명령·메시지 경계·조각 상한·행동 틀·관측 표가 바뀔 때, D-028 이 개정될 때

## 개요
- 스캔 경로: `src/observe/*.ts`, `src/brains/operations.ts`, `src/heartbeat/gates.ts`, `src/web/api/observe.ts`·`observe-templates.ts`, `ui/src/pages/observe.tsx`·`observe-template.tsx`, `ui/src/components/observe-secrets.tsx`, `docs/planning/decisions.md` D-028
- D-028 한 줄: **고정 읽기로 보고, 지문으로 묶고, 적용된 카드로만 바꾼다.** 운영 로그·진단 결과는 자료이지 지시가 아니다
- SSH 로그가 출력 상한에서 잘리면 journalctl·Docker의 온전한 줄까지만 처리하고 마지막 줄의 시각으로 이어 읽는다(ORB-357). Docker stdout·stderr는 시각으로 합치되 상한에 닿은 스트림 중 가장 이른 경계까지만 처리한다. `catchingUp`은 "밀린 로그 따라잡는 중"이며 전체 범위에 에러가 없다는 뜻이 아니다. 줄 경계·해석·시간순서·커서 전진을 확인하지 못하면 HOLD다. 재개 위치가 없는 tail·진단 읽기·클라우드 응답의 잘림도 HOLD를 유지한다.
- 소스 목록 API는 손상된 행을 건너뛰고 정상 소스와 `skipped` 건수만 반환한다(ORB-352). 비동기 금고 조회 뒤 삭제된 행을 최종 응답에서 제외하며 빈 `projectId`는 거절한다. 손상 설정이나 오류 원문을 목록에 넣지 않는다.
- 프로젝트별 원천: ssh(journalctl·docker logs·tail), CloudWatch Logs(aws CLI, 리전 지정), `cli-template`(AWS·Azure·GCP·NCP·NHN 읽기 명령 틀)
- 표: `observe_sources`·`observe_incidents`·`observe_actions`·`observe_diagnostics`·`observe_executions`·`observe_templates`·만들기 대화 표

### SSH 수치 감시 (ORB-346)
- SSH 소스마다 `metrics`(enabled·cpuPercent·memoryPercent·diskPercent·durationMinutes)를 정한다. 신규·기존 SSH 소스의 기본은 켜짐, 세 지표 90%, 지속 5분이다. 전체 owner가 만들기 창 또는 연결 설정에서 고친다. CloudWatch Logs·CLI 템플릿에는 적용하지 않는다.
- 정기 읽기만 `cpu-stat`(`cat /proc/stat` 두 번, 이 PC에서 1초 대기)·`memory-info`(`cat /proc/meminfo`)·`disk-usage`(`df -P`)를 기존 `readWords` 허용 목록과 `sshRead`로 읽는다. 임의 경로·셸·서버 장치 설치는 없다. Linux의 MemAvailable이 필요하고 디스크는 파일 시스템 중 가장 높은 사용률이다.
- 새 수치 읽기 3종은 진단 두뇌의 `readProposal`에서는 거절한다. 정기 읽기의 숫자 전용 해석 경로를 우회해 원문이 진단 기록에 남는 길을 만들지 않는다. 기존 `df`·`free` 진단은 그대로다.
- `metrics.ts`는 CPU 카운터 차이(guest 중복 제외), MemAvailable 기반 메모리, df 백분율만 해석한다. 원문·장치명·마운트 경로는 저장하지 않고 `metricState`에 마지막 백분율·측정 시각·지표별 연속 초과 시작 시각만 남긴다. 로그 수집과 커서를 먼저 저장하고 수치를 읽는다. 수치만 실패하면 로그 이슈는 유지하고 수치 연속성은 초기화하며, 실행 기록에 로그 완료·수치 실패를 짧게 남긴다. 수치 성공 시 실행 요약에는 세 지표의 백분율만 넣는다.
- 임계값을 **초과**한 관측이 지속 분 이상 이어지면 소스·지표별 고정 지문으로 기존 `collect`를 부른다. 담당 배정·새 이슈 내보내기·반복 count·닫힌 이슈 재열기를 공유한다. 지속 초과 중에는 성공한 정기 읽기마다 count를 올린다. 최초 이슈 조각은 숫자·임계값·지속 분만 담는다.
- 정상 이하·못 읽음·ESTOP·설정 변경은 지속 시간을 초기화한다. 수치 상태가 있는 소스는 정기 읽기 예정 시각 전에도 틱마다 입장 검사를 확인하고, ESTOP 등으로 막히면 상태를 비운다. 두 실제 읽기 간격을 넘는 수집 공백도 새로 센다. 실제 간격은 소스 주기를 데몬 틱(`ORBIT_TICK_SEC`, 기본 30초) 단위로 올림해 계산한다. 연속 관측이지 폴링 사이의 모든 순간을 확인했다는 뜻은 아니다. probe는 수치를 읽거나 지속 시간을 바꾸지 않는다.
- 틱은 소스 id마다 최신 소스를 다시 읽고 수치 연속 상태를 초기화한다. 앞 소스를 읽는 동안 바뀐 다음 소스의 설정을 덮지 않는다. 수치 읽기 완료 후에도 최신 소스에 metricState만 반영해 중간에 갱신된 다른 메타데이터를 보존한다.
- 스케줄러는 화면용 목록 상한 없이 id만 열거한 뒤 각 소스를 독립적으로 검증·읽는다. 삭제된 소스는 건너뛴다. 소스별 예외는 오류 코드가 바뀔 때만 기존 `observe.tick-failed` 감사·알림을 남기며 DB의 tick_error로 중복을 막는다. 정상 처리 시 상태만 지워 재발을 다시 알린다. 오류 상태 저장 실패도 다음 소스를 막지 않으며, 아직 읽을 시각이 아니면 오류 상태를 쓰거나 지우지 않는다. 목록은 검증된 Source만 반환하며 손상 행의 대체 표시는 제공하지 않는다. 삭제는 초기화 후 전체 owner·읽는 중 차단·시크릿 정리 규칙을 적용한다.
- 수치 감시를 켠 SSH 소스는 에이전트 하트비트와 60초 중 짧은 간격(최소 10초)으로 정기 읽기한다. 로그만 읽는 소스의 기존 간격은 유지한다. 읽기 5회와 인증·개인 폴더 준비가 실행 중 점유 기한을 넘지 않도록 해당 run의 lease는 600초다.
- 화면: `components/observe-metrics.tsx`의 공용 칸을 소스 만들기·소스 설정에서 쓴다. 각 SSH 소스에는 켜짐/꺼짐·임계값·지속 분이 펼쳐진 상태로 보인다. `web/` 재빌드는 통합 레인에서 한다.
- 공개 경계표에 수치 수집·보관·진단 전달 범위를 반영하는 변경은 사용자 승인이 필요하다. 이 구현에서 경계표 원문은 변경하지 않았다.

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
| `commands.ts` | 칸 모양 검사(`word`·`integer`·`only` - 거절 오류에 화면 칸 이름만, 입력 값은 안 실음, ORB-182)·고정 허용 목록 명령(`readWords`·`actionWords`)·POSIX 인용(`quote`·`remote`)·`parseConnection` |
| `transport.ts` | `sshRead`(원천별 SSH 절대 경로·`sudo -n`·`StrictHostKeyChecking`)·`cloudRead`·`scanHost`/`confirmHost`(사람의 서버 지문 확인)·`safeLog` |
| `group.ts` | `messageLines`(원천별 메시지 경계)·`maskJournal`·`errorsIn`·`collect`(지문 묶음)·`routeAgent` - 지문은 `normalize`(시각·uuid·ip·hex·숫자 → 자리표시) 뒤 해시. 아는 단위가 붙은 숫자(`1ms`·`2s`·`10KB`·`5%`)도 지운다(ORB-331, `2fa`·`4xx` 같은 식별자는 그대로) - 걸린 시간만 다른 같은 에러가 일감 둘로 갈리지 않게 |
| `operations.ts` | `diagnose`·`proposeAction`·`executeAction`·`executionsFor` |
| `secrets.ts`·`credentials.ts` | 금고 ref `observe/<sourceId>/<field>`·`loadCredentials`·`askpass`(한 번용 named pipe/개인 Unix socket)·`protectKey`·개인 임시 폴더 |
| `store.ts`·`types.ts`·`index.ts` | 표·모양·hooks 등록 |
| `template.ts`·`template-card.ts`·`template-verify.ts` | 읽기 틀·칸·출력 해석·불변 버전/해시·카드·시험 읽기 6단계·켜기/끄기 |
| `cli-guide.ts` | aws·az·gcloud 설치 문서·로그인 명령·안내 문구·찾기만 판정(`findCli`·`cliStatus`)·`CliProblemError`(ORB-144) |
| `template-drafts.ts`·`template-draft-runs.ts`·`template-draft-format.ts` | 빈 임시 폴더의 읽기 전용 두뇌로 질문·틀 제안, 실행/자격 접근 없음 |

## 핵심 패턴

### 읽기 - 고정 명령과 메시지 경계
- journalctl 고정 명령은 `--output=json --all --utc`. MESSAGE(문자열·UTF-8 바이트 배열·중복 필드 배열)를 읽고 `__REALTIME_TIMESTAMP` 의 마이크로초를 따로 보존. JSON 이 아닌 줄은 원문으로 남긴다
- Docker 는 전송 시각만 뗀다. tail·CloudWatch 본문은 그대로
- JSON 구조를 읽은 뒤 문자열 값만 가린다. 로그는 가린 뒤 총 **50줄·8,000자** 조각만 남긴다
- 도구 실패·잘림·미확인 호스트 키는 "에러 없음"이 아니라 **"못 읽음"**
- journalctl `--since` 는 `readWords` 가 `YYYY-MM-DD HH:MM:SS UTC`(초 내림)로 바꿔 넘긴다(systemd 252 실측). docker 는 ISO 그대로, 저장되는 `since` 검사는 ISO 하나(ORB-182)
- 가림: `SECRET_ASSIGNMENT` 는 비밀 열쇠 뒤의 인증 방식 낱말(Bearer·Basic·DPoP·Token, authorization 뒤는 아무 낱말)과 값을 한 덩어리로 가린다. 편집 값을 마스크 뒤 글에서 못 찾는 진짜 겹침은 여전히 HOLD(ORB-182)

### 묶기 - 지문
- 지문 = 정규화한 메시지 + 스택 첫 줄의 SHA256(`piecesFrom`). JSON 한 줄 로그는 `groupingText` 가 서버를 가리키는 최상위 키(`node`·`host`·`hostname`·`instance`·`server`·`pod`·`container`·`pid`·`time`·`timestamp`·`ts`·`at`·`@timestamp`·`datetime`, 대소문자 무시)를 **지문 입력에서만** 뺀다. 조각·제목·`eventKey` 는 원래 줄, 글자 로그·중첩 키·뺄 키가 없는 JSON 은 지문 그대로(ORB-182, 옛 일감 마이그레이션 없음)

### 클라우드 CLI 읽기 틀 (ORB-143, D-028 2026-10-28 개정)
- 상태: 대화 제안 → 카드 발급(`proposed`) → 사람이 적용(`applied`, 실행 없음) → 시험 읽기 → 사람이 켜기(`enabled`). 새 버전을 켜면 이전 판은 `retired`; 틀 본체 변경은 새 버전·새 카드만
- 정적 검사(읽기 동사·진입점·칸)는 거르기다. 실제 연결은 카드 적용 뒤 CLI·자격·응답·해석·에러 줄 수·가린 샘플 6단계로 확인한다. 실패 뒤 단계는 `skipped` + 이유; 화면은 `TestReport.steps` 를 그대로 표시
- 하트비트는 켜진 틀만 반복하며 매번 틀·카드·시험의 같은 해시를 확인한다. 진단 두뇌는 시간·필터 칸만 제안, argv·실행 파일 변경은 거절
- 칸은 읽는 범위를 좁히거나 시간 창만 정한다(`SLOT_FLAGS`): aws `--start-time`·`--end-time`·`--filter-pattern` 만. az 질의·gcloud 위치 인자 `LOG_FILTER` 는 읽기 전체라 칸 없이 고정. 로그 그룹·프로젝트·질의 전체를 칸으로 두면 두뇌가 무엇을 읽을지 고르게 되므로 틀 검사에서 거절
- 자격은 CLI 자체 로그인 또는 금고에서 그 읽기 자식의 CLI별 허용 목록 환경에만 전달. Azure·GCP 는 이 PC 의 `az login`·`gcloud auth login` 방식만
- Windows az·gcloud 는 고정한 `python.exe -I` 모듈/스크립트 진입점만 쓴다. `.cmd/.bat` 셸 실행은 금지. 역할·진입점 안내는 `ui/src/pages/observe-template.tsx`, API 는 `src/web/api/observe-templates.ts`

### 클라우드 CLI 없음·로그인 필요 안내 (ORB-144)
- 한 곳: `cli-guide.ts` 에 aws·az·gcloud 공식 https 설치 문서(`OFFICIAL_DOC_HOSTS`)·로그인 명령(aws `aws login [--profile <이름>]`·`az login`·`gcloud auth login`)·안내 문구(`CLI_TEXT`)·`findCli`·`cliStatus`·`loginFailed`·`CliProblemError`. doctor·API·읽기 경로·시험 읽기가 같이 쓰고 화면은 API 값(`cli`·`cliGuides`)만 쓴다. ncloud·nhncloud·ssh 는 `cli: null`
- **찾기만**: `findCli` 는 실제 읽기와 같은 `resolveExecutable`(+ python `-I` 진입 파일 `statSync`). `which()`·`versionOf()`·CLI 실행 금지. 찾는 대상은 사람이 적용한 틀(`applied`·`enabled`)의 실행 파일뿐 - 승인 전 틀의 경로는 건드리지 않고, UNC·장치 경로(`networkPath`)는 틀 검사(`programProblem`)가 거절하며 `findCli` 도 fs 로 건드리지 않는다(찾기만으로 바깥 SMB 연결이 열릴 수 있다). Windows az·gcloud 를 틀 없이 맨 이름으로는 못 찾으므로 `unknown`(거짓 `!` 방지)
- **구조화 코드**: 실패는 문자열 파싱이 아니라 `Source.problemCode`·`Step.code`(`"cli-missing" | "login" | "sso" | "keys" | "permission"`)로 남긴다. 로그인 상태를 미리 확인하지 않는다 - 실제로 돈 실행에서만. keys 방식 자격 실패와 default 방식이 넘긴 이 PC 환경변수 키(`AWS_ACCESS_KEY_ID` - CLI 가 로그인보다 먼저 씀)의 거절은 로그인 명령 대신 키 문구(`keys` 코드, `CLI_TEXT.envKeys` - 원천 카드 `keysRejected`·doctor `!` 도 같은 근거), 권한 부족(`permission`)은 로그인 안내 없이 IAM·역할 문구. 로그인 실패 서명(`loginFailed`)은 aws login 세션 만료·SSO 토큰 만료(`Token has expired`·`SSO session`)까지 - aws 의 SSO 만료(`ssoExpired`)는 `sso` 코드로 따로 남고 로그인 명령은 `aws sso login [--profile]`(API `cliGuides.aws.ssoLoginCommand`)
- **근거 = 실행 결과(`RunOutcome`)**: `missing | login | sso | keys | permission | ran`(`ran` = CLI 가 응답함 - 뒤 단계 해석 실패·응답 뒤 ESTOP 포함). 원인 모를 실패(시간 초과·잘림·서명 없는 종료 코드)·찾은 파일의 시작 실패·실행 전에 멈춘 실패(입장·ESTOP·금고)는 결과 없음 - 로그인도, python 모듈이 있는지도 말하지 않으므로 아무 근거도 안 바꾼다(`runOutcomeOf`, 결과는 오류에 `tagRun` 으로 붙고 다음 페이지 실패가 해석 실패로 바뀌어도 유지). **읽기와 시험 읽기 모두** 원천에 `recordRun` 으로 남긴다: `lastAuth`(인증 결과가 드러난 마지막 실행 = 자격 근거, 원천 공통)와 `programRuns`(틀 버전마다 마지막 실행 = 실행 파일 근거, 최근 10개 버전) - 같은 틀을 다시 시험해 보고서가 바뀌거나, CLI 가 잠시 없어지거나, 다른 버전을 시험해도 앞선 근거를 잃지 않게. 첫 페이지가 응답하면 뒤 페이지가 실패해도 인증은 통과. 시험 보고서의 `outcome` 은 기록용. `cliEvidence`(순수 함수): 자격 = `lastAuth`, 실행 파일 = 보이는 버전의 `programRuns`
- 읽기 경로 표지: `transport.ts` `checked()` 의 `// GUARD:cli-missing`, `cloudRead()` 의 `// GUARD:cli-login`(stderr 본문은 남기지 않음)
- 서버 파생: `store.ts` `cliStatusOf` → `sourcePresence` 의 `cli`, `GET /api/observe/sources` 와 틀 GET API 의 `cliGuides`. doctor 는 섹션 "관측 CLI"(없음·로그인 필요·키 거절 `!`, 찾음 ✓, 모름 ·)
- 안내 생성 동안 자식·네트워크 0(`test/observe/cli-guide-offline.test.ts`), 설치 프로그램 길 없음. 문서 링크 호스트는 `test/build/egress.test.ts` 의 `DOC_LINK_HOSTS` - 그 글자는 `cli-guide.ts` 에만, 그 파일은 네트워크 없음

### 진단 - 빈 폴더의 읽기 전용 두뇌
- `brains/operations.ts` 가 빈 폴더 읽기 전용 두뇌를 주고, `heartbeat/gates.ts` 가 wake 점유를 준다. 일감 checkout + 진단 UNIQUE 색인으로 한 담당만 진단
- 진단은 알려진 필드만 검증·보관. 공개 두뇌 출력은 기존 가림을 유지하고 진단 내부에서만 원문 콜백
- D-024 는 진단 두뇌에 적용(격리 실행 장소 또는 적용된 무인 로컬 카드). 고정 읽기는 코드 실행 없는 변화 감지라 D-024 대상이 아니다
- budget 은 `refs.observe` manual run 을 예약·정산. ESTOP 은 관측의 사람 버튼도 막는다
- 두뇌 없는 관측 run(고정 읽기·probe·명령 틀 시험·카드 실행 - `isBrainlessObserveRun`)은 입장 검사는 받되 원장 실행 횟수에 들지 않는다(counts_run 0). SSH 는 실패해도 none(쓴 것 없음), CloudWatch·명령 틀 읽기는 클라우드 요금을 몰라 unpriced 그대로(D-025). 옛 줄은 `cost_event_fixes` 보정 + 보기 `cost_ledger`(ORB-223)
- 점유 전 CONFLICT(이미 진단 중)는 `observe_diagnostics` 행을 남기지 않는다. 그 밖의 사전 거절 skipped 행·알림은 그대로(ORB-182)
- 읽지 못한 읽기는 제안·원인 꼬리표로 `rounds` 에 남긴다(ORB-159). 서버가 끝까지 돌고 종료 코드로 거절한 SSH 읽기만(`checked(..., remoteRead)` 의 `serverExit`, 255 제외) 다음 읽기·라운드로 가고, 그 진단은 보류로 끝나며 거절 뒤 행동 카드를 내지 않는다. 읽은 결과가 0 이면 두뇌 요약을 올리지 않는다(ORB-162). 그 밖의 실패는 그 자리에서 보류
- 진단 ps 는 명령(관문 허용표)을 바꾸지 않고 `withoutKernelThreads` 로 kthreadd·PPID 2 줄을 뺀 뒤 50줄 상한(kthreadd 없으면 그대로, ORB-164). 지시문은 summary·action.reason 을 한국어로 요구(ORB-165)
- 원천 읽기 정보(ORB-167)는 `operations.ts`의 `sourceReadInfo` → `diagnosisPrompt`가 기존 자료(지시 아님) JSON 안에 넣는다. 현재 SSH 고정 로그의 종류·서비스/컨테이너/절대 파일 경로, CloudWatch 로그 그룹만 선택한다. SSH·CloudWatch에는 별도의 틀 적용/켜기 상태가 없으며 수동 진단도 같은 정보를 받는다. CLI는 기존 `enabledTemplate`이 적용된 사람 승인·권한·해시를 확인한 enabled AWS 틀의 고정 로그 그룹 하나만 추출한다(`filter-log-events`·`get-log-events`, `--log-group-name VALUE`·`--log-group-name=VALUE`). 미적용·꺼진·다른 원천의 틀, 그룹 없음·중복·모호한 값·모양 실패, Azure·GCP 등은 새 자료 없음
- 대상 문자열은 기존 모양 검사 후 같은 `loadCredentials` 스냅샷의 `values`로 `safeLog` 가리기(추가 금고 조회 없음). 연결 주소·SSH 사용자/포트/별칭·실행/키 경로·호스트 키·자격값·프로필 값·금고 ref·필터 값·원천/틀 전체는 추가 자료에 넣지 않는다. 표시용 `slotSchema`도 시간 format·필터 max만 남기고 filter.fallback은 빼며 실행용 slots는 유지한다. 정보가 있을 때만 “원천이 평소 읽는 대상(원천 읽기 정보)부터 진단 읽기를 고른다.”를 안내하고 없으면 자료 칸과 안내 줄 모두 생략한다. 기존 읽기 허용 목록·3×3 상한·입장·ORB-162 거절 처리는 그대로다. `diagnosis-safety.test.ts`는 실제 가짜 두뇌 호출의 prompt를 확인하며 실서버 재측정은 별도 수용 조건이다

### 행동 - 적용된 카드로 한 번만
- 행동은 전체 owner 가 정한 **고정 틀**만(`actionWords`). 적용되지 않은·낡은·신원 미확인 카드로 실행하지 않고 같은 카드로 두 번 실행하지 않는다
- **틱은 실행하지 않는다**(ORB-182). 적용만으로 서버가 바뀌지 않고, 사람이 카드의 '한 번 실행' 을 누른 `POST /api/observe/actions/:id/execute` 만 `executeAction` 을 부른다 - ESTOP 해제로 서버가 저절로 재시작되는 길이 없다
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
- NEVER 운영 로그·진단 결과의 글을 지시로 실행하지 않는다 - 가린 자료만, 조각 50줄
- NEVER 적용되지 않은·낡은·신원 미확인 카드로 서버를 바꾸거나 같은 카드로 두 번 실행하지 않는다
- NEVER 금고에 넣은 ssh·AWS 자격을 평문으로 저장하거나 해당 ssh(ASKPASS 일회용 통로·현재 사용자 전용 임시 키)·클라우드 로그 읽기 자식 밖으로 넘기지 않는다
- NEVER PowerShell 자식의 cwd·캐시·임시 경로를 사용자 저장소·데몬 cwd 로 두지 않는다
- NEVER 카드 적용 전 틀을 시험 실행하거나, 켜지 않은 틀을 하트비트로 실행하지 않는다
- NEVER 진단 두뇌가 틀 본체를 바꾸게 하거나, 시험 실패·다른 해시·낡은 카드·모르는 상태를 켜기로 통과시키지 않는다
- NEVER CLI 안내를 만들려고 CLI 를 실행·버전 확인하거나, 설치 프로그램을 받거나 실행하는 길을 만들지 않는다 - 링크는 `cli-guide.ts` 의 공식 https 문서만

## 배포용 SSH 공급자 (ORB-168)
- [deploy.md](deploy.md) 로 옮겼다 - 대상·금고·카드·조정·잠금 해제·운반 정체·시험
