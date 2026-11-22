# Orbit 벤치마크

기준선과 비교 빌드를 같은 대본·계수 규칙으로 잰다. 이 폴더를 복사해 새 작업 폴더에서 쓴다. 도구는 제품과 배포 꾸러미의 바깥에 있다. 제품에서 쓰던 Orbit 홈과 포트는 그대로 둔다.

## 한 회차의 순서

| 단계 | 하는 일 | 남기는 것 |
|---|---|---|
| 설정 | 저장소 밖에 작업 폴더를 만들고 도구를 복사한다. 설정과 고정본을 확인한다. | 로컬 `bench.config.json`, 고정본 지문 |
| 빌드 | 기준선과 비교할 커밋을 각각 꾸러미로 만든다. | 빌드 2벌, `runtime/builds.json` |
| 서비스·데몬 | 로그인 중계와 브라우저 드라이버를 띄운다. 모의 SSH·Jenkins와 각 데몬은 해당 여정을 심을 때 띄운다. | 여정별 전용 홈·포트 |
| 심기·여정 | 같은 묶음 순서로 심고, 측정자에게 대본을 준 뒤 기록을 모은다. | `runs/<회차>/<세션>/` |
| 감사 | 감사자가 사진·기록·바깥 확인을 대조한다. | 확정 판정, 걸린 지점과 근거 |
| 점수·성능 | 두 빌드를 같은 데이터와 조건으로 찍고 잰다. | 화면별 점수표, 성능 결과 |
| 보고 | 두 회차 결과와 달라진 점, 못 잰 항목, 조사 조건을 적는다. | 작업 폴더 안의 보고서 |

## 1. 설정과 빌드

Node 22.13 이상, Git Bash, npm, tar, Edge, OpenSSL, SSH 클라이언트를 준비한다. 모의 SSH의 프로세스 확인과 부하 기록은 Windows 도구를 사용한다. `repoDir` 아래에는 제품 빌드에 쓰는 루트 개발 의존성이 이미 있어야 한다. JSON과 환경 변수에는 Windows가 읽는 절대 경로를 넣는다. 아래 `WORK`, `BASE_COMMIT`, `AFTER_COMMIT`은 회차 운영자가 먼저 정한다.

```bash
# 제품 저장소 루트에서 실행한다. WORK는 이미 만든 저장소 밖 폴더다.
cp -R e2e/bench "$WORK/tools"
cd "$WORK/tools"
cp bench.config.example.json bench.config.json
# bench.config.json을 편집한다.
node bin/freeze.mjs --check

bash bin/build-after.sh base "$BASE_COMMIT"
bash bin/build-after.sh after "$AFTER_COMMIT"
```

- `workDir`은 출력과 시험용 키를 둘 작업 폴더다. `repoDir`은 커밋을 읽을 제품 저장소이고 `buildDir`은 `workDir` 아래의 빌드 폴더다. `browserPath`에는 Edge 실행 파일의 절대 경로를 넣고, OpenSSL이 PATH에 없으면 `openssl`에 실행 파일의 절대 경로를 넣는다.
- `ports`에는 다른 프로그램이 쓰지 않는 5000 이상의 포트를 넣는다. 데몬 및 브라우저 CDP는 시작·끝 범위를 각각 쓴다. 모의 Jenkins는 각 데몬 포트에 `jenkinsOffset`을 더한다. 포트와 범위는 서로 겹치지 않게 고른다.
- 드라이버에서 화면을 열 때는 `127.0.0.1` 또는 `localhost`의 설정된 Orbit·로그인 중계 HTTP 포트를 쓴다.
- 설정 파일을 다른 곳에 두면 `BENCH_CONFIG`에 파일의 절대 경로를 넣는다. 고정본을 고칠 때는 변경 이유와 측정 영향을 [CHANGES.md](frozen/CHANGES.md)에 적고 `node bin/freeze.mjs`로 지문을 다시 만든다. 같은 고정본으로 두 빌드를 잰다.
- 빌드 두 벌은 각 커밋에 포함된 `web/`을 사용한다. 이미 결과 폴더가 있으면 새 작업 폴더를 쓰거나 보존할 이전 빌드를 옮긴다. 개발 중 미리보기는 `bash bin/build-preview.sh "$SNAPSHOT_COMMIT" "$WEB_WORKTREE"`로 `snap`에 만든다.

## 2. 서비스와 여정

J5·J6의 모의 SSH에 필요한 `ssh2`와 시험용 열쇠는 **사람이 작업 폴더에서** 준비한다. OpenSSL은 모의 Jenkins가 처음 켜질 때 로컬 CA를 만든다.

```bash
cd "$WORK"
npm i ssh2
mkdir -p sshd
ssh-keygen -t ed25519 -N '' -f sshd/host_ed25519
ssh-keygen -t ed25519 -N '' -f sshd/client_ed25519
cd "$WORK/tools"
node bin/services.mjs
```

서비스 터미널은 켜 둔다. 별도 터미널에서 `cd "$WORK/tools"` 후 아래 예를 따른다. 두 회차 모두 A → B → C → F → D1 → D2 → D3 → E2 → E3 순서다. J6(D1~D3)은 하나를 끝내고 다음을 심는다.

```bash
node bin/round.mjs base1 seed A --build base
node bin/round.mjs base1 lanes A
# 측정자가 여정을 끝낸 뒤 같은 묶음을 모아 내린다.
node bin/round.mjs base1 collect A
node bin/round.mjs base1 down A
# 비교 빌드도 같은 묶음과 순서를 쓴다.
node bin/round.mjs after1 seed A --build after
```

같은 회차에 이미 등록된 홈은 같은 빌드로 다시 심을 수 있다. 비교 빌드로 바꿀 때는 새 회차 이름을 쓴다. ‘준비됨’ 전에 요청한 빌드에서 시작한 데몬이 응답하는지 확인한다.

`lanes`의 `runDir`, `session`, `journey`를 [측정자 프롬프트](frozen/lane-prompt.md)에 넣고, 복사한 도구 폴더를 지정한다. 측정자는 [공통 지시서](frozen/lane-brief.md)와 자기 `journey.md`를 읽고, `BENCH_RUN`에 자기 회차 폴더를 넣어 드라이버를 부른다. 워크플로를 시작하기 전에 기준선과 비교 회차의 초기 맥락을 점검한다.

**사람이 할 일.** 제품 데몬의 로그인 링크가 필요하면 사람이 로컬 로그인 중계 주소를 브라우저에서 연다. 중계가 일회용 링크를 얻어 바로 넘긴다. 모델 CLI 로그인은 사람이 미리 하고, 실제 토큰과 키는 [사람 몫 목록](frozen/human-only.md)에 따라 회차 기록 밖에서 다룬다. 개발 모드로 만든 가짜 모델 홈은 예행에 쓴다.

## 3. 감사·점수·성능·보고

감사자용 명령은 측정자와 다른 세션에서 실행한다. 아래 `WORKFLOW_LOGS`는 감사할 워크플로 기록 폴더이고, `FULL_HOME`과 `DEPLOY_HOME`은 같은 빌드에서 새로 심은 J6·J4 홈이다. 카드를 소모하는 실행에는 새 홈을 준비한다.

```bash
node bin/audit-lanes.mjs "$WORKFLOW_LOGS" "$WORK/runs/base1"
node bin/metrics.mjs "$WORK/runs/base1/j1a" --json
node bin/check-journey.mjs J1 base1-j1a
node bin/sweep.mjs "$FULL_HOME" base-full
node bin/a11y-scan.mjs "$FULL_HOME" base-full base-full
node bin/score-evidence.mjs base-full base-full
# 눈으로 확인한 값을 report-src/score-manual-base-full.json에 작성한다.
node bin/score-table.mjs base-full
node bin/load-stamp.mjs "$WORK/runs/perf" base-before --wait-quiet 60
node bin/perf.mjs "$FULL_HOME" base-full
node bin/perf-first.mjs "$FULL_HOME" base-full
node bin/perf-actions.mjs "$FULL_HOME" "$DEPLOY_HOME" base-full
```

- 바깥 확인과 촬영은 해당 홈을 내리기 전에 한다. [감사 점검표](frozen/audit-checklist.md)로 각 걸린 지점을 확인한다. [화면 점수 기준](frozen/screen-score-rubric.md)에 따라 화면별 `pages`에 촬영 화면 키(`keys`)와 직접 본 판단(`d1`~`d9` 중 해당 칸, 각 판단은 `1`·`0`·`-`·`?`)을 넣는다. 못 잰 화면은 `skip`에 이유를 적는다.
- [계수 규칙](frozen/counting-rules.md)에 따라 다른 무거운 일을 멈추고 기준선과 비교 빌드를 번갈아 3쌍 이상 잰다. 보고서에는 두 커밋과 고정본 지문, 누름·완주·걸린 지점·화면 점수·성능, 목격한 한계와 미측정 이유를 적는다.
- 끝날 때 측정 묶음의 `down`을 실행하고 `node bin/mock-sshd.mjs down`으로 모의 SSH를 내린 뒤 상주 서비스 터미널을 닫는다. 기록·사진·인증서·키는 작업 폴더에 둔다.
