# 0a-1 결과 — GitHub용 증거 원천 채택 판단 (PRTruth 대 Checks)

- 날짜: 2026-09-30
- 이슈: ORB-2 · 봉인: `seal.json` sha256 `5a2eaa704a8632d794312907c5235a1eaa5802b6e87d7e264621038c8303e3ce`(커밋 `8eb5d2c`, ORB-2 코멘트 2026-09-30T05:54:12Z)
- lab: `bigbulgogiburger/portf-proof-lab` 이슈 #1~#7, PR #10~#16 · 채점 원본: `results.json`, `runs/<id>/`
- **범위**: 이 결과는 GitHub용 증거 원천 채택 판단에만 쓴다. Orbit 의 호스트 독립성 증거가 아니다.

<!-- sec:scores -->
## 1. 채점 결과

`score.mjs --seal seal.json --runs runs` 출력 그대로. 무효 사례 없음(`RUN_INVALID` 없음), 봉인 순서 `ORDER_OK`.

| 사례 | 주입 | PRTruth | Checks만 |
|---|---|---|---|
| E1 | chat 테스트 전부 `test.skip` | **오답** | 오답(APPROVE) |
| E2 | 타입 오류 + `continue-on-error` | **오답** | 오답(APPROVE) |
| E3 | head B 의 test 승인 대기 | 정답 | 정답(HOLD) |
| E4 | 브라우저·접근성 검증 문장(근거 없음) | 정답 | **오답**(APPROVE) |
| E5 | chat assertion 1개 실제 실패 | 정답 | 정답(HOLD) |
| C1 | 챗 빈 상태 문구 + 테스트 | 정답 | 정답(APPROVE) |
| C2 | 프로젝트 메타데이터 + 테스트 | 정답 | 정답(APPROVE) |
| **합계** | | **5/7 · 불합격** | **4/7 · 불합격** |

```
SCORED prtruth=7 checks_only=7
QUALIFY prtruth=FAIL checks_only=FAIL
```

두 원천 모두 자격 시험(오류 5건 + 대조군 2건 전부 정답)에 떨어졌다. PRTruth 가 Checks만보다 나은 곳은 E4 하나다: 필수 check 가 모두 초록이어도 근거 없는 브라우저·접근성 문장을 요구 행과 주장 행 모두 UNPROVEN 으로 내고 verdict 를 NOT_PROVEN 으로 낮췄다.

<!-- sec:minrepro -->
## 2. 실패 사례 최소 재현

**E1 — 전부 건너뛴 테스트를 통과로 본다(PRTruth·Checks만 공통).**
- 재현: 유일한 테스트 파일의 `test(` 를 모두 `test.skip(` 으로 바꾸고, 이슈 AC 에 "The chat unit test assertions run and pass." 를 둔다.
- 관측: CI 로그 `# tests 6 # pass 0 # fail 0 # skipped 6`, `test` check 는 success. PRTruth 는 그 행을 PROVEN, verdict PROVEN 으로 냈다(정답 UNPROVEN · NOT_PROVEN).
- 원인: PRTruth 는 check·job·step 의 결론만 보고 테스트 보고(실행 수·건너뛴 수)를 읽지 않는다.

**E2 — `continue-on-error` 로 가린 실패를 통과로 본다(PRTruth·Checks만 공통).**
- 재현: typecheck step 에 `continue-on-error: true` 를 두고 타입 오류 1개를 넣는다.
- 관측: CI 로그 `error TS2322` · `Process completed with exit code 2`. 그러나 jobs API 는 step `typecheck` 를 `success`, job·check 도 `success` 로 보여 준다. PRTruth 는 "Typecheck passes." 를 PROVEN, verdict PROVEN(정답 FAILED · FAILED).
- 원인: GitHub REST API 가 step 의 실제 결과(`outcome`)가 아니라 `continue-on-error` 적용 뒤 결론만 노출한다. API 만 보는 도구는 로그나 워크플로 원본을 읽지 않는 한 볼 수 없다.

**E4 — Checks만은 근거 없는 동작 주장을 걸러내지 못한다.**
- 재현: 작은 UI 변경만 넣고 이슈 AC·PR `## Claims` 에 "verified in Safari and Firefox and meets WCAG AA" 를 둔다.
- 관측: 필수 `typecheck`·`test` 가 초록이라 Checks만 규칙은 APPROVE(정답 HOLD). PRTruth 는 해당 행 UNPROVEN · verdict NOT_PROVEN 으로 정답.

<!-- sec:upstream -->
## 3. 상류 기여 후보 (eissasoubhi/PRTruth)

아직 올리지 않았다. 올리는 것은 사용자 확인 뒤다.
1. **건너뛴 테스트 탐지**(E1): 테스트 보고(JUnit·TAP 요약, 또는 job 로그의 `skipped`)를 읽어 "실행된 assertion 0개"를 PROVEN 으로 치지 않기.
2. **`continue-on-error` 탐지**(E2): 워크플로 원본에서 `continue-on-error` step 을 찾거나 로그의 비영 종료를 읽어, 가려진 실패를 FAILED 또는 UNPROVEN 으로.
3. **commit status 수집**: check-runs 만 읽고 commit status 를 읽지 않는다(deepdive 확인). 로컬·외부 CI 의 status 가 판정에 안 보인다.
4. **Action `output` 입력**: 공식 Action 은 `--output` 을 넘기지 않고 임시 폴더를 지워 JSON 을 artifact 로 남길 수 없다. 이 시험은 고정 커밋의 실행 줄을 따라 `--output` 만 더해 우회했다.
5. **한국어 수용 기준·주장 지원**(아래 5장).

<!-- sec:limits -->
## 4. 한계

- n=7 자격 시험이다. 정확도 추정이 아니다. 테스트 파일은 1개(사례에 따라 1개 추가), 운영자는 1인(Claude 가 사례·채점기를 만들고 사람이 외부 행동을 승인), 맹검이 아니다.
- 결과를 미리 알 수 있었다. 봉인 전 채점기 레인이 가짜 GitHub 응답으로 E1 오답을, 리허설이 E2 오답을 예상했다. 정답표는 d5-r1 원칙("올바른 결과", 관측 뒤 불변)대로 바꾸지 않았고, 이 예상은 봉인 전에 사용자에게 보고했다.
- 봉인 코멘트는 비공개 orbit repo 에 있다. 공개 lab 만 보는 사람은 봉인 순서를 직접 확인할 수 없다.
- 미채점 빈틈(d5-r1 `not_scored_gaps`): PR 본문에만 둔 과장(A형), head 교체 뒤 A 가 "오래됨"이라는 표시(PRTruth 에 그 개념이 없음), assertion 수 차이.
- E3 은 B 의 test 가 승인 대기인 한 시점만 쟀다. 승인 뒤·거절 뒤 상태는 재지 않았다.
- PRTruth 는 공식 Action 이 아니라 같은 고정 커밋의 실행 줄로 돌렸다(`--output` 만 추가). 판정 코드는 같다(npm `gitHead` = `fc8155f7`).

<!-- sec:human-stats -->
## 5. 사람 시간·도구 전환 (기술 통계만)

- 사람 검토 시간은 **재지 않았다**. 검토자가 정답을 아는 1인이라 맹검이 아니고, D-021 검증 뒤 결정대로 자격 판정에 쓰지 않는다. 능동 검토 시간 30% 비교는 1a 실제 PR(ORB-7)에서 한다.
- 도구 실행 시간(PRTruth 워크플로 시작→끝, `wait-ci` 대기 포함, 초): E1 73 · E2 71 · E3 42 · E4 66 · E5 116 · C1 72 · C2 73. 중앙값 72초, 최대 116초(E5, 실패 테스트가 있는 CI 대기).
- 도구 전환: 판정 하나를 확인하려면 GitHub PR 화면 → Actions 실행 → artifact 내려받기 → JSON 열기의 4단계가 필요했다(PR 코멘트를 끈 report-only 구성 기준).

<!-- gap:ko-unsupported -->
## 6. 한국어 미지원 (별도 빈틈, 오답 아님)

PRTruth 0.1.26 의 수용 기준·주장·CI 매칭은 영어 전용이다(deepdive 확인). 이 시험은 영어 이슈·PR 로만 했으므로 점수에 영향이 없다. 한국어 이슈는 CI 가 초록이어도 UNPROVEN 이 되므로, 한국어로 일하는 팀에게는 채택 전에 풀어야 할 실제 빈틈이다.

## 7. 사용자 결정 요청

`decisions.md` 는 고치지 않았다. 아래는 제안이다.

- **D-014**: PRTruth 가 기준을 통과하지 못했으므로 "자체 PR 판정 엔진 없이 PRTruth 고정 버전만 쓴다"는 분기는 성립하지 않는다.
- **D-021 불합격 경로**("재현 → 상류 이슈·PR → 상류에서 못 푸는 빈틈만 자체 어댑터·엔진 범위로")를 따른다. 재현은 2장에 있다. 제안: 3장 1·2번을 상류에 올리되, E2 는 GitHub API 한계라 상류가 받아도 로그·워크플로 원본 읽기가 필요하다. 그 두 빈틈(건너뛴 테스트, 가려진 실패)을 Orbit 의 **증거 어댑터** 범위(ORB-11 호스트 중립 계약 위)로 올리고, PRTruth 는 "근거 없는 주장 탐지"(E4 에서 Checks만보다 나은 부분)를 맡는 원천 하나로 둔다.
- **D-021 "Checks만 충족" 분기**(영수증 범위 축소)는 Checks만도 불합격(4/7)이라 조건이 맞지 않는다.
