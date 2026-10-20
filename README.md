# Orbit (가칭)

확인된 범위와 빈틈이 붙은 결정·확인만 사람에게 오게 하는 로컬 프로그램입니다.
내 PC 에서 돌고, GitHub·GitLab 같은 호스트가 없어도(git 만 있어도) 씁니다.

- 확정한 변경(git tree)을 내 PC 에서 직접 검사하고 영수증을 남깁니다. 시험이 전부 건너뛰어졌거나 실패를 가렸으면 통과로 치지 않습니다.
- 결정 카드로 "머지해도 되나"를 묻습니다. 효력은 **적용된** 답에만 있고, 변경이 바뀌면 옛 답은 만료됩니다.
- 프로젝트 담당 에이전트(claude·codex 같은 내 PC 의 AI CLI)에게 일을 맡길 수 있습니다. AI 의 "지적 없음"은 승인이 아닙니다.
- 화면은 `127.0.0.1` 에만 뜹니다. Orbit 이 바깥으로 보내는 요청은 사람이 켠 것뿐입니다 — 알림 창구·트래커, Orbit 두뇌(모델 API), ssh 실행 장소. 두뇌로 쓰는 AI CLI(`claude`·`codex` 등)는 그 CLI 가 스스로 네트워크를 씁니다.

## 필요한 것

- Node.js 22.13 이상, git
- 선택: 두뇌로 쓸 AI CLI(`claude`, `codex` 등) — 없으면 검사·결정 카드·머지 게이트만 씁니다
- 선택: Docker — 사람이 누르지 않은 자동 검사·위임을 격리해서 돌릴 때

Codex CLI 0.162.1은 쓰기 가능한 새 저장소에서 실행하면 사용자 `~/.codex/config.toml`에 그 저장소의 `trusted` 항목을 남길 수 있습니다. 위임 작업공간이 git worktree이면 본 저장소에 신뢰가 남습니다. 이후 대화형 Codex가 그 저장소의 프로젝트 설정을 읽고 신뢰된 폴더로 다룰 수 있습니다. Orbit은 로컬 Codex 실행 전후를 읽기 비교해 해당 경로의 변경을 실행 기록과 알림에 남깁니다(동시 실행의 원인은 확정하지 못합니다). 설정을 읽거나 해석하지 못한 경우도 알리며, 원격 Codex의 설정은 확인하지 못합니다. `orbit doctor`는 이름이 Orbit 시험·위임 경로로 보이는 기존 항목을 보여 줍니다. 항목을 지울지는 사용자가 정하며 Orbit은 사용자 설정을 자동 수정하지 않습니다.

## 띄우기

```bash
# 묶음 파일(orbit-<버전>.tgz)로 바로
npx --yes ./orbit-0.1.0.tgz up

# 또는 설치해서
npm install -g ./orbit-0.1.0.tgz
orbit --version          # 버전 확인
orbit up --detach        # 뒤에서 돌고 창은 돌아옵니다
orbit open               # 브라우저 로그인 링크(한 번 쓰는 링크, 10분)
orbit down               # 내리기
```

Windows에서는 tgz가 있는 폴더에서 `./orbit-0.1.0.tgz` 상대 경로로 실행하세요. `D:\…\orbit-0.1.0.tgz` 같은 절대 경로를 바로 넘기면 npm이 그 파일을 실행 파일로 보아 압축 프로그램 같은 파일 연결로 열고 Orbit이 뜨지 않을 수 있습니다. 다른 폴더에서는 `npx --yes --package "<tgz 경로>" orbit up`을 쓰세요. npm은 상대 경로 위쪽에 `package.json`이 있으면 그 폴더를 기준으로 경로를 풀므로 위치를 확인하세요.

로그인 링크는 터미널에만 나옵니다. 웹은 `http://127.0.0.1:4747` 이고 `--port` 로 바꿀 수 있습니다.

## 외부 인터넷 없이(폐쇄망) 설치

런타임 의존성이 0 인 순수 JS 묶음이라, OS·CPU 종류와 상관없이 같은 파일 하나를 씁니다. Node.js 22.13 이상과 git 은 그 PC 에 미리 있어야 합니다.

1. 인터넷이 되는 곳에서 묶음 파일(`orbit-<버전>.tgz`)을 받고, 배포한 쪽이 알려 준 sha256 값을 같이 챙깁니다. 서명은 아직 없습니다 — sha256 대조로 확인합니다.
2. 묶음 파일만 옮긴 뒤, 폐쇄망 PC 에서 값이 같은지 봅니다.

   ```bash
   certutil -hashfile orbit-0.1.0.tgz SHA256    # Windows
   sha256sum orbit-0.1.0.tgz                     # Linux (macOS 는 shasum -a 256)
   ```

3. 설치합니다. 받을 의존성이 없어서 공개 npm·github.com·CDN 에 요청하지 않습니다.

   ```bash
   npm install -g --offline ./orbit-0.1.0.tgz
   ```

4. `orbit doctor` 로 준비 상태를 봅니다 — Node·git·설정 폴더·데몬·두뇌·리뷰 에이전트·실행 장소, 그리고 **바깥으로 보낼 수 있는 곳**(사람이 켠 알림 창구·트래커·Orbit 두뇌·ssh·docker 이미지 레지스트리, 설치된 AI CLI). 비밀은 환경변수 이름과 있음/없음만 보입니다. 설정 값은 바꾸지 않고 바깥에 요청하지 않으며(설정 폴더에 DB 가 없으면 빈 DB 를 만듭니다), 두뇌·리뷰 AI CLI 는 찾기만 하고 실행하지 않습니다. ✕ 가 있으면 종료 코드 1 입니다(`--json` 도 있습니다).
5. docker 실행 장소를 쓰면, docker 는 이미지가 그 PC 에 없을 때 레지스트리에서 받으려 합니다. 폐쇄망에서는 이미지를 `docker save`·`docker load` 로 미리 넣어 두세요.

## 처음 해 볼 것

```bash
orbit repo add .                 # 이 저장소를 승인(승인한 저장소에서만 검사 명령을 돌립니다)
orbit check run                  # 확정한 변경을 임시 작업공간에서 검사하고 영수증을 남김
orbit card issue                 # 결정 카드 발급
orbit card answer approve        # 사람이 터미널에서 직접 답(파이프·에이전트가 돌린 명령은 받지 않음)
orbit card apply                 # 최신성을 다시 확인하고 적용
orbit merge gate                 # 머지 게이트 판정(0 통과 · 1 보류)
```

검사 규칙은 `orbit policy pin` 으로 고정한 것이 있으면 그것을, 없으면 저장소의 `.orbit/policy.json` 을 **base 커밋**에서 읽어 씁니다. 바뀐 쪽(head)의 규칙은 읽지 않습니다.

모든 명령은 `orbit --help` 에 있습니다.

## 외부 트래커

프로젝트에 GitHub Issues·GitLab(사용자가 정한 자체 설치 주소)·Jira Cloud 를 붙여 이슈를 일감으로 가져옵니다. 제목·본문과 외부 열림/닫힘은 트래커가 원본이고, Orbit 의 실행 담당·상태는 Orbit 에 남습니다. 외부 본문은 자료로만 보이며 실행하지 않습니다.

트래커 화면에서 **종류 → 인증 방식 → 토큰** 순서로 고릅니다. GitHub 은 `owner/name`, GitLab 은 사이트 주소와 프로젝트 경로, Jira Cloud 는 사이트 루트 주소와 프로젝트 키 또는 JQL 하나를 적습니다. 같은 종류도 트래커마다 다른 계정을 쓸 수 있습니다.

- GitHub: 이 PC 의 `gh auth login` 그대로 또는 토큰 입력.
- GitLab: 공개 프로젝트는 인증 없음, 비공개 프로젝트는 토큰 입력.
- Jira Cloud: 이메일과 API 토큰을 각각 입력.

비밀 입력·바꾸기·지우기는 **전체 owner 만** 합니다. 값은 OS 금고(Windows CurrentUser DPAPI·macOS 키체인·Linux Secret Service)에 저장하고 Orbit DB 에는 참조 이름만 둡니다. 저장 뒤에는 있음/없음만 보입니다. 트래커를 떼면 금고 항목도 지우며, 지우지 못하면 경고를 표시합니다. 금고를 쓸 수 없는 PC 는 화면의 이유를 확인하고 GitHub 은 gh 로그인, GitLab·Jira 는 **환경변수 이름(고급)** 방식을 고릅니다.

```sh
orbit tracker add github --project <프로젝트-id> --repo owner/name --auth token
orbit tracker add gitlab --project <프로젝트-id> --base-url https://gitlab.example.com --path group/project --auth token
orbit tracker add jira --project <프로젝트-id> --base-url https://example.atlassian.net --project-key EXAMPLE --auth token
# --project-key 대신 --jql 'project = "EXAMPLE" ORDER BY key ASC' 도 됩니다.
orbit tracker secret set <트래커-id>               # 숨김 입력, 파이프면 표준 입력 한 줄
orbit tracker secret set <Jira-트래커-id> --field email
orbit tracker secret clear <트래커-id> [--field token|email]
orbit tracker probe <트래커-id>       # 인증·서버 정보 확인
orbit tracker sync <트래커-id>        # 지금 가져오기
```

비밀 값을 명령줄 인자로 적지 마세요. CLI 는 값 인자를 거절합니다. 고급 환경변수 방식은 `--auth env --token-env ORBIT_…`(Jira 는 `--email-env ORBIT_…` 도)로 이름만 적고, 실제 값은 `orbit up` 을 띄운 셸에 둡니다. 기존 연결은 그대로 동작합니다. GitHub 토큰 방식은 `api.github.com` 의 REST API 만 사용하고 토큰을 gh 자식에게 넘기지 않습니다. doctor 의 전송 대상 목록에도 이 주소가 표시됩니다.

Jira 에는 **GET 읽기 요청만** 보냅니다. 사용자가 정한 사이트에서 `/rest/api/3/myself`·`/rest/api/3/serverInfo`(프로젝트 키 방식이면 `/rest/api/3/project/<키>` 도) 를 확인하고, 현재 검색 경로 `/rest/api/3/search/jql` 의 `nextPageToken` 으로 페이지를 넘깁니다. 다른 사이트로 넘기는 응답은 따라가지 않습니다. `orbit doctor` 에 이 사이트가 바깥으로 보낼 수 있는 곳으로 표시됩니다. Jira 댓글·상태 쓰기와 Server/Data Center 는 지원하지 않습니다.

이슈 키·링크·외부 담당자를 함께 보이고, ADF 본문은 평범한 글로 바꿔 64KB 까지만 저장합니다. 인증 이메일·토큰은 가져온 글과 결과에서도 가립니다. 모든 페이지를 읽고 필수 칸을 확인한 뒤 한 번에 반영하며, 실패·속도 제한·깨진 응답·20쪽 상한이면 일감은 그대로 두고 이유를 남깁니다. 페이지 상한에 닿으면 프로젝트나 JQL 범위를 줄이세요. Jira Cloud 는 틀린 인증을 익명으로 보고 검색에 빈 결과를 줄 수 있어, 가져오기마다 검색 전에 로그인된 계정(프로젝트 키 방식이면 프로젝트까지)을 먼저 확인하고 아니면 실패로 남깁니다. JQL 방식에서 프로젝트 이름이 틀리면 Jira 가 빈 결과를 돌려줄 수 있으니 처음 가져온 건수를 확인하세요. 매번 필터 전체를 읽으므로 닫힘을 확인하려면 JQL 에 상태 제한을 넣지 마세요. 필터에서 사라진 이슈는 닫혔다고 추측하거나 지우지 않습니다.

## 데이터는 어디에

- 설정·DB: Windows `%APPDATA%\orbit`, 그 밖은 `~/.config/orbit`(`XDG_CONFIG_HOME` 이 절대 경로면 그 아래). `ORBIT_HOME`(절대 경로)으로 바꿀 수 있습니다.
- 검사 영수증·결정 기록: 각 저장소의 `.git/orbit` 안.
- 트래커 토큰·Jira 인증 이메일: OS 금고에만 값이 있고 DB 에는 참조 이름만 있습니다. 금고가 없으면 환경변수 **이름** 방식입니다. Windows 는 Orbit 홈의 `vault/` 아래에 현재 사용자만 접근할 수 있는 DPAPI 암호문을 둡니다.
- 알림 창구 비밀은 환경변수 **이름**만 적어 두고 보낼 때 읽습니다.

## 안전 원칙

- 모르면 보류(HOLD)입니다. 검사 결과를 모르거나, 두뇌가 멈췄는지 확인하지 못했거나, 예산·가격을 모르면 통과로 치지 않습니다.
- 검사 자식 프로세스에는 토큰·모델 키를 넘기지 않습니다. 두뇌에는 프로필에서 이름으로 허락한 모델 키만 넘깁니다.
- 사람이 누르지 않은 코드 실행(자동 검사·위임)은 격리된 실행 장소나 적용된 "무인 로컬 실행 허용" 카드가 있어야 돕니다.
- 받은 바깥 변경(PR·MR)의 코드는 사람이 그 head 커밋을 읽고 믿는다고 확인할 때만, 그 커밋만 검사합니다(`orbit check run --trust-external <커밋>`·화면의 확인 창). 자동 검사·정기 점검·위임은 바깥 코드를 돌리지 않고, 호스트가 보고한 "성공"은 Orbit 의 통과·승인이 아닙니다.
- 원격 텔레메트리는 없습니다 — 사용 통계·업데이트 확인·오류 보고를 보내지 않습니다(`orbit doctor` 의 `telemetry: none`).

## 라이선스

`package.json` 의 license 칸은 MIT 입니다. 아직 비공개 저장소라 LICENSE 파일은 없습니다.

## 서버 관측 (ORB-52)

사이드바 **관측**에서 전체 owner 가 원천·프로젝트·관측 에이전트를 고릅니다. SSH 별칭 또는 주소·포트·사용자 + agent·키 파일(PEM 등)·붙인 키·비밀번호를 지원합니다. 비밀 인증은 #109 금고가 주입되지 않았다면 막힙니다. **서버 지문 보기 → 서버 관리자와 대조 → 지문 확인·저장 → 연결·읽기 확인** 순서로 진행합니다. 확인 전에는 못 읽음입니다.

Windows SSH 가 키 권한을 거절하면 사용자 키 파일 권한을 직접 확인하거나 원천의 SSH 실행 파일에서 Git 의 ssh 같은 절대 경로를 고르세요. Orbit 은 사용자 키 파일 권한을 바꾸지 않습니다. 붙인 키는 현재 사용자만 읽는 임시 파일로 만들고 호출 뒤 지웁니다. 암호 인증은 OpenSSH 8.4 이상과 SSH_ASKPASS_REQUIRE=force 를 요구합니다. sudo -n 은 기본 끔이며 전체 owner 만 켭니다. 고정 명령만 sudo 로 실행하며 NOPASSWD 만 지원하고 sudo 비밀번호는 받지 않습니다.

CloudWatch 는 aws CLI 의 logs filter-log-events 로 **읽기만** 합니다(프로필·기본 환경 자격·금고 접근 키). AWS 변경·배포와 이 PC 로그 수집은 없습니다. SSH 는 POSIX 셸 서버에서 journalctl·docker logs·tail 고정 명령만 읽습니다. 하트비트·수동 probe 모두 예산·ESTOP 을 거칩니다. 읽지 못한 것을 에러 없음으로 표시하지 않습니다.

같은 프로젝트의 같은 에러는 일감 한 장으로 묶고 비밀을 가린 조각 **총 50줄·8,000자 이내**만 보관합니다. 닫힌 에러가 다시 오면 같은 일감을 다시 엽니다. 일감에서 담당 선택 근거·진단 자료·행동 카드를 봅니다. 진단 두뇌는 격리 장소 또는 적용된 무인 로컬 카드가 필요하며 최대 3라운드입니다. 서버 행동은 전체 owner 가 정한 재시작 틀 안에서 **적용된 사람 승인 카드 한 장당 한 번** 실행합니다. ESTOP 은 읽기·진단·행동을 모두 막습니다. 코드 수정은 기존 위임·검사·리뷰·카드·로컬 머지 게이트로 진행합니다.

CLI: `orbit observe source add --config <공개 JSON 파일>`, `source list|probe|scan-host|confirm-host|configure|remove`, `orbit observe tick`, `orbit observe action list|set` (`orbit observe --help`). 비밀 값은 CLI 파일·argv 대신 웹의 금고 입력 칸을 사용하세요. `orbit doctor` 에서 SSH 후보 버전과 사용자가 정한 SSH 대상·CloudWatch 리전 logs 를 봅니다. 바깥 통신은 이 사용자 지정 주소로만 보냅니다. 실제 서버 UAT 는 별도이고 CloudWatch 는 가짜 aws 시험 범위입니다.
