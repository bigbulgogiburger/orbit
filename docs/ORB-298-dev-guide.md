# ORB-298 — 명령 틀 만들기 대화가 맥 경로를 받게 (UAT44 H-26·S51)

맥 데몬에서 AWS '클라우드 CLI(명령 틀)' 만들기 대화가 `/opt/homebrew/bin/aws` 를 받지 않고 'Windows 실행 파일 경로와 workspace id 가 필수'라며 거절하던 것을 고친다. 정적 검사·카드·판정(HOLD)은 그대로 — 두뇌에게 주는 지시문만 바꾼다.

## 원인 (코드 확인)
- `src/observe/template-draft-format.ts` 의 `TEMPLATE_INSTRUCTIONS` 가 클라우드·OS 와 상관없이 한 덩어리: "클라우드·리소스 이름·**workspace id**·리전·**Windows 실제 실행 경로**가 없으면 사람에게 묻는다" + az·gcloud 의 `python.exe` 진입점. 그래서 맥 AWS 대화에서도 두뇌가 Windows 경로·workspace id 를 요구했다.
- 정적 검사(`src/observe/template.ts` `programProblem`)는 이미 POSIX 절대 경로·CLI 이름을 받는다 — 어긋난 쪽은 지시문.

## 결정 (unattended — 이슈 본문 '수정 방향(권장안)' 그대로)
1. 지시문을 함수 `templateInstructions(cloud, auth, platform)` 로: 이 원천의 클라우드 하나와 데몬 OS 만 말한다. 맥·리눅스는 CLI 이름 또는 POSIX 절대 경로(예 `/opt/homebrew/bin/aws`)·prefix `[]`, ".exe 나 Windows 경로를 요구하지 않는다". Windows 만 실제 실행 파일 절대 경로·`.cmd/.bat` 금지·az/gcloud python 진입점.
2. 물을 칸은 클라우드별 표 `ASK_FIELDS`(template.ts): AWS 리전·로그 그룹·(CLI 로그인이면) 프로필, Azure workspace id·KQL 질의, GCP 프로젝트·로그 필터. "여기 없는 칸은 묻지 않는다".
3. 같은 규칙 표: 지시문의 읽기 동사·허용 옵션·칸 자리·키 환경 이름·실행 파일 예를 정적 검사가 쓰는 `READ_VERBS`·`FLAGS`·`SLOT_FLAGS`·`KEY_ENV`·`EXE_EXAMPLES` 에서 꺼낸다. 예는 `programProblem` 통과를 시험으로 묶는다.
4. AWS 프로필을 틀에 담을 길: aws 허용 옵션에 `--profile` 을 더한다(고정 인자로만 — 칸 자리 표 `SLOT_FLAGS` 엔 없으므로 진단 두뇌가 고를 수 없음). 금고 키 원천에는 못 넣는다 — AWS CLI 는 `--profile` 이 있으면 환경 키를 버리고 프로필 자격을 쓰므로, 정적 검사(env 매핑 + `--profile` → `profile` 항목 실패)·카드 발급(원천 인증이 키면 거절)·실행(`templateRead`, 원천 인증이 나중에 키로 바뀐 경우) 세 곳에서 막는다(Codex r1).

## DoD
- D1 타입 검사 · D2 새 시험 `test/observe/orb298-template-rules.test.ts` + 건드린 기존 시험(template-draft·template-check·template-ui·template-card·template-verify) · D3 위반 주입: 지시문에 옛 'workspace id·Windows 실제 실행 경로' 줄을 되돌리면 ORB-298 시험이 실패 · D4 샤드 배정 · D5 결정 문서·공개 경계표 안 건드림
- 화면 소스는 안 바꿈(화면의 'Windows 진입점 안내' 접힘 상자는 Windows 사용자용 안내로 그대로) → web/ 다시 빌드 없음.

## 확인 기록
- 재현 안 됨 항목: 없음 — 옛 지시문 문구로 원인 확인.
- 시험: 새 `orb298-template-rules` 5건(금고 키+`--profile` 거절 포함 · 맥·리눅스 AWS 지시문 금지 문구 없음 · 지시문 동사/옵션/칸이 정적 검사 표와 같음 · 맥 경로+프로필 틀 정적 검사 통과/프로필 칸은 거절 · 가짜 두뇌 대화가 POSIX 경로 제안을 정적 검사 통과까지). 기존 template-draft 21·template-check 20·template-ui 18·template-card 17·template-verify 42 하나씩 초록.
- 위반 주입(D3): 옛 줄 "클라우드·리소스 이름·workspace id·리전·Windows 실제 실행 경로가 없으면 사람에게 묻는다." 를 지시문에 되돌리면 ORB-298 시험이 실패(종료 1) — 사본 복구.
- 실제 Codex 확인(2026-11-15 맥, codex-cli 0.169.0 · gpt-6.1-sol, 빈 폴더·읽기 전용, 이 가지의 `templateInstructions("aws","cli-login","darwin")`): 1턴 'aws 는 /opt/homebrew/bin/aws, 로그 그룹, 리전, ERROR' → 프로필만 되물음(Windows 경로·workspace id 요구 없음) · 2턴 '기본 프로필' → `program.exe "/opt/homebrew/bin/aws"`·`filter-log-events`·`--region`·`--log-group-name`·칸 3개·`nextToken` 제안, `checkTemplate` 통과. 처음 2턴 제안은 filter max 1024 로 정적 검사(상한 256)에 걸려, 지시문에 같은 표의 `FILTER_MAX` 를 넣고 다시 돌려 통과.
- 리뷰: Codex r1 MAJOR 1(금고 키 원천에 `--profile` 이 들어가면 금고 키 대신 로컬 프로필 자격으로 읽음) → 확인·고침(정적 검사·카드·실행 세 곳, 시험 추가) → 델타 PASS.
