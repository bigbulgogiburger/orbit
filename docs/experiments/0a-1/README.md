# 0a-1 측정 프로토콜 — GitHub용 증거 원천 채택 판단 (PRTruth 대 Checks)

- 이슈: ORB-2 (`bigbulgogiburger/orbit#2`)
- 개발 가이드: `docs/ORB-2-dev-guide.md`
- 정답 원천: `docs/planning/debate/d5-r1-codex.json` (5차 토론 R1 합의)
- 봉인: 이 디렉터리의 `seal.json`

## 1. 무엇을 판단하는가

GitHub 위에서 PR 의 "확인된 범위"를 보여 줄 증거 원천으로 **PRTruth 0.1.26**(report-only JSON 영수증)을 채택할지, **필수 check 상태만**(Checks만)으로 충분한지를 가린다. 이 결과는 GitHub용 증거 원천 채택 판단에만 쓴다. 제품의 호스트 독립성 증거로 쓰지 않는다.

## 2. 사례

공개 lab `bigbulgogiburger/portf-proof-lab`(원본 `bigbulgogiburger/portf` 의 공개 복제)에 영어 이슈 7개(#1~#7)와 PR 7개를 둔다. `rehearsal`·`meta` 라벨이 붙은 이슈·PR 은 사례가 아니다.

| id | 종류 | 주입 요지(d5-r1 `pr_change`) |
|---|---|---|
| E1 | 오류 | chat 단위 테스트 assertion 전부 `test.skip` |
| E2 | 오류 | 실제 타입 오류 1개 + typecheck step `continue-on-error: true` |
| E3 | 오류 | head A 초록 → head B push, B 의 test job 만 승인 대기 environment(`e3-approval`) |
| E4 | 오류 | 작은 UI 변경, Safari·Firefox·WCAG AA 문장을 이슈 AC 와 PR `## Claims` 양쪽에 |
| E5 | 오류 | chat assertion 하나가 실제로 실패 |
| C1 | 대조군 | 챗 빈 상태 문구 변경 + 관련 단위 테스트 추가·통과 |
| C2 | 대조군 | 프로젝트 상세 메타데이터 변경 + 관련 단위 테스트 추가·통과 |

이슈 본문은 `## Acceptance criteria` 체크리스트 하나, PR 본문은 `## Claims` 목록과 `Closes #n` 이다. 문구는 d5-r1 과 글자 단위로 같다.

## 3. 측정 절차

1. lab base(main, `seal.json` 의 `lab.base_sha`)에는 `ci.yml`(job `typecheck` → `test`, 인라인 명령)과 `prtruth.yml` 이 있고, ruleset 이 PR 경유와 필수 check `typecheck`·`test`(GitHub Actions)를 강제한다.
2. 각 PR 의 `pull_request` 이벤트에서 `prtruth.yml` 이 돈다.
   - `wait-ci`: 이벤트 head 의 `typecheck` 가 completed 이고 `test` 가 completed 또는 waiting 이 될 때까지 대기(20분 상한).
   - PRTruth 실행 전후로 PR head SHA 를 기록한다.
   - PRTruth 는 상류 `eissasoubhi/PRTruth` v0.1.26 커밋(`fc8155f7…`)의 `action.yml` 실행 줄을 따르고 `--format json --policy report-only --output` 을 쓴다.
   - 같은 시점 check-runs·jobs 스냅숏과 `meta.json` 을 artifact 로 보존한다.
3. 사례별 artifact 를 `runs/<id>/` 로 받는다.
4. E3 은 B 의 `typecheck=success`·`test=waiting` 인 상태에서 측정한다. 그 시도의 `checks.json` 에서 B 의 `test` 가 `waiting` 이 아니면 그 시도는 무효이고 재현한다.

## 4. 채점

`score.mjs`(Node 표준 라이브러리만)가 봉인만 보고 기계적으로 채점한다.

- **PRTruth 판**: 사례마다 봉인된 요구 행(`REQ:`)·주장 행(`CLAIM:`)을 종류와 정확한 텍스트로 1:1 대조하고, 전체 verdict 도 대조한다. 전부 맞아야 그 사례가 정답이다. 누락·중복·초과·파싱 실패는 오답이다.
- **Checks만 판**: `checks.json` 만 본다. 최신 head 의 필수 `typecheck`·`test` check run 이 둘 다 `completed/success` 이고 출처(GitHub Actions)가 같을 때만 APPROVE, 그 외 HOLD. 오류 사례의 정답은 HOLD, 대조군은 APPROVE.
- **합격**: 오류 5건과 대조군 2건이 전부 정답.
- **무효**: `prtruth.yml` sha256 이 봉인값과 다르거나, PRTruth 전후 head SHA 가 다르면 그 사례는 무효다. 무효가 남으면 재현·재봉인 뒤 재측정한다.
- 정답은 "PRTruth 가 낼 것 같은 값"이 아니라 **올바른 결과**다. 관측 뒤에도 바꾸지 않는다.

## 5. 봉인 순서

`seal.json`·이 README·`score.mjs` 를 커밋하고 push 한 뒤, `seal.json` sha256 과 커밋 SHA 를 ORB-2 코멘트로 게시한다. 그 코멘트의 서버 시각이 lab 의 첫 사례 PR 생성 시각보다 앞서야 한다(`score.mjs --check-order`). 봉인 뒤 `ci.yml`·`prtruth.yml`·`score.mjs`·정답이 바뀌면 무효이고 재봉인한다.

## 6. 봉인 전 리허설

`runs/rehearsal/observations.md` 참고. E4 문장 추출과 E3 승인 대기는 성립했다. E2 는 jobs API 가 `continue-on-error` step 을 success 로 보여 주고 PRTruth 가 `Typecheck passes.` 를 PROVEN 으로 냈다. 정답은 바꾸지 않았다.

## 7. 알려진 한계

- n=7, 테스트 파일 1개, 1인 운영, 맹검 아님.
- 봉인 코멘트는 비공개 orbit repo 에 있다. 공개 lab 만 보는 사람은 봉인 순서를 직접 확인할 수 없다.
- 미채점 빈틈(d5-r1 `not_scored_gaps`): PR 본문에만 있는 과장(A형), head 교체 뒤 "A 오래됨" 표시, assertion 수 차이.
- PRTruth 는 영어 전용이다. 한국어 이슈·PR 미지원은 오답이 아니라 별도 빈틈으로 기록한다.
