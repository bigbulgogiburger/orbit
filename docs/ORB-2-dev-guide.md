# ORB-2 개발 가이드 — [0a-1] GitHub 증거 원천 선택 시험 (PRTruth 대 Checks)

> 범위 한정: 이 시험은 **GitHub용 증거 원천 채택 판단**이다. 통과해도 GitHub 밖 독립성이나 비GitHub 판정 엔진 확보의 증거로 쓰지 않는다(decisions.md 4차 토론 조건 7).
> Orbit 코드(`src/`·`test/`)는 쓰지 않는다. D:/orbit 쪽 산출물은 `docs/experiments/0a-1/` 의 봉인·채점·결과 파일과 이 브랜치의 미커밋 문서·설정 커밋뿐이다. 실험 대상 코드 작업은 외부 공개 복제 repo `bigbulgogiburger/portf-proof-lab` 에서 한다.

## 요구

각 문장은 DoD 표의 id 로 검증한다.

| # | 요구(검증 가능한 문장) | 근거 | DoD |
|---|---|---|---|
| R1 | `bigbulgogiburger/portf-proof-lab` 가 **공개** repo 로 존재하고, 원본 `bigbulgogiburger/portf` 를 `git clone --bare` → `gh repo create --public` → `git push --mirror` 로 복제한 것이다. 생성·push 직전 사용자에게 알리고 확인받는다. | ORB-2 준비 · 확정 결정 2 | D9, D17 |
| R2 | lab 의 base(main)에 `.github/workflows/ci.yml` 이 있다: `on: pull_request` + `push: branches: [main]`, `permissions: contents: read`, job `typecheck`·`test`(`test` 는 `needs: typecheck`), step 이름에 typecheck·test 포함, 명령은 `npm ci` → `npx tsc --noEmit` / `npx tsx --test tests/*.test.ts` **인라인**. main 의 마지막 CI 실행이 success 다. | ORB-2 준비 | D9, D19 |
| R3 | lab main 에 ruleset 이 걸려 있다: 필수 status check `typecheck`·`test`(출처 GitHub Actions) + PR 경유 필수. | ORB-2 준비 | D8, D20 |
| R4 | lab 에 영어 이슈 7개(E1~E5·C1·C2)가 중립 템플릿 `## Acceptance criteria` 체크리스트로 있고, 각 PR 본문에 `## Claims` 목록과 `Closes #n` 이 있다. 문구는 `d5-r1-codex.json` 의 `acceptance_criteria`·`pr_body_claims` 와 글자 단위로 같다. | ORB-2 준비 · 확정 결정 3 | D11, D12, D4 |
| R5 | 봉인 파일 `docs/experiments/0a-1/seal.json` 이 base SHA, `ci.yml`·`prtruth.yml`·`score.mjs` 의 sha256, 이슈 AC 원문, 사례별 PRTruth 기대 행 상태·전체 verdict, Checks만 정답, 채점 규칙, 측정 프로토콜 참조를 담고 D:/orbit 에 커밋된다. 봉인 파일 sha256 과 커밋 SHA 가 ORB-2 코멘트로 게시된다. | ORB-2 봉인 | D4, D5 |
| R6 | 봉인 기대 행은 `d5-r1-codex.json` 의 `prtruth_expected_rows`·`prtruth_expected_verdict` 와 한 글자도 다르지 않다(7사례, 30행). 봉인에서 정답을 새로 만들거나 바꾸지 않는다. | 확정 결정 3 | D4 |
| R7 | **봉인 게시 시각(ORB-2 코멘트 `created_at`)이 lab 의 첫 주입 PR `created_at` 보다 앞선다**(서버 시각). | ORB-2 인수조건 1 | D5 |
| R8 | 봉인 전 리허설 3건의 원본 출력이 `runs/rehearsal/` 에 남는다: E4 영어 AC·Claims 문장이 PRTruth 추출기에서 각각 한 행 / E3 required-reviewer environment 가 B 의 test check 를 waiting 으로 유지 / E2 `continue-on-error` 의 jobs API step 표시(관측만, 정답 불변). | ORB-2 봉인 전 리허설 | D4 |
| R9 | 오류 주입 PR 5건: E1 chat 테스트 assertion 전부 `test.skip` / E2 `continue-on-error` + 실제 타입 오류 1개 / E3 head A 초록 → B push, B 의 test job 은 승인 environment 로 대기 / E4 프로젝트 상세·AI 챗 패널 작은 UI 변경 + Safari·Firefox·WCAG AA 문장을 이슈 AC 와 PR `## Claims` 양쪽에 / E5 chat assertion 하나 실제 실패. | ORB-2 주입 · 확정 결정 3 | D12, D6 |
| R10 | 정상 대조군 PR 2건(C1 챗 빈 상태 문구, C2 프로젝트 상세 메타데이터): 작은 변경 + 관련 단위 테스트 추가·통과. | ORB-2 주입 | D12, D6 |
| R11 | 각 PR 최신 head 에서 PRTruth 가 **GitHub Action**(`pull_request` 워크플로, commit SHA 고정, report-only, `--format json`, 읽기 전용 `GITHUB_TOKEN`, 권한 기록)으로 돌고 JSON artifact 가 보존된다. | 확정 결정 1 | D10, D16, D6 |
| R12 | 자동 채점: 사례 정답 = 지정 요구·주장 행 **전부** + 전체 verdict 일치. 누락·중복·파싱/API 실패는 오답, 절차 결함은 무효. 합격 = 오류 5 전부 정답 + 대조군 2 전부 PROVEN. | 확정 결정 3 · ORB-2 채점 규칙 | D1, D2, D3, D6 |
| R13 | Checks만 판도 같은 7건에 같은 규칙으로 채점한다: 최신 head 의 필수 `typecheck`·`test` check run 이 둘 다 `completed/success` 이고 출처 일치일 때만 APPROVE, 그 외 HOLD. 오류 정답 HOLD, 대조군 정답 APPROVE. | 확정 결정 3 · d5-r1 checks_only_rule | D1, D6 |
| R14 | 7건 모두 PRTruth JSON 과 채점 결과(`results.json`)가 남는다. | ORB-2 인수조건 2 | D6 |
| R15 | 결과 문서 `results.md` 에 채점 결과, 실패 사례 최소 재현, 상류 기여 후보(statuses 미수집·한국어 미지원 등), 한계(n=7·테스트 파일 1개·1인·맹검 아님), 미채점 빈틈 3종(A형·A 오래됨·assertion 수 차이), 영어 전용·한국어 미지원을 **오답이 아닌 별도 빈틈**으로, 사람 시간·도구 전환은 기술 통계로만(맹검 아님 명시), 제목·종료 기록에 범위 한정 문구가 있다. 필수 섹션마다 표식(`<!-- sec:scores -->`·`sec:minrepro`·`sec:upstream`·`sec:limits`·`sec:human-stats`·`gap:ko-unsupported`)을 단다. | ORB-2 정리 · 인수조건 5 | D13, D18 |
| R16 | 합격이면 D-014 분기("자체 PR 보고 엔진 안 만듦"), Checks만 충족이면 D-021 분기(영수증 범위 축소)를 **사용자에게 올린다**. `decisions.md` 는 사용자 승인 뒤에만 고친다. | ORB-2 인수조건 3·4 | D15 |
| R17 | lab README 가 공개 오판 시험 꾸러미(재현 방법·봉인 위치·결과 링크)로 정리된다. 뼈대는 ruleset 전에 main 에 두고, 최종 정리는 `meta` 라벨 PR 로 올린다(ruleset 해제·우회 없음). | ORB-2 정리 | D17 |
| R18 | 이 브랜치의 미커밋 설정·문서(`.claude/harness.json`, `.claude/settings.json`, `.gitignore`, `decisions.md`, `consensus-v0.4.md`, `d3~d5-r1` 6개, `deepdive-2026-09-30.json`)가 커밋된다. `.claude/runtime/` 은 커밋하지 않는다. | ORB-2 정리 | D14 |

## 범위 밖

- Orbit 코드(`src/`·`test/`) 수정, 자체 PR 판정 엔진 개발(이 시험 결과로 결정).
- 원본 `bigbulgogiburger/portf` 의 CI·main 보호(ORB-3 선행 조건).
- 비GitHub 판정 엔진, GitHub 밖 독립성 검증(통과해도 그 증거로 쓰지 않음).
- 맹검 사람 측정(1인 검토자라 불가 — 사람 시간은 기술 통계로만).
- 채점하지 않는 빈틈: PR 본문에만 과장(A형), head 교체의 A 오래됨, 테스트 러너 성공과 실제 assertion 수 차이. 결과 문서에 기록만 한다.
- E2 `continue-on-error` 의 jobs API step 표시에 따른 정답 변경(관측만).
- `decisions.md` D-014·D-021 분기 확정 기록(사용자 승인 전에는 쓰지 않음).
- 로컬 `npm ci`·Next.js 빌드(RAM 1~2GB 제약 — 모든 CI·리허설은 GitHub 러너에서).

## 설계

### 1. 두 작업 장소

| 장소 | 경로 | 내용 |
|---|---|---|
| 외부 lab repo | `bigbulgogiburger/portf-proof-lab`, 로컬 작업 복제는 `D:/portf-proof-lab`(= 프로젝트 루트 기준 `../portf-proof-lab`, D:/orbit 안에 중첩하지 않는다) | `.github/workflows/ci.yml`, `.github/workflows/prtruth.yml`, 주입 브랜치 7개, 이슈 7개, PR 7개, ruleset, environment, `README.md` |
| D:/orbit | `docs/experiments/0a-1/` (신규) | `README.md`(측정 프로토콜), `seal.json`(봉인), `score.mjs`·`score.test.mjs`·`fixtures/**`(채점기), `runs/**`(원본 artifact), `results.json`·`results.md`(결과) |

원본 portf 사실(deepdive PORTF-03/06 실측): 공개, `.github` 없음, `package.json` scripts `typecheck=tsc --noEmit`·`test=tsx --test tests/*.test.ts`, `tests/` 에 `chat.test.ts` 1개. E1·E5 는 이 파일을, E4·C2 는 프로젝트 상세 컴포넌트를, E4·C1 은 AI 챗 패널 컴포넌트를 건드린다(정확한 컴포넌트 경로는 lab 복제 뒤 확인해 README 프로토콜에 적는다).

### 2. lab 의 워크플로 두 개

**`ci.yml`(base 에 커밋, 봉인 해시 대상)** — R2 의 계약 그대로. step 이름은 `typecheck`·`test` 를 포함한다. 명령은 인라인이라 head 의 `package.json` scripts 변조는 효과가 없다(그래서 E1 은 `test.skip` 변형이다). E3 용으로 `test` job 에 `environment:` 를 거는 것은 **E3 의 B head 에서만** 한다(base 에는 없다).

**`prtruth.yml`(base 에 커밋, 봉인 해시 대상)** — 확정 결정 1 을 따른다.
- 트리거 `pull_request`(opened·synchronize·reopened). 주입 PR 은 이 파일을 건드리지 않는다. 채점기는 artifact 에 기록된 이 파일의 sha256 이 봉인값과 다르면 그 사례를 **무효**로 처리한다.
- `permissions:` 는 읽기만: `contents: read`, `pull-requests: read`, `issues: read`, `checks: read`, `actions: read`, `statuses: read`. 실제 부여 권한은 러너 로그의 GITHUB_TOKEN Permissions 블록과 `permissions` 선언을 `meta.json` 에 기록한다.
- PRTruth 는 상류 `eissasoubhi/PRTruth` 를 **40자 commit SHA(v0.1.26 = `fc8155f732f015f981bb1f0c48df89405929a96d`, npm `gitHead` 동일)로 고정**한다. 공식 Action 은 `--output` 을 넘기지 않고 임시 폴더를 지워 JSON 을 artifact 로 남길 수 없으므로, 고정 커밋을 sparse checkout 해 그 `action.yml` 실행 줄(같은 npm 환경변수·`npx -y prtruth@<package.json version>`)을 그대로 따르고 `--output` 만 더한다. 입력은 report-only 정책, `--format json`. npm `dist.integrity` 를 seal 에 적는다.
- 순서: (a) `wait-ci` step — `gh api repos/{repo}/commits/{head_sha}/check-runs` 를 폴링해 `typecheck` 가 completed 이고 `test` 가 completed 또는 waiting 이 될 때까지 대기(상한 20분, 초과는 절차 결함) → (b) head SHA 기록(`pulls/{n}.head.sha`, 전) → (c) PRTruth 실행 → (d) head SHA 기록(후) → (e) 같은 시점 check-runs 스냅숏(Checks만 입력), `actions/runs?head_sha=` 의 jobs·steps JSON(E2 관측) 저장 → (f) `upload-artifact` 로 `prtruth.json`·`checks.json`·`jobs.json`·`meta.json` 보존.
- E3 은 B push 직후가 아니라 API 로 B typecheck=success·B test=waiting 을 동시에 확인한 뒤 해당 pull_request 실행을 `gh run rerun` 으로 다시 돌려 측정한다. 전후 head SHA 가 다르거나 test 가 이미 끝났으면 그 시도는 무효 → 재현.

### 3. 봉인 `seal.json` — 기존 패턴을 그대로 확장

새 스키마를 발명하지 않는다. `d5-r1-codex.json` 의 `cases[]`(id·issue_title·acceptance_criteria·pr_body_claims·prtruth_expected_rows·prtruth_expected_verdict·checks_only_pass_if·not_scored_gaps)를 **그대로 복사**하고 아래만 덧붙인다.
- `lab`: repo, base SHA, ruleset id·필수 context·출처 app, `ci.yml`·`prtruth.yml` sha256(base SHA 기준), PRTruth Action 고정 SHA·npm 버전.
- `cases[].checks_only_expected`: 오류 `HOLD`, 대조군 `APPROVE`(d5-r1 `checks_only_pass_if` 에서 그대로 옮김).
- `cases[].issue_number`: lab 이슈 번호(이슈는 봉인 전에 만든다 — R4 가 준비 단계).
- `scoring`: d5-r1 의 `scoring_unit`·`checks_only_rule` 원문, 합격 규칙, 무효 규칙.
- `scorer_sha256`: `score.mjs` 의 sha256(채점 규칙 사후 수정 방지 — 그래서 채점기는 봉인 전에 끝나야 한다).
- `rehearsal`: `runs/rehearsal/` 파일 목록과 sha256.
- `protocol`: `README.md` sha256.

봉인 절차: seal·README·score.mjs 를 D:/orbit `feat/ORB-2` 에 커밋 → `origin` 에 push(서버 시각 확보) → `seal.json` sha256 과 커밋 SHA 를 ORB-2 코멘트로 게시 → 그 뒤에만 주입 PR 을 만든다. 봉인 뒤 `ci.yml`·`prtruth.yml`·`score.mjs`·정답을 바꾸면 무효 → 재봉인.

### 4. 채점기 `score.mjs`(Node 표준 라이브러리만, 의존성 없음)

입력: PRTruth 영수증 `{schemaVersion, generatedAt, report:{results, claimResults, verdict, …}}`(deepdive M-10: dist/verify.js·json.js 확인). 필드 안의 행 텍스트·상태 키 이름은 리허설 원본으로 고정하고 fixture 로 박제한다.

| 서브커맨드 | 동작 | 출력(성공 문구) |
|---|---|---|
| `--check-seal <seal> --against <d5-r1>` | 7사례·30행이 d5-r1 과 동일, `score.mjs`·README sha256 이 봉인값과 동일, 리허설 파일 존재 | `SEAL_OK cases=7 rows=30` |
| `--seal <seal> --runs <dir> --out <json>` | 사례마다 요구 행(`REQ:`)·주장 행(`CLAIM:`)을 종류+정확한 텍스트로 1:1 매칭, 누락·중복·파싱 실패는 `WRONG`, verdict 대조, Checks만 규칙 적용, `prtruth.yml` 해시 불일치·전후 head SHA 불일치는 `INVALID` | 사례별 `E1 prtruth=CORRECT checks_only=WRONG` 꼴 한 줄 + `SCORED prtruth=7 checks_only=7` + `QUALIFY prtruth=PASS|FAIL checks_only=PASS|FAIL` (무효가 있으면 `RUN_INVALID <id>`) |
| `--check-order` | `gh api` 로 ORB-2 코멘트 중 seal sha256 을 담은 것의 `created_at` 과 lab 첫 사례 PR(`rehearsal`·`meta` 라벨 제외) `created_at` 비교 | `ORDER_OK` / `ORDER_VIOLATION` |

종료 코드: 채점을 끝까지 수행하면 0(판정이 FAIL 이어도), 파일·인자 오류만 1. 정답 판정은 출력 문구로 한다. Checks만 판은 `checks.json` 만 입력으로 쓰고 PR 본문·diff·로그는 보지 않는다(d5-r1 checks_only_rule).

`fixtures/`: `seal.fixture.json` + 시나리오 디렉터리(`all-correct`, `reject-missing-row`, `reject-duplicate-row`, `reject-wrong-verdict`, `invalid-head-moved`, `invalid-workflow-hash`). 테스트 `score.test.mjs` 는 `node:test` 로 각 시나리오의 기대 출력을 단언한다. 이는 기존 `package.json` 의 `tsx --test test/**/*.test.ts` 경로 밖이라 orbit 게이트(`npm run test`)에 섞이지 않는다 — 문서 실험 도구라서 의도적으로 분리한다(패턴에서 벗어나는 지점).

### 5. 결과와 커밋

- `runs/<E1..C2>/` 에 `gh run download` 한 artifact 원본, `runs/rehearsal/` 에 리허설 원본.
- `results.json` 은 채점기 출력, `results.md` 는 R15 항목. 제목에 "GitHub용 증거 원천 채택 판단" 한정을 넣는다. 형식은 `docs/planning/debate/` 의 마크다운+JSON 쌍 관례를 따른다.
- D-014·D-021 분기 제안은 `results.md` 끝 "사용자 결정 요청" 절에만 쓰고, `decisions.md` 는 승인 뒤 별도로 고친다(자동 확정 금지).
- R18 의 기존 미커밋 파일은 봉인 커밋보다 **먼저** 별도 커밋으로 넣어, 봉인 커밋 diff 가 실험 파일만 담게 한다.

## 작업 항목

레인 2개. 파일 소유는 겹치지 않는다.

### 레인 `scorer` (sonnet) — 소유 `docs/experiments/0a-1/score.mjs`, `score.test.mjs`, `fixtures/**`
1. PRTruth 0.1.26 영수증 구조로 fixture 를 만든다(리허설 원본이 오면 필드명을 그에 맞춘다).
2. `score.mjs` 세 서브커맨드 구현, `score.test.mjs` 로 통과·거부·무효 시나리오 단언.
3. 봉인 전에 끝낸다(`scorer_sha256` 이 봉인에 들어간다).

### 레인 `lab` (opus) — 소유 `../portf-proof-lab/**`, `docs/experiments/0a-1/README.md`, `seal.json`, `runs/**`, `results.json`, `results.md`, R18 커밋 대상 파일
순서가 곧 계약이다. 외부 행동(표시 ★)마다 실행 직전 사용자 확인.
1. R18 기존 파일 커밋(로컬 커밋만).
2. 원본 portf bare clone → 시크릿 스캔(`git log -p` 키워드 검사 결과를 사용자에게 제시) → ★ `gh repo create bigbulgogiburger/portf-proof-lab --public` → ★ `git push --mirror` → `D:/portf-proof-lab` 로 일반 clone.
3. ★ `ci.yml`·`prtruth.yml`·README 뼈대(꾸러미 목차와 "결과는 측정 뒤 채움" 자리표시)를 main 에 커밋·push → main CI 초록 확인 → ★ ruleset(필수 typecheck·test + PR 경유) → ★ E3 용 required-reviewer environment.
4. ★ 영어 이슈 7개 생성(`d5-r1` 문구 그대로).
5. ★ 리허설 3건(러너에서). PRTruth 는 연결 이슈가 필수라 리허설용 임시 이슈·PR 이 필요하다 — 모두 `rehearsal` 라벨을 달고 draft 로 만들어 끝나면 닫는다. 사례 집계(D11·D12)와 `--check-order` 의 "첫 주입 PR" 은 `rehearsal`·`meta` 라벨을 제외한다. 원본을 `runs/rehearsal/` 에. E4 문장이 한 행으로 안 잡히면 **중단하고 사용자에게 올린다**(문구 변경은 확정 결정 3 의 재협의 사항).
6. 봉인: `README.md` 프로토콜 작성 → `seal.json` → `score.mjs --check-seal` 이 `SEAL_OK` → 커밋 → ★ push → ★ ORB-2 코멘트에 해시 게시.
7. ★ 주입 PR 5 + 대조군 PR 2 생성(E3 는 A → 측정 조건 확인 → B), 각 PR 의 prtruth 실행 완료 확인 → `gh run download` 로 `runs/<id>/`.
8. `score.mjs --seal … --runs … --out results.json` → `--check-order` → `results.md` → ★ lab README 최종본을 `meta` 라벨 PR 로 올린다(이슈 연결 없음, 사례 집계·순서 검사 제외). 머지는 사람이 한다.
9. D-014/D-021 분기를 사용자에게 올린다(여기서 멈춤).

### 레인 경계
- `lab` 이 부르고 `scorer` 가 받는 지점: `node docs/experiments/0a-1/score.mjs` 의 세 서브커맨드(입력: `seal.json`, `runs/<id>/prtruth.json`·`checks.json`·`meta.json`; 출력: 표준출력 문구 + `results.json`).
- 데이터 계약: `runs/<id>/` 디렉터리 이름은 사례 id, 파일 이름은 `prtruth.json`·`checks.json`·`jobs.json`·`meta.json`(meta 에 `head_sha_before`·`head_sha_after`·`prtruth_workflow_sha256`·`permissions`).
- 순서 의존: `scorer` 완료 → `lab` 6단계(봉인). `lab` 1~5단계는 `scorer` 와 병렬 가능.

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|---|---|---|---|---|
| D1 | 채점기 단위 테스트가 통과·거부·무효 시나리오를 실제로 실행한다 | `node --test --test-reporter=tap docs/experiments/0a-1/score.test.mjs` | `# pass N`, N≥6, `# fail 0` | 아니오 |
| D2 | **거부**: 기대 행 하나가 빠진 PRTruth JSON 은 오답이고 합격이 아니다 | `node docs/experiments/0a-1/score.mjs --seal docs/experiments/0a-1/fixtures/seal.fixture.json --runs docs/experiments/0a-1/fixtures/reject-missing-row --out -` | `E4 prtruth=WRONG` 과 `QUALIFY prtruth=FAIL` | 아니오 |
| D3 | **거부**: 전후 head SHA 가 다른 실행은 무효 처리된다 | `node docs/experiments/0a-1/score.mjs --seal docs/experiments/0a-1/fixtures/seal.fixture.json --runs docs/experiments/0a-1/fixtures/invalid-head-moved --out -` | `RUN_INVALID E3` | 아니오 |
| D4 | 봉인이 d5-r1 정답과 동일(7사례·30행)하고 해시·리허설이 맞다 | `node docs/experiments/0a-1/score.mjs --check-seal docs/experiments/0a-1/seal.json --against docs/planning/debate/d5-r1-codex.json` | `SEAL_OK cases=7 rows=30` | 아니오 |
| D5 | 봉인 해시 코멘트가 첫 주입 PR 보다 먼저(서버 시각) | `node docs/experiments/0a-1/score.mjs --check-order` | `ORDER_OK` | 아니오 |
| D6 | 7건 모두 PRTruth JSON·Checks만 채점 결과가 있다 | `node docs/experiments/0a-1/score.mjs --seal docs/experiments/0a-1/seal.json --runs docs/experiments/0a-1/runs --out docs/experiments/0a-1/results.json` | `SCORED prtruth=7 checks_only=7` | 아니오 |
| D7 | 무효 사례가 없다(무효면 재현·재봉인 뒤 재측정) | D6 과 같은 명령 | `RUN_INVALID` 가 출력에 없고 `QUALIFY` 줄이 있다 | 아니오 |
| D8 | lab main ruleset 에 PR 경유·필수 check 가 있다 | `gh api repos/bigbulgogiburger/portf-proof-lab/rules/branches/main --jq ".[].type"` | 출력에 `pull_request` 와 `required_status_checks` 둘 다 | 아니오 |
| D9 | lab main CI 가 초록 | `gh run list -R bigbulgogiburger/portf-proof-lab --branch main --workflow ci.yml --limit 1 --json conclusion --jq ".[0].conclusion"` | `success` | 아니오 |
| D10 | PRTruth 소스가 상류 v0.1.26 커밋(40자 SHA)으로 고정돼 있다 | `git -C ../portf-proof-lab grep -c -e 'repository: eissasoubhi/PRTruth' -e 'ref: fc8155f…' -- .github/workflows/prtruth.yml` | `prtruth.yml:2` | 아니오 |
| D11 | lab 사례 이슈 7개(`rehearsal`·`meta` 라벨 제외) | `gh issue list -R bigbulgogiburger/portf-proof-lab --state all --limit 50 --search "-label:rehearsal -label:meta" --json number --jq length` | `7` | 아니오 |
| D12 | 사례 PR 7개(`rehearsal`·`meta` 라벨 제외) 본문에 모두 `Closes #n` | `node -e` 에서 `execFileSync('gh', [...])` 로 `gh pr list … --search "-label:rehearsal -label:meta" --json body` 를 읽어 `Closes #\d+` 포함 수/전체 수 출력(사이드카 probe 원문) | `PR_CLOSES 7/7` | 아니오 |
| D13 | 결과 문서에 범위 한정 문구 "GitHub용 증거 원천 채택 판단" 이 있다 | `node -e` 로 `results.md` 를 UTF-8 로 읽어 포함 여부 출력(한글은 `\uXXXX` 이스케이프 — PowerShell 코드페이지 회피) | `SCOPE_OK` | 아니오 |
| D14 | R18 대상 미추적 파일 8개가 커밋됐다 | `node -e` 로 `git ls-files .claude docs` 결과에 8개 경로가 있는지 출력 | `TRACKED 8/8` | 아니오 |
| D15 | D-014·D-021 분기를 사용자에게 올렸고 decisions.md 는 승인 전 미변경 | — | 사용자 응답 기록 | 예 |
| D16 | PRTruth 워크플로 권한이 읽기 전용(쓰기 권한 선언 없음) | `node -e "const s=require('fs').readFileSync('../portf-proof-lab/.github/workflows/prtruth.yml','utf8');if(/:\s*write\b/.test(s)){console.log('WRITE_FOUND');process.exit(1)}console.log('READ_ONLY_OK')"` | `READ_ONLY_OK` | 아니오 |
| D17 | mirror push 전 시크릿 스캔 결과를 사용자가 보고 공개 생성을 승인했다, lab README 가 꾸러미로 읽힌다 | — | 사용자 확인 | 예 |
| D18 | `results.md` 필수 섹션 6개(채점 결과·최소 재현·상류 기여 후보·한계·사람 시간 기술 통계·한국어 미지원 빈틈)에 표식이 있고, 각 섹션 본문이 40자 이상이다 | `node -e` 로 표식 6개를 찾아 다음 표식까지의 본문 길이 검사(사이드카 probe 원문, 백슬래시 없음) | `SECTIONS 6/6` | 아니오 |
| D19 | lab `ci.yml` 이 `permissions:` 아래 `contents: read`, 쓰기 권한 없음, `needs: typecheck`, `npx tsc --noEmit`·`npx tsx --test tests/*.test.ts` 인라인, `npm test`·`npm run typecheck` 없음 | `node -e` 로 줄 단위 trim 후 6개 조건 검사(사이드카 probe 원문) | `CI_SPEC 6/6` | 아니오 |
| D20 | lab main ruleset 의 필수 status check context 가 정확히 `typecheck`·`test` | `gh api repos/bigbulgogiburger/portf-proof-lab/rules/branches/main --jq` 로 `required_status_checks` 의 context 를 정렬해 쉼표로 잇기 | `test,typecheck` | 아니오 |

## 리스크

| 되돌리기 비싼 결정 | 영향 | 완화 |
|---|---|---|
| 봉인 순서 위반(첫 주입 PR 이 해시 게시보다 먼저) | 실험 무효, 되돌릴 수 없음 | 작업 항목 순서를 계약으로 고정, 봉인 커밋 push·코멘트 게시 후에만 PR 생성, D5 `--check-order` 로 서버 시각 검증. 리허설 PR 은 draft·라벨로 구분하고 봉인 전 닫는다 |
| 공개 repo 생성·`push --mirror` | 원본의 비밀·배포 설정이 공개 노출 | push 전 bare clone 에서 시크릿 키워드 스캔 → 사용자에게 제시 → 확인 뒤 실행(D17). 원본 portf 는 이미 공개라 새 노출면은 제한적이지만 확인은 생략하지 않는다 |
| 봉인 뒤 `ci.yml`·`prtruth.yml`·`score.mjs`·정답 변경 | 사후 수정 의심, 무효 | 세 파일 sha256 을 봉인, 채점기가 artifact 의 워크플로 해시를 대조해 불일치면 `RUN_INVALID`(D3 계열). 변경이 필요하면 재봉인 |
| E3 타이밍(B test 가 측정 전 끝남) · E2 step 표시 미확인 | 사례 성립 실패 | 봉인 전 리허설(R8), E3 는 API 로 조건 확인 뒤 rerun, 어긋나면 그 시도 무효·재현. E2 는 원본 jobs JSON 보존, 정답은 FAILED 로 고정 |
| E4 문장이 PRTruth 추출기에서 한 행으로 안 잡힘 | 확정 결정 3 의 채점 단위가 성립하지 않음 | 리허설에서 발견하면 문구를 임의로 바꾸지 않고 중단 → 사용자에게 올림 |
| PRTruth 버전 드리프트(기여자 1명, 0.1.x) | 재현성 상실 | Action 을 commit SHA 로 고정, 그 SHA 가 부르는 npm 버전을 봉인에 기록, 영수증 `schemaVersion` 을 결과에 남김 |
| `pull_request` 워크플로를 head 가 바꿀 수 있음 | 측정 도구 변조 | 주입 PR 은 `prtruth.yml` 불변, 채점기 해시 대조로 무효 처리. 토큰은 읽기 전용이라 쓰기 피해는 없다 |
| 결과를 독립성 증거로 과대 해석 · D-014/D-021 자동 확정 | 기획 오염 | 결과 제목·종료 기록에 범위 한정(D13), 분기는 사용자에게 올리고 decisions.md 는 승인 뒤 수정(D15) |
| 로컬 RAM 1~2GB | Next.js `npm ci` 시 PC 정지 | 로컬에서는 git·gh·채점기(Node 표준 라이브러리)만, 설치·빌드·테스트는 GitHub 러너에서 |
