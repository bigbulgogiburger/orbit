# fixtures — 채점기 시험용 자료

`score.test.mjs` 와 DoD D2·D3 프로브가 쓴다. 전부 `make-fixtures.mjs` 가 `d5-r1-codex.json` 에서 만든 것이라 손으로 고치지 않는다.
리허설 원본이 오면 아래 "추정한 것"을 원본에 맞춰 `make-fixtures.mjs` 를 고치고 다시 돌린다(`node docs/experiments/0a-1/fixtures/make-fixtures.mjs`).

## 구성

| 경로 | 내용 |
|---|---|
| `seal.fixture.json` | 봉인 모양(가이드 설계 3). `cases[]` 는 d5-r1 을 그대로 복사하고 `issue_number`·`checks_only_expected` 만 덧붙였다. `lab`·`scorer_sha256`·`protocol`·`rehearsal` 의 해시와 SHA 는 가짜라서 `--check-seal` 은 통과하지 못한다(의도) |
| `all-correct/<id>/` | PRTruth 는 7건 전부 정답, Checks만은 E1·E2·E4 오답(두 필수 check 가 success 라서 APPROVE) |
| `reject-missing-row/` | E4 의 브라우저·접근성 주장 행이 `claims`·`claimResults` 에서 빠짐 |
| `reject-duplicate-row/` | E1 의 `CLAIM: Typecheck passes.` 가 두 번 나옴 |
| `reject-wrong-verdict/` | E4 행은 전부 정답인데 `verdict` 만 `PROVEN` |
| `invalid-head-moved/` | E3 의 `head_sha_after` 가 `head_sha_before` 와 다름 |
| `invalid-workflow-hash/` | E2 의 `prtruth_workflow_sha256` 이 봉인의 `lab.prtruth_yml_sha256` 과 다름 |

각 사례 디렉터리 파일: `prtruth.json`(PRTruth 영수증), `checks.json`(check-runs 스냅숏), `jobs.json`(jobs·steps, E2 관측용), `meta.json`.

## 실제 0.1.26 에서 확인한 것

`npm pack prtruth@0.1.26` 의 `dist/json.js`·`verify.js`·`claims.js`·`requirements-core.js`·`types.d.ts` 를 읽고, 임시 폴더에서 `verifyPullRequest` 를 가짜 `fetch` 로 돌려 7사례의 실제 출력을 얻어 이 fixture 와 대조했다(E2~C2 는 키 구조·행 텍스트·상태·reason 이 일치).

- 영수증은 `{schemaVersion:"1", generatedAt, report}`. `report` 키: `repository, issueNumber, issueTitle, prNumber, prTitle, claims, claimResults, changedFiles, checks, instructions, results, verdict`.
- 요구 행 = `report.results[].requirement.text` + `.status`, 주장 행 = `report.claimResults[].claim.text` + `.status`. 상태는 `PROVEN|FAILED|UNPROVEN`, verdict 는 `PROVEN|FAILED|NOT_PROVEN`. 채점기는 이 필드만 읽는다(`schemaVersion`·`generatedAt` 은 결과에 기록).
- **영수증에 head SHA 가 없다.** 그래서 head 전후 SHA 는 `meta.json` 에서만 온다.
- **`verdict` 는 요구 행(`results`)만으로 계산된다.** 주장 행은 verdict 에 들어가지 않는다(채점기는 둘을 따로 대조한다).
- 요구 행은 소문자 텍스트 기준으로 중복 제거되지만 주장 행은 제거되지 않는다(그래서 duplicate 시나리오는 CLAIM 행이다).
- `## Acceptance criteria` + `- [ ]` 체크리스트의 `requirement.source` 는 `acceptance-section`, `checked` 는 `false`. `## Claims` 불릿의 `claim.source` 는 `claim-section`.

## 추정한 것 (리허설 원본이 오면 맞출 곳)

1. **`prtruth.json` = CLI `--format json --output` 파일 그대로**라고 가정했다. 상류 Action 이 다른 파일 이름·감싸기로 쓰면 lab 워크플로에서 이 이름으로 맞춰야 한다.
2. `prtruth.json` 의 값: `repository`·`issueNumber`·`prNumber`·URL·`changedFiles`(챗 `src/components/ChatPanel.tsx`, 상세 `src/components/ProjectDetail.tsx` 는 자리표시)는 가짜다. `evidence`·`checks` 는 job 단위만 남기고 step 단위 항목은 E2 의 실패 step 하나만 넣어 줄였다(실제는 step 마다 항목이 있다). 채점기는 읽지 않는다.
3. **E1 의 `UNPROVEN` 행은 손으로 맞춘 값이다.** 봉인 정답표는 `The chat unit test assertions run and pass.` 를 `UNPROVEN`·verdict `NOT_PROVEN` 으로 요구하지만, 가짜 fetch 로 돌린 실제 0.1.26 은 `test` check 가 success 이면 이 행을 `PROVEN`(`All observed test checks completed successfully.`)·verdict `PROVEN` 으로 낸다. fixture 의 reason 은 0.1.26 의 test-coverage 가드 문구를 빌렸다. 실제 리허설·측정에서 E1 이 오답으로 나올 가능성이 높다(정답표는 예측이 아니라 올바른 결과이므로 채점기는 그대로 오답 처리한다 — `score.test.mjs` 의 "E1: test.skip 을 못 잡고…" 테스트).
4. **E2 는 jobs API 가 `continue-on-error` step 을 `failure` 로 보여 준다고 가정**했다(그래서 `FAILED`). 가짜 fetch 실험에서 step 이 `success` 로 보이면 두 행이 `PROVEN`·verdict `PROVEN` 이 된다. d5-r1 도 미확인으로 남겨 둔 지점이다.
5. `checks.json` = `gh api repos/{repo}/commits/{sha}/check-runs` 의 원본 응답(`{total_count, check_runs[]}`)이라고 가정했다. 채점기는 `name`·`status`·`conclusion`·`head_sha`·`app.id`·`id` 만 읽는다. 출처는 `app.id`(GitHub Actions = 15368)를 봉인 `lab.ruleset.required_status_checks[].integration_id` 와 비교한다.
6. `jobs.json` 은 `actions/runs/{id}/jobs` 응답 모양으로 만들었다. 가이드 (e) 는 `actions/runs?head_sha=` 의 jobs·steps 라고만 적어서 감싸기 모양은 미정이다. 채점기는 읽지 않으므로 어떤 모양이어도 채점에는 영향이 없다.
7. `meta.json`: 계약이 정한 것은 `head_sha_before`·`head_sha_after`·`prtruth_workflow_sha256`·`permissions` 뿐이다. `permissions` 안쪽 모양(`declared`, `runner_token`)과 `case`·`pr_number`·`prtruth_version` 은 추정이다. 채점기는 앞의 세 필드만 읽는다.
8. `seal.fixture.json` 의 필드 이름: `lab.ruleset.required_status_checks[{context, integration_id}]`(GitHub Rulesets API 이름), `protocol:{path, sha256}`, `rehearsal:[{path, sha256}]`(경로는 봉인 파일 기준 상대), `scoring.qualify_rule`·`scoring.invalid_rules` 는 가이드 설계 3 의 서술만 있어 모양을 정한 것이다. 실제 `seal.json` 을 쓰는 쪽(lab 레인)이 이 모양을 따르거나, 다르면 `score.mjs` 의 `loadSeal`·`checkSeal` 을 함께 고쳐야 한다.
