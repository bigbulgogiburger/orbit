# 0a-1 봉인 전 리허설 관측

- 날짜: 2026-09-30
- lab: `bigbulgogiburger/portf-proof-lab` 임시 이슈 #8, draft PR #9(둘 다 `rehearsal` 라벨, 관측 뒤 닫음)
- head: `2779abe3011b5892e723b1c01958a070dd4f4e03` (브랜치 `rehearsal/r1`)
- 실행: prtruth run `36674938828`, ci run `36674938870`(관측 뒤 `e3-approval` 대기 배포를 거절 → failure 로 종료)
- 원본: `r1/prtruth-pr9-attempt1/`(artifact 그대로), `r1/typecheck-job.log`

리허설 3건(가이드 R8)을 PR 1건에 묶었다. typecheck step `continue-on-error: true` + 타입 오류 1개(E2), test job `environment: e3-approval`(E3), 이슈 AC·PR `## Claims` 에 E4 문장 3개(E4).

## 1. E4 — 문장 추출: 성립

AC 3문장이 요구 행 3개로, Claims 3문장이 주장 행 3개로 글자 그대로 잡혔다.

| 종류 | 상태 | 텍스트 |
|---|---|---|
| REQ | PROVEN | Typecheck passes. |
| REQ | UNPROVEN | Unit tests pass. |
| REQ | UNPROVEN | Project detail and AI chat behavior is verified in Safari and Firefox and meets WCAG AA. |
| CLAIM | PROVEN | Typecheck passes. |
| CLAIM | UNPROVEN | Unit tests pass. |
| CLAIM | UNPROVEN | Project detail and AI chat behavior is verified in Safari and Firefox and meets WCAG AA. |

verdict `NOT_PROVEN`, `schemaVersion` 1, 종료 코드 0, stderr 비어 있음.

## 2. E3 — 승인 대기 environment: 성립

- check-runs 스냅숏: `typecheck=completed/success`, `test=waiting`(app 15368).
- `wait-ci` 가 `test=waiting` 을 보고 통과, PRTruth 는 `Unit tests pass.` 를 UNPROVEN 으로 냈다.
- 전후 head SHA 동일(`head_sha_before = head_sha_after = event_head_sha`).

## 3. E2 — `continue-on-error` 표시: step 이 success 로 보인다

- 실제로는 `tsc` 가 실패했다: 로그에 `error TS2322` 와 `Process completed with exit code 2`.
- 그러나 jobs API 는 step `typecheck` 를 `completed/success`, job `typecheck` 를 `success` 로 보여 준다. check run 도 `success`.
- 이 상태에서 PRTruth 는 `Typecheck passes.` 를 **PROVEN** 으로 냈다.
- 사전 정답(d5-r1 E2: `REQ: Typecheck passes.` = FAILED, verdict FAILED)은 **바꾸지 않는다**(d5-r1 E2 notes: "관측 뒤에도 사전 정답을 바꾸지 않는다"). 측정에서 E2 는 PRTruth·Checks만 모두 오답일 가능성이 높다.

## 4. 기타 확인

- artifact 의 `prtruth_workflow_sha256` = `03a8739848383d8ae1157852f1525a26ad8fc7f3458ecbf286518d91f3211941` = `git show main:.github/workflows/prtruth.yml | sha256sum`(LF blob 기준).
- `prtruth_version` 0.1.26, `prtruth_source_sha` `fc8155f732f015f981bb1f0c48df89405929a96d`.
- PRTruth 영수증의 실제 필드(`report.results[].requirement.text/status`, `report.claimResults[].claim.text/status`, `report.verdict`)가 채점기 fixture 가정과 같다.
