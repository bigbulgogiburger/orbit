# e2e - AWS 종단 시험 · UAT 도구 (저장소 밖 작업 폴더의 원본)

처음부터 하는 순서는 [docs/e2e-aws-runbook.md](../docs/e2e-aws-runbook.md). 이 폴더는 그 문서가 쓰는 파일을 담는다 - 제품 코드가 아니고, `npm test`·배포 꾸러미에 들어가지 않는다.

| 경로 | 복사할 곳 | 내용 |
|---|---|---|
| `aws/infra/` | `~/development/orbit-e2e/infra/` | Terraform(EC2 t3.micro·SG 내 IP/32·예산 $40) · user-data(스왑·`orbit-observe` 계정) · `scan.sh`(남은 자원 훑기) |
| `aws/ec2/` | `~/development/orbit-e2e/ec2/` | `bootstrap.sh`(시범 앱 서비스·배포 도우미·Jenkins·job) · `check-jenkins.sh` |
| `uat/tools/` | `~/development/orbit-uat/tools/` | 측정 빌드 worktree(`build.sh`)·데몬(`daemon.sh`·`fresh-loop.sh`·`fresh-reset.sh`)·로그인 중계(`login-broker.mjs`)·Aside 실행기(`uat-aside.sh`+머리말)·PR 점검(`checkpr.sh`) |
| `uat/lane-guide.md` · `uat/uat.config.example.json` | `~/development/orbit-uat/` | 측정 레인 공통 규칙 · UAT 프로필(→ `uat.config.json`) |
| `uat/workflows/recheck.js` | (Workflow scriptPath) | TC 밖 부수 결함 재확인 워크플로 |
| `uat/tc.jsonl` · `uat/defects.json` | 새 회차 RUN 폴더 | 체크리스트 398 TC(47차 기준, 기대문 정정 포함) · 결함 목록 |
| [`bench/`](bench/README.md) | 저장소 밖 벤치마크 작업 폴더 | 빌드·모의 서비스·여정·감사·화면 점수·성능 도구와 고정 규칙 |

- 비밀(SSH 열쇠 `.secrets/`, Terraform 상태, Jenkins·트래커 토큰, `secrets.json`)은 여기 없다 - 사람이 만들고 저장소 밖에 둔다.
- 시범 앱 원본은 GitHub 비공개 저장소 `orbit-e2e-app` 에 있다.
