# ORB-195 서버 개발 가이드

## 요구

사용자가 두뇌를 직접 만들고 고치고 지우며, CLI 구독 로그인·OS 금고 API 키·기존 환경변수 이름 방식을 고를 수 있어야 한다. 사용자 종류는 Claude Code·Codex·API 직접 세 가지다. 시험용 fake 는 명시한 개발 모드에서만 허용한다. 기존 에이전트가 쓰던 내장 이름은 사용자 프로필로 한 번 이관한다.

근거는 D-003·D-005의 2026-11-10 승인 내용과 구현 BRIEF 본문·덧붙임 1이다. 화면과 배포 산출물은 이번 서버 작업 범위 밖이다. 커밋·push·전체 테스트 게이트는 하지 않는다.

## 설계

### 프로필·이관·참조

`brains`의 기존 첫 마이그레이션은 유지하고 `key_ref`, 이관 표식 표를 덧붙인다. 모든 실제 프로필의 `builtin`은 false다. `ORBIT_DEV=1`을 앱 생성 시 한 번 읽어 개발 모드를 정하며, 실행 중 환경 교체·웹·DB로 바꾸지 않는다. 개발 모드에서만 저장 없는 `fake`를 제공한다.

이관은 살아 있는 `agents.brain`, 끝나지 않은 `skill_drafts.brain`, `observe_template_drafts.data.brain`에서 옛 다섯 이름을 찾는다. 사용자 행은 보존하고 누락된 사용 이름만 원래 프로필로 만든다. `brain.migrate`는 이름 목록만 기록하고 DB마다 한 번이다. `review_brain`은 `agents.json`의 별도 리뷰 프로필 이름 공간이므로 이관·삭제 참조에서 제외한다.

삭제를 막는 것은 살아 있는 에이전트의 `brain`뿐이다. `retired` 에이전트, 실행·비용·읽기 전용 확인·감사 이력, 대화와 적용 전 착수 카드는 삭제를 막지 않는다. 뒤 실행에서 두뇌가 사라졌으면 HOLD와 쉬운 이유를 돌려준다. 착수 카드는 적용 직전 두뇌·지문을 다시 확인한다. 지원 종료된 옛 종류는 표시·삭제만 허용한다.

### 인증·금고

| 방식 | 동작 |
|---|---|
| `cli-login` | Claude·Codex가 직접 저장한 로그인을 쓴다. `envAllow`의 모델 키·로그인 토큰 이름은 저장 때 거절하고 실행 때도 차단한다 |
| `vault-key` | 매번 새 OS 금고 항목 `brain/<이름>/api-key/<24자리 nonce>`를 예약한다. 행의 ref를 한 번 읽어 전달과 출력 가리기에 같이 쓴다 |
| `env` | 기존 `envAllow` 이름 허락. 부모 셸에서 허락한 이름만 읽는다 |

옛 행은 모델 키 이름을 허락했으면 env, 그렇지 않으면 CLI 종류는 cli-login, API 직접은 env로 읽는다. Claude의 금고 이름은 `ANTHROPIC_API_KEY`, Codex는 `CODEX_API_KEY`, API 직접은 제공자에 따라 `ANTHROPIC_API_KEY` 또는 `OPENAI_API_KEY`다. 구독 토큰 이름으로 바꿀 수 없다. Codex 이름은 [공식 문서](https://learn.chatgpt.com/docs/config-file/environment-variables#authentication-and-network)와 CLI 도움말을 확인했다. 진짜 키 인증 성공은 미확인이다.

키 입력은 8자 이상·16KB 이하·공백/제어문자 없음이며 `sk-ant-oat` 구독 토큰은 거절한다. 값이 프로필 설정에 이미 들어 있어도 거절한다. 금고가 없거나 실패하면 평문 대체 저장·동일 이름 셸 값 대체를 하지 않는다. `createMemoryVault`는 시험 주입에만 쓴다.

같은 App 안에서는 이름별로 직렬화한다. 프로세스 사이에는 키를 넣을 때마다 `randomBytes(12)`의 24자리 hex nonce로 새 ref를 만들며, 한 항목은 한 번의 키 넣기만 한 번 쓴다. `key_ref = R`인 행의 목적지는 R 예약 당시와 같아야 한다. 목적지(종류·auth.mode·keyEnvOf의 고정 이름·cli·location·options.api·options.baseUrl)가 바뀌는 프로필 저장은 같은 SQLite 쓰기 트랜잭션에서 참조를 NULL로 만든다. orbit의 생략된 api는 anthropic으로, 다른 종류의 api·baseUrl은 null로 비교하며 모델·label·timeout은 목적지가 아니다. API·CLI는 `saveBrainWithSecrets`·`deleteBrainWithSecrets`를 쓰고 낮은 동기 저장·삭제도 키 정리 우회를 거절한다.

키 넣기 순서는 행·값 검사 → 금고 status → 캡처한 옛 ref 삭제 → `profile`·`updated_at` 조건부 UPDATE로 새 ref 예약 → 그 ref에 금고 쓰기 → 트랜잭션에서 예약 소유 확인이다. 예약에 지면 현재 행을 건드리지 않는다. 쓰기 실패는 자기 ref 삭제를 먼저 시도하고, 성공한 경우에만 그 ref인 행을 NULL로 만든다. 삭제 실패·30초 금고 닫힘이면 ref를 유지하고 `brain.secret.remaining`에 ref 이름만 남긴다. 값이 남았을 수 있음을 오류로 알리고, 잠시 뒤 다시 넣거나 지우면 같은 ref를 선행 삭제한다. 확인 tx 예외도 행이 가리킨 채 자기 값만 정리하고, 소유권 상실은 자기 ref만 지운다.

저장 실패(`UNAVAILABLE`, “남았을 수 있어요”)로 답한 키라도 항목에 값이 써졌다면 저장소가 다시 열린 뒤 그 두뇌 실행에 쓰일 수 있다. 그 목적지를 위해 넣은 바로 그 키이므로 불변식 2는 지켜진다. 이 실패 경로에는 `brain.secret.set` 감사가 없고 `brain.secret.remaining`만 있다.

한계: 시크릿 저장소가 닫혔거나 고장 난 동안에는 ref가 남은 두뇌의 키 지우기·목적지 변경·방식 전환·두뇌 지우기가 `UNAVAILABLE`이다. 선행 삭제 실패가 저장을 막기 때문이다. 저장소가 다시 되면 모두 정리할 수 있다. 안내 문장 “환경변수 이름 방식을 사용하세요”는 이 상태에서는 바로 따를 수 없다. 문구 개선은 후속 작업이다.

지우는 대상은 내가 만든 ref / 같은 tx에서 뗀 ref / 작업을 시작하며 행에서 읽어 둔 ref의 선행 삭제뿐이며, 이름으로 현재 항목을 찾아 지우지 않는다. 행에서 ref를 떼는 것(NULL·다른 ref로 바꾸기)은 그 ref의 금고 삭제가 성공한 뒤에만 한다. 선행 삭제 실패는 기존 설정·참조를 유지한다. 다만 다른 연결과 경합한 프로필 tx가 새로 발견해 분리한 ref는 사후 정리하며, 그때 죽거나 삭제가 실패하는 경우는 아래 경합 수용 위험에 든다.

실행은 한 번 읽은 행의 profile에서 목적지를 검사하고 같은 행의 ref R만 읽는다. R은 한 번 쓰며 예약 때 목적지에 묶여 있으므로 실행 프로필의 목적지에 맞는 값만 사용한다. 금고 조회 뒤 행 재검사도 유지한다. 값 없는 참조는 unavailable로 닫히며, 일반적인 단독 프로세스 죽음은 DB에서 찾지 못하는 값 든 항목을 만들지 않는다.

- 수용 위험: 가리키는 행 없이 값 든 항목이 남을 수 있는 경우는 다른 연결과의 경합에 (죽음 또는 금고 삭제 실패)가 겹칠 때다. 구체적으로 소유권을 잃은 예약 ref에 늦게 값이 써진 뒤 자기 정리를 끝내지 못한 경우, 프로필 tx가 경합 중 새로 분리한 ref의 사후 삭제를 끝내지 못한 경우다. 단독 쓰기 실패 시 자기 ref 삭제가 성공하면 행을 NULL로 만들고, 삭제를 확인하지 못하면(저장소 닫힘 포함) ref를 남겨 후속 작업에서 정리할 수 있다.
- 의도된 fail-closed: 키 교체가 금고 쓰기에서 실패하면 선행 삭제로 옛 키도 없다. 오류는 키를 다시 넣도록 안내한다.
- 수용 위험: 키 교체 도중 다른 연결이 그 두뇌를 고치면 예약은 CONFLICT인데 옛 키는 이미 선행 삭제됐을 수 있다. 다른 목적지로 쓰이지 않으며 키를 다시 넣도록 안내한다.
- 호환 읽기의 차이: keyEnv가 envAllow와 맞지 않던 옛 API 직접 행은 읽을 때 keyEnv를 걸러 기본 이름으로 돈다. 그 기본 이름도 사용자가 envAllow에 허락했을 때만 값을 읽는다.
- 감사 한계: 금고 쓰기가 끝난 뒤 소유 확인 tx 전에 죽으면 키는 행에 묶여 쓸 수 있지만 `brain.secret.set` 감사는 없다.

금고 방식은 local만 지원한다. docker·ssh의 키 전달 경계를 검증하지 않았으므로 저장과 실행을 막는다. 기존 env 방식·실행 장소의 격리 경계는 유지한다.

### 값 전달·출력 경계

부모 `app.env`에 금고 값을 섞지 않는다. 실행 문맥의 스냅샷은 해당 프로필의 본 실행에서만 꺼낸다. CLI 어댑터는 본 실행에 `modelEnv`, probe·버전·격리 조회·신뢰 감시는 `brainEnv`를 사용한다. API 직접 두뇌는 HTTP 인증 머리로만 보내고 도구 명령은 `envAllow: []`를 유지한다. 체크·다른 두뇌·리뷰 프로필·보조 실행에는 금고 값을 넣지 않는다.

Windows에서는 기존 고정 출발대의 메모리 IPC 메시지와 해당 `.cmd` 셸을 거쳐 그 모델 CLI의 환경으로 간다. 출발대 초기 환경에는 키가 없다. `stream.ts`·`winjob.ts`와 Job Object 시작 순서는 변경하지 않았다. macOS·Linux는 모델 CLI를 바로 띄운다. 실행 출력·이벤트·오류·결과·세션 키·모델 필드는 기존 가리기 경로에서 같은 스냅샷으로 처리한다.

로그인 상태 조회는 모델을 부르지 않는 비동기 명령·3초 상한으로 수행한다. 상태는 로그인됨·로그아웃·확인 불가, 방식은 허용한 고정 이름만 남긴다. 개인 정보·출력 원문은 버린다. 로그아웃·키 없음은 fail, 확인 불가는 warn이다. 모델 호출이 실패하면 실제 실행은 HOLD로 남는다.

### API·CLI

목록은 기존 `readOnly`·`reviewProfiles`와 함께 `auth`, `keyPresent`, 지원 종료 표시를 준다. `/api/brains/kinds`는 종류·인증 방식·고정 이름·한 상수의 모델 제안·금고 상태를 준다. 제안 밖 유효 모델 이름도 받는다. 프로필·키 변경은 전체 owner이며 기존 세션·CSRF·Origin·Host 검사를 거친다. 키 PUT·DELETE 응답은 `{present}`뿐이다.

CLI는 `brain add|edit|rm`, `brain key set|clear`, `brain list|probe`다. 키는 인자로 받지 않고 기존 트래커의 숨김 입력·표준 입력 한 줄을 재사용한다. 잘못 준 키 명령 인자는 고정 사용법으로 거절하고 값을 오류에 되찍지 않는다.

## 바꾼 파일

- `src/brains/auth.ts`, `secrets.ts`, `login.ts`, `migration.ts`: 인증 추론·스냅샷·금고·로그인·옛 DB 이관.
- `registry.ts`, `types.ts`, `env.ts`, `output.ts`, CLI/API 어댑터, `readonly-probe.ts`: 사용자 프로필·실행·가림·지문.
- `src/core/app.ts`, `hooks.ts`, `src/org/agents.ts`: 시작 시 개발 모드와 모듈 간 두뇌 존재 검사.
- `src/web/api/core.ts`, `observe-templates.ts`, `src/cli/org.ts`, `doctor.ts`: 관리·키·목록·연결 확인.
- `src/skills/draft-runs.ts`, `src/observe/template-draft-runs.ts`: 사라진 대화 두뇌를 HOLD 처리.
- Hermes 어댑터·전용 fixture·전용 시험 제거. 공용 지문·래퍼 검증은 Claude fixture로 옮기고 나머지 단정을 유지했다.
- 공개 경계표를 코드보다 먼저 수정했다. 참조 문서·명세·백엔드 안내를 갱신했다. 결정 원본·경계표 태그·sha256 고정 절은 바꾸지 않았다.

## 시험

새 시험은 `ORB-195-` 머리표를 쓴다. `test/brains/orb195-auth.test.ts`는 종류·인증·키 전달·한 번 읽기·키 없음/실패·거절·키 정리·로그인 3상태·DB/파일 비노출·API 직접 도구 환경을 검증한다. `orb195-migration.test.ts`는 원형 프로필·실제 가짜 CLI 실행·사용자 행 보존·미사용 이름 제외·재시작 멱등을 검증한다. 웹·CLI 시험은 계약·권한·CSRF/Origin·숨김 입력을 검증한다. 기존 대화·착수 카드 시험에 삭제 후 HOLD를 더했다.

`node test/brains/orb195-mutations.probe.mjs`를 다른 시험과 겹치지 않게 단독 실행하면 구독 환경 차단, probe 키 분리, 스냅샷 가리기를 각각 약하게 바꾼 사본에서 대응 시험이 실패하는지 확인하고 원래 바이트로 복구한다. 가리기 시험은 토큰 모양 자동 가리기에 기대지 않도록 모양으로 알아볼 수 없는 가짜 값을 사용한다.

검증은 `npm run typecheck`와 지정 폴더의 `npx tsx --test --test-concurrency=2`만 사용한다. 지휘자 게이트 표식이 있으면 기다린다. 최종 폴더별 건수·초기 실패·수정·재검증은 작업 보고서에 기록한다.

## 남김

실제 모델 계정·외부 모델 호출·실제 키 인증·실제 macOS/Linux 금고는 이번 시험 범위 밖이다. 금고의 비로컬 실행은 지원하지 않는다. 공개 경계표의 새 태그·sha256 고정과 전체 통합 게이트·화면 구현은 지휘자 후속 작업이다. 배포 산출물·UI를 수정하거나 커밋·push하지 않았다.

- ORB-195 FIX4 — 구독 토큰(`CLAUDE_CODE_OAUTH_TOKEN`) 전달 허용: 사용자가 이름을 적은 claude-code + env 두뇌의 **Claude Code 실행 파일 자신이 뜨는 모든 실행**(본 실행, `--version` 검진·지문, 읽기 전용 확인 실행)과 그 본 실행을 띄우는 Orbit 런처·docker·ssh 래퍼다. 사용자가 이름을 적고 cli의 basename이 claude·claude.exe·claude.cmd인 리뷰 프로파일의 리뷰 실행에도 전달한다. ssh는 로컬 ssh 자식 환경까지만 가고 원격으로 보내는 코드는 없다(사용자 ssh 설정의 SendEnv는 사용자 몫). auth 없는 옛 Claude 행도 허락한 이름을 유지해 env로 읽는다.
- 구독 토큰 전달 금지: 실행 파일 찾기 도구(where/which), 정책 검사 러너(`orbit check`)의 자식·검사 컨테이너, 다른 종류 두뇌(codex·API 직접·fake), cli-login·vault-key 방식, Orbit이 직접 띄우는 도구 자식, 데몬의 브라우저 환경, API 직접 두뇌의 `options.keyEnv`, 시크릿 저장소(`sk-ant-oat` 거절)다. 찾기 도구에는 env 방식으로 허락한 모델 키도 주지 않는다.
- 방식 차이: vault-key의 키는 **모델을 실제로 부르는 실행**(본 실행과 읽기 전용 확인의 모델 실행 — 둘 다 `runBrain`을 거친다)에만 가고 `--version`·찾기 같은 보조 실행에는 안 간다. env 방식(구독 토큰 포함)은 그 CLI의 보조 실행에도 간다. 여기서 “검사 자식”은 정책 검사 러너의 자식·검사 컨테이너를 뜻하며 Claude Code 자신의 검진·확인 실행을 뜻하지 않는다.
- 받아들이는 위험(F2): containsVaultKey는 키 전체가 되돌아온 사고를 멈추는 보조 장치다.
  키를 받은 API 서버가 키 일부·변형을 도구 호출로 돌려 파일이나 다음 요청에 쓰게 하는 것은 막지 못한다.
  그 서버는 인증 머리로 이미 키 전체를 갖고 있으며 조각·인코딩 검사는 경계가 되지 못한다.
