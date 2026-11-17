# AWS 종단 시험 + UAT — 처음부터 (Windows 에서 다시 하기)

> 2026-11-16 기준 · main `c5c3522` 이후. 맥에서 2026-11-14~16 에 실제로 돌린 순서를 그대로 적었다.
> 비밀 값(열쇠·토큰·로그인 링크)은 여기 없다 — **사람이 직접** 만들고 넣는다(Claude 는 만들거나 입력하지 않는다).
> 도구·설정 파일은 저장소 `e2e/` 에 있다(`e2e/README.md`). 지금 진행 상태는 맨 끝 9절.

## 0. 무엇을 확인하나 — 우리가 정한 가정 10단계

| # | 가정 | Orbit 에서 이렇게 된다 | 확인 결과(맥) |
|---|------|------|------|
| 1 | AWS 계정이 있다 | 프로필 `orbit` · 리전 `ap-southeast-2`(조직 정책상 이 리전만 열림) | ✓ |
| 2 | EC2 가 켜져 있다 | Terraform 으로 t3.micro 1대(스왑 2GB) · 보안 그룹은 내 IP/32 만 · 예산 $40 | ✓ |
| 3 | 배포한다 | EC2 안 Jenkins(127.0.0.1:8080) job `orbit-e2e-deploy` ← Orbit **배포 카드**(사람이 승인·적용) | ✓ 빌드 #2~#17 |
| 4 | 에이전트 몇 개(개발·모니터링) | `dev-lead`(담당·모델 codex) · `ops-watch`(운영·모델 codex) | ✓ |
| 5 | 실제로 에러를 띄운다 | 시범 앱에 일부러 넣은 결함을 `curl` 로 부른다 → journald 에 `ERROR …` 줄 | ✓ |
| 6 | 이슈가 만들어져야 한다 | **모니터링 소스**이 5분마다 SSH 로 저널을 읽어 같은 에러를 지문으로 묶어 **이슈** 하나 | ✓ (#331 로 '1ms' 같은 숫자 차이도 한 이슈) |
| 7 | Jira 에 만들거나, 연결 안 되어 있으면 자체적으로 | 트래커 연결 + 「새 이슈 내보내기」를 켜면 Jira·GitHub·GitLab 에도 이슈(#236). 없으면 Orbit 이슈만 | 자체 이슈 ✓ · Jira 는 토큰이 없어 BLOCKED |
| 8 | 에이전트가 자동으로 나눠서 처리 | 모니터링 이슈 → 진단(ops-watch) → 리드 「스스로 집기」 → 착수 카드 → 담당에게 **위임**(후보 branch·검사·AI 리뷰·결정 카드) | ✓ |
| 9 | 머지하고 배포할 때 승인 받는지 | 결정 카드(머지)·배포 카드 모두 **적용된** 사람 답만 효력. 접수만으로는 아무 일도 안 일어남 | ✓ |
| 10 | 개발 건도 위와 같이 | 에이전트와 채팅 → 이슈 → 위임 → 같은 카드·승인 흐름 | ✓ |

## 1. Windows 준비물

| 무엇 | 메모 |
|---|---|
| Git Bash · git · Node 22.13+ · Python 3 · `sqlite3` CLI | 이 문서의 셸 명령은 전부 Git Bash 기준(`~` = `C:\Users\<나>`) |
| `gh` (GitHub CLI) | `gh auth login` 은 **사람이** |
| AWS CLI v2 · Terraform 1.x · OpenSSH | `aws login --profile orbit`(또는 `aws configure sso`)은 **사람이** — 바깥 터미널에서 |
| Docker Desktop | 무인 실행 환경(격리)용. 없으면 '무인 로컬 실행 허용' 카드로 대신한다 |
| Claude Code + 플러그인 `caseworker@caseworker`(0.5.1) | 이슈 등록 `/caseworker:new` · 처리 `/caseworker:issue` · 커밋 관문 |
| UAT 스킬 | `git clone https://github.com/bigbulgogiburger/uat ~/.claude/skills/uat` |
| Codex CLI (`codex login` 은 사람이) | Orbit 모델. Claude Code 모델도 된다 |
| Aside CLI (브라우저 UAT) | **Windows 지원 여부를 먼저 확인**(`aside guide`). 안 되면 Playwright MCP 로 같은 레인 스크립트를 옮긴다 |
| (선택) Herdr | 맥에서는 데몬·레인을 Herdr pane 에 띄웠다. Windows 에 없으면 터미널 탭 여러 개로 같은 역할 |

## 2. 폴더 배치 (도구가 이 경로를 가정한다)

```
<저장소>                         예: D:\orbit  (맥의 ~/development/orbit)
~/development/orbit-e2e/         ← 저장소 e2e/aws 를 복사 + .secrets/(열쇠, git 밖)
~/development/orbit-uat/         ← 저장소 e2e/uat 의 tools·lane-guide·uat.config 를 복사
    homes/fresh/  runs/  work/  secrets/
~/development/orbit-wt/UAT43     ← 측정 빌드 worktree(이름만 UAT43, 내용은 그 회차 커밋)
~/.config/orbit                  ← e2e 데몬 홈(기존 데이터 서버)
```

- 저장소가 `~/development/orbit` 이 아니면 `tools/build.sh`(R=…)·`tools/checkpr.sh`(cd …)의 경로 한 줄을 고친다.
- `uat.config.example.json` → `~/development/orbit-uat/uat.config.json` 으로 복사하고 `repo`·`runs_dir` 를 맞춘다.

## 3. 1~2단계 — AWS 와 EC2

```bash
cd ~/development/orbit-e2e
mkdir -p .secrets && ssh-keygen -t ed25519 -N "" -f .secrets/admin   && ssh-keygen -t ed25519 -N "" -f .secrets/observe
# (사람) aws login --profile orbit
cd infra && terraform init && terraform apply -var my_ip=$(curl -s https://checkip.amazonaws.com)
```

1. `.secrets/ssh_config` 를 만든다: `Host e2e` · `HostName <EC2 공인 IP>` · `User ec2-user` · `IdentityFile ~/development/orbit-e2e/.secrets/admin` · `IdentitiesOnly yes` · `UserKnownHostsFile ~/development/orbit-e2e/.secrets/known_hosts` · `StrictHostKeyChecking yes`.
2. **호스트 키 고정**: AWS 콘솔 → 인스턴스 → 「시스템 로그」의 ED25519 지문과 `ssh-keyscan` 결과 지문을 사람이 눈으로 대조한 뒤 `known_hosts` 에 넣는다.
3. `scp -F .secrets/ssh_config ../ec2/bootstrap.sh e2e:` → `ssh -F .secrets/ssh_config e2e sudo bash bootstrap.sh`. 하는 일: git·Java 21·Node 22, 시범 앱 서비스 `orbit-e2e-app`(3000, journald), 배포 도우미(jenkins 는 이것만 sudo), Jenkins(127.0.0.1:8080)+git 플러그인+job `orbit-e2e-deploy`(파라미터 `ORBIT_DEPLOYMENT_ID`·`ORBIT_COMMIT`), GitHub 배포 열쇠(공개 열쇠만 출력). `orbit-observe` 계정(저널 읽기만)은 user-data 가 만든다.
4. **(사람)** GitHub 비공개 저장소 `orbit-e2e-app` 에 시범 앱을 올리고(맥 기록: `bigbulgogiburger/orbit-e2e-app`), bootstrap 이 찍은 공개 열쇠를 **읽기 전용 배포 열쇠**로 등록.
5. **(사람)** Jenkins 화면: `ssh -F .secrets/ssh_config -L 8080:127.0.0.1:8080 e2e` → http://127.0.0.1:8080 → 처음 설정 마법사 · **Jenkins 주소를 `http://127.0.0.1:8080/` 로** · API 토큰 만들기(Orbit 시크릿 저장소에 넣을 값).
- Jenkins 함정(맥에서 실제로 밟음): `install -d -o` 가 부모 폴더를 root 로 만들어 시작 실패 · 주소 미설정이면 CLI 403 · `/tmp` tmpfs 450MB 라 작업 칸 오프라인 · 2.580 의 작업 폴더는 `jobs/<job>/workspace`(도우미는 이미 고침). `ec2/check-jenkins.sh` 로 상태 확인.

## 4. 3단계 — Orbit 세팅 (내 PC)

```bash
cd <저장소> && npm ci && npm --prefix ui ci && npm run typecheck
npm run orbit -- up            # 데몬 + 127.0.0.1 웹 — 로그인 링크는 이 터미널에만(대화창·문서에 붙이지 않는다)
npm run orbit -- open          # 링크 다시 받기
```

화면에서 차례대로(전부 owner 로):
1. **모델**: Codex(이 PC 로그인) — 「연결 확인」까지. Claude Code 도 추가할 수 있다.
2. **예산**: 전체 · 실행 횟수 · 하루 · 30 (없으면 위임이 막힌다 — 일부러 막힘).
3. **프로젝트** `orbit-e2e-app` + 저장소 붙이기(시범 앱을 clone 한 폴더, 감시 branch `main`). 시범 앱의 `.orbit/policy.json` 이 검사 규칙.
4. **에이전트**: `dev-lead`(담당·codex) · `ops-watch`(운영·codex). 「스스로 집기」·「바로 시작」은 처음엔 끈다.
5. **실행 환경**: docker 장소를 만들고 프로젝트에 붙이거나, 「이 PC 무인 실행 허용 요청」 카드를 받아 **승인 → 적용**.
6. **모니터링 소스** `e2e-server`: SSH · 사용자 `orbit-observe` · 열쇠 파일 `.secrets/observe` · journalctl 서비스 `orbit-e2e-app` · 서버 지문 확인(콘솔 지문과 대조) · 담당 `ops-watch`.
7. **배포 대상** `e2e-jenkins`: 연결 방식 「등록 SSH 소스의 터널」(e2e-server) · Jenkins `http://127.0.0.1:8080` · job `orbit-e2e-deploy` · Jenkins 사용자 이름·토큰은 **사람이** 시크릿 저장소 칸에 → 「대상 확인·사용」 → 「기본으로」.
8. (선택, 7단계) **트래커**: Jira Cloud(이메일+API 토큰)·GitHub·GitLab 연결 → 「새 이슈 내보내기」 켜기(전체 owner). 토큰은 사람이.

## 5. 4~10단계 — 흐름 돌리기

1. 에러 띄우기: `curl -s http://<EC2 IP>:3000/api/orders/<없는 id>` · `/api/checkout?coupon=<모르는 코드>` (일부러 넣은 TypeError 2개). 회차가 돌며 시범 앱 결함을 고쳐 merge 했으면, 새 결함 커밋을 배포하거나 요청 경로에 `ERROR` 를 넣어 부른다.
2. 5분 안에 모니터링이 읽는다 → 홈 「막힘·알림」·이슈 목록에 모니터링 이슈(같은 에러는 한 이슈, 횟수만 늘어남).
3. 이슈 화면 「진단」(사람이 누름, ops-watch 모델 1회) → 원인·제안 · 서버 행동이 필요하면 「카드 만들기」 → 승인 적용 뒤에만 실행.
4. `dev-lead` 「스스로 집기」 켜기 → 다음 틱에 착수 카드 → **시작** 접수 → **적용** → 위임(후보 branch `orbit/work-…` · 검사 · AI 리뷰 · 결정 카드).
5. 저장소 변경 화면: 결정 카드 **승인 → 적용** → 「merge」 → 「원격으로 push」.
6. 프로젝트 「배포 카드 받기」 → **승인 → 적용하고 배포 요청** → Jenkins 빌드 → `curl http://<EC2 IP>:3000/health` 의 commit 이 merge 커밋인지.
7. 개발 건: 에이전트 화면 「대화 시작」 → 해 달라는 일 → 「위임」 → 4~6 과 같은 카드·승인.
- 승인 규칙: 접수(답만 한 것)·사람 검토 기록·AI "지적 없음"은 효력이 없다. **적용**한 카드만 머지·배포를 연다.

## 6. UAT 회차 — 사람처럼 직접 눌러 재기 (`/uat` 스킬)

**띄워 둘 것(각각 터미널 하나)**
```bash
bash ~/development/orbit-uat/tools/build.sh <커밋>             # 측정 worktree 를 그 커밋으로
bash ~/development/orbit-uat/tools/daemon.sh up e2e            # 4747, 홈 ~/.config/orbit
bash ~/development/orbit-uat/tools/fresh-loop.sh               # 4798 빈 서버 감독(내려가면 다시 띄움)
ORBIT_SRC=~/development/orbit-wt/UAT43 node ~/development/orbit-uat/tools/login-broker.mjs   # 4899 로그인 중계
```
- 로그인 중계: 레인은 `http://127.0.0.1:4899/stable/<e2e|fresh>[/<사람>]` 로 들어간다(링크 값이 출력에 안 남음, 레인끼리 세션을 안 덮음). 사람 바꾸기 TC 는 persons 레인 한 곳에서만.
- 빈 서버 되돌리기: `bash ~/development/orbit-uat/tools/fresh-reset.sh`.

**한 회차 순서** (S = `~/.claude/skills/uat/scripts`, `UAT_CONFIG`·`UAT_RUN` 환경변수)
1. `python $S/init_run.py --round <N> --build <sha> --prev <지난 RUN>` — 첫 회차면 `e2e/uat/tc.jsonl`(398 TC)·`defects.json` 을 RUN 에 넣고 시작.
2. `RUN/lanes/changes.md`(이번에 의도해서 바뀐 것 · 수용된 보류 · 환경 · 순서 필요 TC)와 `recheck.md`(지난 회차 TC 밖 결함의 재현 절차) 작성 — 레인이 이 둘을 기준으로 판정한다.
3. `python $S/plan_lanes.py remeasure --extra Z-12,…,Z-34`(디자인 22건 늘 포함) → 순서 필요 TC 를 persons(사람 바꾸기)·tail(데몬 재시작 I-12) 레인으로 옮김 → `args-e2e.json`(ui_parallel 3)·`args-fresh.json`·`args-after.json`.
4. Workflow `~/.claude/skills/uat/assets/workflows/measure.js` 로 e2e·fresh 동시 → 재확인 `e2e/uat/workflows/recheck.js`(args 의 e2e·fresh·persons 는 **실제 배열**로) → persons → journey → tail. 레인은 Opus · high.
5. `python $S/triage.py` → F·BLOCKED·부수 결함을 직접 대조(스크린샷을 연다).
6. 원인 코드를 읽고 **원인별로 묶어** `/caseworker:new` 로 등록 → `defects.py add` → 고칠 레인 3개(Claude Opus 5.5 high)에 `/caseworker:issue ORB-<n>` 배정.
7. 측정 중엔 레인이 경량 게이트·커밋까지만. 측정이 끝나면 '묶음 차례': 잠금 `mkdir ~/development/orbit-wt/GATE-LOCK` → 최신 main rebase → `web/` 다시 빌드 → codex 델타 리뷰 → 전량 게이트 → PR.
8. `bash e2e/uat/tools/checkpr.sh <PR>`(tree·게이트·리뷰·지운 assert) 확인 뒤 머지 → 다음 회차. Critical·Major 0, 원하면 Minor 0 까지.
- 판정 규칙: 사람이 넣는 토큰이 필요한 TC 는 BLOCKED · **옛 빌드가 저장한 글**(옛 카드 본문·옛 진단 답)은 결함으로 세지 않는다 — 이 빌드가 새로 쓴 글만.
- 시간·비용 감: e2e 11레인 약 2시간 20분, 재확인 70건 약 1시간 20분, 레인 하나 토큰 20만~40만.

## 7. 끝낼 때 (반드시)

1. **(사람)** `aws login --profile orbit` → `cd ~/development/orbit-e2e/infra && terraform destroy` (직전에 한 줄 알림).
2. 남은 자원 0 확인: `aws resourcegroupstaggingapi get-resources --tag-filters Key=Project,Values=orbit-e2e --profile orbit`.
3. GitHub 시범 저장소·배포 열쇠·Jenkins 토큰(Orbit 시크릿 저장소)을 지울지는 사람이 정한다.

## 8. Windows 함정

- 셸 스크립트는 LF 여야 EC2·Git Bash 에서 돈다 — `.gitattributes` 에 `e2e/** eol=lf` 를 넣었다. 복사할 때 편집기가 CRLF 로 바꾸지 않게.
- `python3` 이 없으면 `python`. `timeout`·`mktemp` 는 Git Bash 에 있다. `sqlite3` 는 따로 깔아야 할 수 있다.
- 경로 비교는 실제 경로로(맥 `/tmp`·`/var` 바로가기 함정과 같은 축 — Windows 는 junction).
- Windows 전용 확인이 남아 있다: #212(프로세스 종료·push 잠금 키) · #209(강제 종료 재시작 100회) — `npm run test:s1`~`s5`.

## 9. 지금 어디까지 (2026-11-16)

- 회차 기록: UAT43(1차 전수 398 TC) → 44 → 45 → 46 → 47. 회차마다 원인별 이슈를 묶음 PR 로 머지(#275~#334). 마지막 머지 main `c5c3522`.
- **UAT47 은 도중에 멈췄다**: 빈 서버 16/16 통과 · 기존 데이터 서버 11묶음 중 9묶음(통과 46 · 실패 0 · 판정 불가 8) · 빈 서버 재확인 13건 중 12건 고쳐짐. 남은 것: 디자인 2묶음(Z-12~Z-34) · 기존 데이터 재확인 70건 · 사람별·여정·마지막 레인.
- 아직 이슈로 안 올린 작은 결함: 예산 0개일 때 예산 화면 위 띠와 빈 상태가 같은 안내 두 번 · 띠 제목 '예산 미설정' vs 확인창 '예산이 정해지지 않아'. (맥 RUN 폴더의 측정 기록 7건은 저장소에 없다 — Windows 에서 새 회차로 다시 잰다.)
- **지금 켜져 있는 EC2 는 맥에서 지우고 옮긴다(권장)**: Terraform 상태 파일(`infra/terraform.tfstate`)과 SSH 개인 열쇠(`.secrets/`)가 맥에만 있고, 보안 그룹이 맥의 IP 만 연다. 맥에서 7절대로 `terraform destroy` → Windows 에서 3절부터 새로 만드는 편이 깨끗하다(열쇠를 PC 사이로 옮기지 않는다).
- Windows 에서 이어 하려면: 1~4절로 환경을 만들고, 6절 순서로 **UAT48 을 새 회차**로 시작한다(`e2e/uat/tc.jsonl`·`defects.json` 에서). 새 EC2 는 IP 가 바뀌니 `lane-guide.md`·`tc.jsonl` 의 `<EC2 공인 IP>` 자리를 채운다.
