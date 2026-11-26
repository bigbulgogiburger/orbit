# 비밀 · 금고 · 자식 환경

> 참조 시점: 자식 프로세스(검사·두뇌·리뷰·보조 도구)를 띄우거나, 트래커·알림 창구·서버 관측·배포의 인증을 저장·사용하거나, 로그·화면·DB 에 바깥 글이나 사람이 붙여 넣은 글을 남길 때
> 갱신 트리거: `ENV_ALLOW`·`SECRET_NAME`·`HOST_OR_ORBIT`·`MODEL_KEY_NAMES`·`TOKEN_SHAPES` 가 바뀔 때, 금고 백엔드·ref 규칙·`Vault` 메서드(`getMany` 등)가 바뀔 때, 가리기 제공자(`registerSecretValues`)·Orbit 로그인 값 가리기(`maskOrbitAuth`)가 바뀔 때, 새 비밀 저장 방식이 생길 때(D-003 개정 필요)

## 개요
- 스캔 경로: `src/runner/secrets.ts`, `src/vault/index.ts`, `src/brains/env.ts`·`secrets.ts`, `src/tracker/secrets.ts`, `src/observe/secrets.ts`·`credentials.ts`, `src/gateway/store.ts`·`index.ts`, `src/deploy/credentials.ts`, `src/runner/powershell.ts`, `src/core/auth-secrets.ts`(Orbit 로그인 값), `src/core/hooks.ts:52`(`registerSecretValues`), `src/web/patch-secrets.ts`(변경 보기의 설정 비밀)
- 원칙: 비밀 **값**은 DB·감사·오류·화면·로그에 남기지 않는다. 남기는 것은 환경변수 **이름** 또는 OS 금고 **ref** 뿐(D-003 2026-11-10)
- 금고가 없으면 평문으로 대신 저장하지 않는다(`createMemoryVault` 는 시험 주입 전용, 자동 대체 저장소 아님)

## 어떤 방식을 쓰나 (선택 기준)
| 상황 | 방식 | 저장되는 것 | 코드 |
|------|------|-------------|------|
| 알림 창구(telegram·slack·webhook) | 환경변수 이름 | `secretEnv` 이름만(webhook 외 필수) | `src/gateway/store.ts:192` |
| 트래커 env 방식(GitLab·Jira) | 환경변수 이름 | 이름만 | `src/tracker/` |
| 트래커 token 방식(GitHub·GitLab·Jira) | OS 금고 | ref `tracker/<id>/token\|email` | `tracker/secrets.ts:11` |
| 서버 관측 ssh·AWS 자격(명령 틀 포함) | OS 금고 | ref `observe/<sourceId>/<field>`(password·key·passphrase·access-id·secret-key·session-token) | `observe/secrets.ts` |
| 두뇌 모델 API 키 | OS 금고 또는 이름 허락 | `brain/<이름>/api-key/<24자리 nonce>` ref 또는 `envAllow` 이름. 구독 토큰은 명시한 Claude Code 자식 환경만 | `brains/secrets.ts`·`auth.ts`·`env.ts` |
| AI 리뷰 모델 키 | 이름 허락 | 리뷰 프로필의 `env` 이름(두뇌 금고 값은 안 감) | `runner/agents.ts` |
| GitHub(gh 로그인) | gh 자체 저장소 | 없음 - token 방식은 gh 를 부르지 않는다 | `tracker/github*.ts` |
| Jenkins 배포 대상(ORB-168) | OS 금고 | ref `deploy/<id>/username\|token` - 자세한 것은 [deploy.md](deploy.md) | `deploy/credentials.ts:10` |
| Orbit 로그인 링크·세션·CSRF | 저장 안 함 | 로그인 토큰은 `web_tokens` 에 sha256 해시만, 세션·CSRF 는 데몬 메모리만 | `web/auth.ts`·`core/auth-secrets.ts` |

- 비밀 넣기·바꾸기·지우기는 **전체 owner 만**. 트래커·관측 원천을 떼면 금고 항목도 지운다(실패는 감사·경고)
- 설정 요청과 비밀 요청은 분리한다(관측). 작업마다 자격값을 한 번 읽어 인증과 가림에 같이 쓴다
- 클라우드 CLI 틀 원천(ORB-143)은 한정 예외: `childEnv` 뒤 그 읽기 자식에만 CLI별 허용 목록 이름으로 금고 값을 대입하거나 CLI 로그인 설정 위치를 전달한다. `HOST_OR_ORBIT`·`forwardBlockReason`·`childEnv` 는 바꾸지 않는다. Azure·GCP 는 CLI 로그인만, 값은 제안·카드·DB·오류·화면에 남기지 않는다.
- 병합 뒤 원격 push(ORB-199)도 한정 예외: `src/merge/push.ts` 의 `ls-remote`·`push` 두 자식에만 부모의 `SSH_AUTH_SOCK`(ssh 에이전트 소켓 경로, 비밀 값 아님)을 있을 때 그대로 더한다 - 없으면 macOS·Linux ssh-agent 로그인이 늘 실패한다. `childEnv` 허용 목록은 넓히지 않고, `GIT_ASKPASS`·`SSH_ASKPASS`·`GIT_SSH_COMMAND`·모델 키·구독 토큰은 넘기지 않는다. 값은 로그·감사·응답에 쓰지 않는다

## 핵심 패턴

### 자식 환경 = 허용 목록 (`src/runner/secrets.ts:82` `childEnv`)
```ts
// 허용 목록(PATH·TEMP·HOME·APPDATA…)만 + 비밀 모양 이름은 빼고 + 표식
if (!allow.has(name.toUpperCase()) || isSecretName(name)) continue;
out.NoDefaultCurrentDirectoryInExePath = "1"; // head 가 npm.cmd 를 심는 길 차단
out.GIT_NO_REPLACE_OBJECTS = "1";             // 자식 안의 git 도 replace refs 를 따르지 않는다
```
- `SECRET_NAME`: TOKEN·SECRET·PASSW·PASSPHRASE·CREDENTIAL·API_KEY·PRIVATE_KEY·ACCESS_KEY·`AUTH`(단 `GIT_AUTHOR_*` 제외, `AUTHORIZATION` 은 잡음)·CONNECTION_STRING·`*_URL`·`*_URI`·`*_DSN`·`*_PW`
- `forwardBlockReason(name)`(`secrets.ts:68`): `HOST_OR_ORBIT` 접두(`secrets.ts:52` - ORBIT·GH·GITHUB·GITLAB·GL·CI·BITBUCKET·AZURE_DEVOPS·SYSTEM_ACCESSTOKEN·NPM·NODE_AUTH·YARN·GIT·SSH·AWS·GCP·GOOGLE_APPLICATION·AZURE_CLIENT·AZURE_TENANT·DOCKER·KUBE·VAULT·JIRA·ATLASSIAN·SLACK·TELEGRAM·DISCORD·MATTERMOST)는 **어떤 자식에도** 안 넘김. 구독 토큰도 일반 관문에서는 막고, `subscriptionTokenAllowed`로 받는 쪽을 확인한 Claude Code 두뇌·리뷰만 예외다. 나머지 비밀 이름은 `MODEL_KEY_NAMES` 명시 목록만
- `USER`(사용자 이름, 비밀 아님)도 넘긴다 - 맥 Claude Code 가 키체인 로그인을 계정 이름으로 찾아서, 없으면 로그인돼 있어도 "로그인 안 됨"이 된다(ORB-216). `LOGNAME` 은 실측상 필요 없어 넘기지 않는다
- 정책 검사 러너(`orbit check`)의 자식·검사 컨테이너에는 모델 키도 넘기지 않는다. 러너의 git 호출도 같은 허용 목록 환경

### 금고 (`src/vault/index.ts`, #109)
- `app.vault`: `status/set/get/delete` + 선택 `getMany`(아래). 백엔드 Windows CurrentUser DPAPI 암호문(홈의 `vault/`, 사용자 전용 ACL)·macOS `security -i`·Linux `secret-tool`
- 값은 OS 도구 **stdin** 으로만 - 인자·환경·로그·임시 평문 파일 금지. 허용 목록 환경·고정 실패 문장·실패 시 저장 거절
- ref: 소문자·숫자·`/_-`, 160자 이하(`validateRef`). 값 64KB 이하
- 한 금고의 OS 도구 호출은 한 줄로 세운다(DPAPI 파일 겹침은 스크립트가 `Again` 으로 100ms 간격 재시도). 줄 약속은 끝남만 잇고 읽은 값을 다음 호출까지 붙잡지 않는다(#435 리뷰). 작업·자기 시험이 실패하면 `VAULT_FAIL_HOLD_MS`(30초) 동안 닫힘(줄 서 있던 작업도 자식 0) → status 자기 시험으로 회복(#113 - DPAPI 덮어쓰기 백업 경로는 `[NullString]::Value`)
- DPAPI 는 호출마다 `<home>/vault-tmp/use-*` 임시 폴더를 만들어 `powershellEnv` 의 HOME·APPDATA·TEMP 로 주고 끝나면 지운다. 스크립트는 `-EncodedCommand`, 요청(op·항목 이름의 sha256·값)은 stdin JSON
- 도구가 아예 없으면 `status` 가 `{ok:false, reasonCode:"vault_tool_missing"}`, 작업은 UNAVAILABLE + `detail.reason:"vault_tool_missing"`(#412) - "잠깐 잠김" 과 "설치 필요" 를 화면이 가른다. 어느 쪽이든 평문 대체는 없다
- 여러 항목 읽기 `getMany(refs, stop?)`(#435, `vault/index.ts:269`): 결과는 refs 순서로 값 · `null`(없음) · `undefined`(못 읽음). 못 읽음을 없음으로 바꾸지 않는다. 고르는 법:

| 상황 | 쓰는 것 | 까닭 |
|------|---------|------|
| 읽기만 하는 목록(배포 대상 목록 등) | `getMany` - Windows 는 PowerShell **한 번**(항목마다 `<n> ok <base64>\|missing\|error` 한 줄, 모양이 어긋나면 전체 실패로 닫힘), macOS·Linux 는 항목마다 `get` 을 차례로 + 항목 사이마다 `stop` 확인 | 대상 2개 목록이 5초 넘던 것을 1~1.6초로. 끊긴 요청(`clientGone`)은 남은 항목의 도구를 띄우지 않는다 |
| 쓰기 길(토큰 넣기·지우기·대상 고치기)의 사전 읽기 | `get` 을 하나씩 | 한 칸이라도 못 읽으면 금고가 30초 닫히고 그 쓰기는 HOLD - 칸 단위로 느슨한 것은 읽기 목록뿐 |
| `getMany` 가 없는 금고(시험 가짜) | 부르는 쪽이 `get` 을 차례로 | 선택 메서드라서 |
- 여러 항목 읽기에서 항목 파일 하나가 reparse point(링크)면 `get` 과 같이 통째 실패로 닫힌다. 한 항목의 `error` 줄은 그 항목만 확인 불가(닫지 않음)
- 금고 값을 쓰는 곳은 금고 전용 OS 도구의 표준 입출력과 그 트래커의 HTTP 인증 머리, 관측 ssh(ASKPASS 일회용 통로·현재 사용자 전용 임시 키)·aws 로그 읽기 자식, 배포 Jenkins 의 HTTP 인증([deploy.md](deploy.md)), 아래 ORB-195 모델 본 실행 경로다(각 기능의 한정 전달)

### 가리기
- `secretValues(env)` → `outputMasker(values)`: 부모 환경의 비밀 값(4자 이상, 숫자만 된 값 포함, true·none 류 낱말 제외)을 JSON 이스케이프 8겹까지 가린다(`maskSecrets`) - 자세한 규칙·한계는 [runner.md](runner.md) "변경 시 주의사항"
- 트래커 응답·저장·알림에는 그 트래커의 금고 값도 `outputMasker` 로 가린다. 관측 로그는 JSON 구조를 읽은 뒤 문자열 값만 가린다([observe.md](observe.md))
- 고르는 법: 저장·표시·반환으로 **나가는** 글이면 `outputMasker`(12자 창 조각까지 가림), 판정용 비교(가려지는지 확인) 같은 내부 호출만 `maskSecrets` - 새 `maskSecrets(` 호출은 `test/runner/mask-egress-lint.test.ts` 허용 목록에 까닭과 함께 올려야 통과한다
- 가리기 제공자(#415, `src/core/hooks.ts:52`): 모듈이 `registerSecretValues(name, app => 값들)` 로 자기 비밀 값을 내놓으면 `secretValues(app.env, registeredSecretValues(app))` 를 쓰는 검사 로그(`runner/check.ts`)·관측 로그·정기 일(`heartbeat/routines.ts`)·CLI 안내가 같이 가린다. 지금은 알림 창구(`gateway/index.ts` - 배송과 같은 설정 값)만 등록한다. 모듈끼리 import 하지 않는 경계를 지키는 길이다
- `TOKEN_SHAPES`(값을 몰라도 모양으로): gh·github_pat·glpat·sk-·AKIA·Slack xox·Telegram 봇 토큰(`bot<숫자>:<30자+>`, 주소 안에서도, #415)·Bearer
- Orbit 로그인 값(#413·#415, `src/core/auth-secrets.ts` `maskOrbitAuth`·`orbitAuthMasker`): 붙여 넣은 로그인 링크·`orbit_sid_<port>=`·`x-orbit-csrf:` 값과, 아직 안 쓴 로그인 토큰(해시로 대조)·살아 있는 세션 값(`registerSessionSecrets`)을 가린다. 사람 글을 저장하기 전(되묻기 `humanText`·이슈·카드 입력은 해시 전에), 옛 대화·이슈·승인 제목은 **읽어 내보낼 때**(저장된 원본은 그대로), 트래커 요약, 웹 데몬 오류 로그(`safeDiagnostic`). 웹 쪽 쓰임은 [web-api.md](web-api.md)
- 변경 보기 patch(#366·#394·#411, `src/web/patch-secrets.ts` `blobLineMask`): 환경 비밀 값 가리기에 더해, 설정 파일의 비밀 이름 키(`SECRET_ASSIGNMENT_NAME` - password·secret·token·api key·private key·passphrase…)의 값과 개인 키 블록(`-----BEGIN … PRIVATE KEY-----`)을 blob 양쪽 문맥을 읽어 줄 단위로 가린다. 닫힘을 확인하지 못한 여러 줄 값은 끝까지 가리고(`[가림: 설정 비밀]`), 문맥을 못 읽으면 `[가림: 문맥 미확인]`. 소스 코드 파일은 왼쪽이 식이라 이름을 못 읽으면 설정으로 짐작하지 않는다(비밀 이름 키·개인 키는 그래도 가림)
- 설정 거절 글(모델·창구·트래커·관측·배포)은 붙여 넣은 값을 되풀이하지 않고 칸 위치만 말한다(#412)
- PowerShell 자식(DPAPI·관측 ACL·ASKPASS 컴파일)의 cwd·캐시·임시 경로는 Orbit 개인 폴더로 고정(`src/runner/powershell.ts`)

## 의존성 & 관계
- `childEnv` 를 쓰는 곳: 러너 검사·git, 두뇌(`brainEnv`), 리뷰 에이전트, 금고 도구, 관측 자식
- 바깥 배송(알림)은 데몬만, CLI 는 남기기만. 카드 본문은 창구로 내보내지 않는다
- 공개 경계표(`docs/data-boundary/boundary-table.md`)가 "누가 보고·어디에 남고·열쇠는 누가 갖는지"를 공개 약속으로 적는다 - 저장 방식을 바꾸면 표도 다시 고정

## 변경 시 주의사항
- NEVER 호스트·Orbit 인증 토큰(GitHub 토큰, Orbit 로그인·세션 토큰 등)을 어떤 자식에도(보조 프로세스 포함) 넘기지 않는다
- NEVER 알림 창구·트래커·관측의 비밀 값을 DB·감사·오류·화면에 남기지 않는다 - 이름 또는 금고 ref 만
- NEVER 금고 실패 때 평문(디스크·메모리) 대체 저장으로 넘어가지 않는다
- NEVER 금고 값을 명령 인자·환경변수·임시 평문 파일로 OS 도구에 넘기지 않는다 - stdin 만
- NEVER `MODEL_KEY_NAMES` 에 접두사 규칙을 넣지 않는다 - 이름을 하나하나 적는다(모르는 비밀 이름은 막는 fail-closed)
- NEVER 금고에서 못 읽은 값(`undefined`·UNAVAILABLE)을 "없음"(`null`)으로 바꾸지 않는다 - 목록은 확인 불가로 보이고, 쓰기 길은 HOLD
- NEVER 사람이 붙여 넣은 글을 `humanText`·`maskOrbitAuth` 없이 저장·내보내지 않는다 - Orbit 로그인 링크·쿠키·CSRF 가 DB 나 로그에 남는다
- NEVER 새 비밀 값을 가리려고 다른 기능 모듈을 import 하지 않는다 - `registerSecretValues` 로 등록한다
- 한계: `.npmrc` 처럼 파일에 든 토큰은 환경변수가 아니라 가릴 수 없다

## Jenkins 배포 금고 (ORB-168)
- [deploy.md](deploy.md) 로 옮겼다 - 대상·금고·카드·조정·잠금 해제·운반 정체·시험


## ORB-195 모델 키의 한정 전달
- 전체 owner 만 키를 넣고 바꾸고 지운다. 입력은 8자 이상·16KB 이하·공백/제어문자 없음. sk-ant-oat 로 시작하는 구독 토큰은 거절한다. 금고가 없으면 평문 대체 없이 UNAVAILABLE 과 환경변수 이름 방식을 안내한다.
- 한 실행에서 한 번 읽은 스냅샷은 그 모델 CLI 본 실행의 고정 환경변수 하나, 또는 API 직접 두뇌의 HTTP 인증 머리에서만 쓴다. 부모 환경·인자·파일·프롬프트·DB·감사·응답·알림에는 값이 없다. 출력·오류·결과는 같은 스냅샷을 기존 가리기 목록에 더한다.
- Windows 에서는 Orbit 자신의 출발대 프로세스 메모리(고정 LAUNCHER 의 IPC 메시지)를 거쳐 그 두뇌 CLI 의 환경변수로 간다. .cmd 래퍼라면 그 셸도 같은 실행 줄기다. 출발대 초기 환경에는 키가 없고 stdout/stderr/파일에 환경을 쓰지 않는다. 이 줄기 밖의 검진·버전·종료·진단·신뢰 감시·다른 두뇌·리뷰·검사 자식에는 금고 키를 넘기지 않는다. macOS·Linux 는 모델 CLI 를 직접 띄우는 자식 환경에 넣는다.
- CODEX_API_KEY 는 MODEL_KEY_NAMES 의 명시 이름 하나로 추가했다. cli-login 은 이 목록의 모든 이름을 차단한다. vault-key 의 이름은 종류·API 제공자에 따라 고정되고 구독 토큰 이름으로 바꿀 수 없다.

- ORB-195 FIX4 - 구독 토큰(`CLAUDE_CODE_OAUTH_TOKEN`) 전달 허용: 사용자가 이름을 적은 claude-code + env 두뇌의 **Claude Code 실행 파일 자신이 뜨는 모든 실행**(본 실행, `--version` 검진·지문, 읽기 전용 확인 실행)과 그 본 실행을 띄우는 Orbit 런처·docker·ssh 래퍼다. 사용자가 이름을 적고 cli의 basename이 claude·claude.exe·claude.cmd인 리뷰 프로파일의 리뷰 실행에도 전달한다. ssh는 로컬 ssh 자식 환경까지만 가고 원격으로 보내는 코드는 없다(사용자 ssh 설정의 SendEnv는 사용자 몫). auth 없는 옛 Claude 행도 허락한 이름을 유지해 env로 읽는다.
- 구독 토큰 전달 금지: 실행 파일 찾기 도구(where/which), 정책 검사 러너(`orbit check`)의 자식·검사 컨테이너, 다른 종류 두뇌(codex·API 직접·fake), cli-login·vault-key 방식, Orbit이 직접 띄우는 도구 자식, 데몬의 브라우저 환경, API 직접 두뇌의 `options.keyEnv`, 시크릿 저장소(`sk-ant-oat` 거절)다. 찾기 도구에는 env 방식으로 허락한 모델 키도 주지 않는다.
- 방식 차이: vault-key의 키는 **모델을 실제로 부르는 실행**(본 실행과 읽기 전용 확인의 모델 실행 - 둘 다 `runBrain`을 거친다)에만 가고 `--version`·찾기 같은 보조 실행에는 안 간다. env 방식(구독 토큰 포함)은 그 CLI의 보조 실행에도 간다. 여기서 “검사 자식”은 정책 검사 러너의 자식·검사 컨테이너를 뜻하며 Claude Code 자신의 검진·확인 실행을 뜻하지 않는다.
- 받아들이는 위험(F2): containsVaultKey는 키 전체가 되돌아온 사고를 멈추는 보조 장치다.
  키를 받은 API 서버가 키 일부·변형을 도구 호출로 돌려 파일이나 다음 요청에 쓰게 하는 것은 막지 못한다.
  그 서버는 인증 머리로 이미 키 전체를 갖고 있으며 조각·인코딩 검사는 경계가 되지 못한다.

### 모델 금고 항목의 불변식 (FIX2)

1. 금고 항목 하나는 **한 번의 키 넣기**가 **한 번만** 쓴다. 다른 넣기가 같은 이름에 쓰는 일은 없다.
2. `brains.key_ref = R` 인 행은 "R 을 예약한 순간의 목적지(`keyDestination`)와 지금 목적지가 같다". 목적지가 바뀌는 저장은 같은 tx 에서 `key_ref` 를 NULL 로 만든다.
3. **지우는 것은 "내가 만든 ref / 같은 tx 에서 뗀 ref / 작업을 시작하며 행에서 읽어 둔 ref의 선행 삭제"뿐이다. 이름으로 '지금 것'을 지우는 코드는 없다. 행에서 ref를 떼는 것(NULL·다른 ref로 바꾸기)은 그 ref의 금고 삭제가 성공한 뒤에만 한다.** 쓰기 실패 뒤 삭제를 확인하지 못하면 예약 ref를 유지하고 remaining 감사를 남긴다. 나중에 다시 넣기·키 지우기·두뇌 지우기·목적지 변경이 그 ref를 정리한다. 경합으로 프로필 tx가 새로 발견해 분리한 ref의 사후 정리는 4번 예외다.
4. 가리키는 행 없이 값 든 금고 항목이 남을 수 있는 예외는 **다른 연결과의 경합에 (죽음 또는 금고 삭제 실패)가 겹칠 때**다. 경합 중 소유권을 잃은 자기 ref의 늦은 쓰기와 프로필 tx가 분리한 새 ref의 사후 정리가 해당한다. 쓰기 실패 시 자기 ref 삭제가 성공하면 행을 NULL로 만들고, 삭제를 확인하지 못하면(저장소 닫힘 포함) ref를 유지한다. 삭제 성공 뒤 DB 갱신 실패는 값 없는 참조만 남겨 닫힌다. 상세 수용 위험은 dev-guide에 기록한다.
