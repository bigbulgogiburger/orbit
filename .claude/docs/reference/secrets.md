# 비밀 · 금고 · 자식 환경

> 참조 시점: 자식 프로세스(검사·두뇌·리뷰·보조 도구)를 띄우거나, 트래커·알림 창구·서버 관측의 인증을 저장·사용하거나, 로그·화면에 바깥 글을 남길 때
> 갱신 트리거: `ENV_ALLOW`·`SECRET_NAME`·`HOST_OR_ORBIT`·`MODEL_KEY_NAMES` 가 바뀔 때, 금고 백엔드·ref 규칙이 바뀔 때, 새 비밀 저장 방식이 생길 때(D-003 개정 필요)

## 개요
- 스캔 경로: `src/runner/secrets.ts`, `src/vault/index.ts`, `src/brains/env.ts`, `src/tracker/secrets.ts`, `src/observe/secrets.ts`·`credentials.ts`, `src/gateway/store.ts`, `src/runner/powershell.ts`
- 원칙: 비밀 **값**은 DB·감사·오류·화면·로그에 남기지 않는다. 남기는 것은 환경변수 **이름** 또는 OS 금고 **ref** 뿐(D-003 2026-10-20)
- 금고가 없으면 평문으로 대신 저장하지 않는다(`createMemoryVault` 는 시험 주입 전용, 자동 대체 저장소 아님)

## 어떤 방식을 쓰나 (선택 기준)
| 상황 | 방식 | 저장되는 것 | 코드 |
|------|------|-------------|------|
| 알림 창구(telegram·slack·webhook) | 환경변수 이름 | `secretEnv` 이름만(webhook 외 필수) | `src/gateway/store.ts:186` |
| 트래커 env 방식(GitLab·Jira) | 환경변수 이름 | 이름만 | `src/tracker/` |
| 트래커 token 방식(GitHub·GitLab·Jira) | OS 금고 | ref `tracker/<id>/token\|email` | `tracker/secrets.ts:11` |
| 서버 관측 ssh·AWS 자격(명령 틀 포함) | OS 금고 | ref `observe/<sourceId>/<field>`(password·key·passphrase·access-id·secret-key·session-token) | `observe/secrets.ts` |
| 두뇌·리뷰에 모델 API 키 | 이름 허락 | 프로필 `envAllow`(리뷰는 프로파일 `env`)의 이름 | `brains/env.ts` |
| GitHub(gh 로그인) | gh 자체 저장소 | 없음 — token 방식은 gh 를 부르지 않는다 | `tracker/github*.ts` |

- 비밀 넣기·바꾸기·지우기는 **전체 owner 만**. 트래커·관측 원천을 떼면 금고 항목도 지운다(실패는 감사·경고)
- 설정 요청과 비밀 요청은 분리한다(관측). 작업마다 자격값을 한 번 읽어 인증과 가림에 같이 쓴다
- 클라우드 CLI 틀 원천(ORB-143)은 한정 예외: `childEnv` 뒤 그 읽기 자식에만 CLI별 허용 목록 이름으로 금고 값을 대입하거나 CLI 로그인 설정 위치를 전달한다. `HOST_OR_ORBIT`·`forwardBlockReason`·`childEnv` 는 바꾸지 않는다. Azure·GCP 는 CLI 로그인만, 값은 제안·카드·DB·오류·화면에 남기지 않는다.

## 핵심 패턴

### 자식 환경 = 허용 목록 (`src/runner/secrets.ts`)
```ts
// 허용 목록(PATH·TEMP·HOME·APPDATA…)만 + 비밀 모양 이름은 빼고 + 표식
if (!allow.has(name.toUpperCase()) || isSecretName(name)) continue;
out.NoDefaultCurrentDirectoryInExePath = "1"; // head 가 npm.cmd 를 심는 길 차단
out.GIT_NO_REPLACE_OBJECTS = "1";             // 자식 안의 git 도 replace refs 를 따르지 않는다
```
- `SECRET_NAME`: TOKEN·SECRET·PASSW·PASSPHRASE·CREDENTIAL·API_KEY·PRIVATE_KEY·ACCESS_KEY·`AUTH`(단 `GIT_AUTHOR_*` 제외, `AUTHORIZATION` 은 잡음)·CONNECTION_STRING·`*_URL`·`*_URI`·`*_DSN`·`*_PW`
- `forwardBlockReason(name)`: `HOST_OR_ORBIT` 접두(ORBIT·GH·GITHUB·GITLAB·CI·NPM·GIT·SSH·AWS·DOCKER·VAULT·JIRA·SLACK·TELEGRAM…)는 **어떤 자식에도** 안 넘김. 비밀 모양 이름은 `MODEL_KEY_NAMES`(ANTHROPIC_API_KEY·OPENAI_API_KEY·CLAUDE_CODE_OAUTH_TOKEN 등 이름을 하나하나 적은 목록)만
- 검사(check) 자식에게는 모델 키도 넘기지 않는다. 러너의 git 호출도 같은 허용 목록 환경

### 금고 (`src/vault/index.ts`, #109)
- `app.vault`: `status/set/get/delete`. 백엔드 Windows CurrentUser DPAPI 암호문(홈의 `vault/`, 사용자 전용 ACL)·macOS `security -i`·Linux `secret-tool`
- 값은 OS 도구 **stdin** 으로만 — 인자·환경·로그·임시 평문 파일 금지. 허용 목록 환경·고정 실패 문장·실패 시 저장 거절
- ref: 소문자·숫자·`/_-`, 160자 이하(`validateRef`). 값 64KB 이하
- 한 금고의 OS 도구 호출은 한 줄로 세운다(DPAPI 파일 겹침은 스크립트가 `Again` 으로 100ms 간격 재시도). 작업·자기 시험이 실패하면 `VAULT_FAIL_HOLD_MS`(30초) 동안 닫힘(줄 서 있던 작업도 자식 0) → status 자기 시험으로 회복(#113 — DPAPI 덮어쓰기 백업 경로는 `[NullString]::Value`)
- 금고 값을 쓰는 곳은 금고 전용 OS 도구의 표준 입출력과 그 트래커의 HTTP 인증 머리, 관측 ssh(ASKPASS 일회용 통로·현재 사용자 전용 임시 키)·aws 로그 읽기 자식뿐(호스트 토큰 규칙의 한정 예외)

### 가리기
- `secretValues(env)` → `outputMasker(values)`: 부모 환경의 비밀 값(4자 이상, 숫자만 된 값 포함, true·none 류 낱말 제외)을 JSON 이스케이프 8겹까지 가린다(`maskSecrets`) — 자세한 규칙·한계는 [runner.md](runner.md) "변경 시 주의사항"
- 트래커 응답·저장·알림에는 그 트래커의 금고 값도 `outputMasker` 로 가린다. 관측 로그는 JSON 구조를 읽은 뒤 문자열 값만 가린다([observe.md](observe.md))
- PowerShell 자식(DPAPI·관측 ACL·ASKPASS 컴파일)의 cwd·캐시·임시 경로는 Orbit 개인 폴더로 고정(`src/runner/powershell.ts`)

## 의존성 & 관계
- `childEnv` 를 쓰는 곳: 러너 검사·git, 두뇌(`brainEnv`), 리뷰 에이전트, 금고 도구, 관측 자식
- 바깥 배송(알림)은 데몬만, CLI 는 남기기만. 카드 본문은 창구로 내보내지 않는다
- 공개 경계표(`docs/data-boundary/boundary-table.md`)가 "누가 보고·어디에 남고·열쇠는 누가 갖는지"를 공개 약속으로 적는다 — 저장 방식을 바꾸면 표도 다시 고정

## 변경 시 주의사항
- NEVER 호스트·Orbit 인증 토큰(GitHub 토큰, Orbit 로그인·세션 토큰 등)을 어떤 자식에도(보조 프로세스 포함) 넘기지 않는다
- NEVER 알림 창구·트래커·관측의 비밀 값을 DB·감사·오류·화면에 남기지 않는다 — 이름 또는 금고 ref 만
- NEVER 금고 실패 때 평문(디스크·메모리) 대체 저장으로 넘어가지 않는다
- NEVER 금고 값을 명령 인자·환경변수·임시 평문 파일로 OS 도구에 넘기지 않는다 — stdin 만
- NEVER `MODEL_KEY_NAMES` 에 접두사 규칙을 넣지 않는다 — 이름을 하나하나 적는다(모르는 비밀 이름은 막는 fail-closed)
- 한계: `.npmrc` 처럼 파일에 든 토큰은 환경변수가 아니라 가릴 수 없다

## Jenkins 배포 금고 (ORB-168)
deploy/<targetId>/username·token은 app.vault.set/get/delete로만 저장·조회한다. vault/index.ts는 변경하지 않는다. 금고 전용 OS 도구 stdin/stdout은 D-003의 기존 한정 예외이며, 이를 두뇌·검사·리뷰·SSH/ASKPASS·터널·정리 자식으로 넓히지 않는다. Jenkins Basic은 Orbit의 HTTP 헤더에서만 만들고 URL/query/쿠키/crumb fallback은 없다. 공개 오류는 고정 코드이며 request/response/Error 객체를 직렬화하지 않는다. 시험은 금고 도구/모의 Authorization 양성 대조와 DB/WAL/SHM·감사·카드·run·SSE·다른 자식의 원문/Basic 0을 구별한다.

배포 카드 저장 전에는 문자열 값만 검사한다(JSON 키 제외). 토큰 원문·base64(token)·username:token·base64(username:token)와 각 URL 표현을 차단/가림 목록에 둔다. 공개 사용자 이름 자체는 카드 차단 목록에서 빼되 로그 가림에는 남긴다. root 같은 이름이나 토큰과 같은 JSON 키만으로 정상 발급을 막지 않는다.

운반 정체 해시는 HTTPS origin 또는 SSH peer·고정 키/지문·원격 loopback 포트에 묶고 Jenkins username/token·SSH auth/금고 판을 넣지 않는다. 모든 인증 GET/POST는 현재 정체와 고정 값을 보내기 직전에 비교한다. 관측에서 새 키를 확인했어도 기존 배포의 고정 값이 바뀌지 않으며, 불일치는 인증 요청 없이 TRANSPORT_IDENTITY_CHANGED/HOLD로 남긴다.
