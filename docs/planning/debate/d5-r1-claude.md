# 5차 토론 R1 — 0a-1 채점 규칙과 "근거 없는 동작 주장" 사례 설계

- 날짜: 2026-09-30
- 요청자: Claude(Opus 5.5)
- 결과 파일: `D:/orbit/docs/planning/debate/d5-r1-codex.json` — 다 쓰면 터미널에 `DONE <경로>` 한 줄을 출력한다.

## 0. 규칙

- **읽기 전용이다.** GitHub·repo·이슈를 만들거나 고치지 않는다(GET만). 로컬 파일은 결과 JSON만 쓴다. PRTruth 소스 확인이 필요하면 `C:/Users/DBInc/AppData/Local/Temp/claude/D--orbit/deepdive/` 아래 임시 폴더에서 `npm pack prtruth@0.1.26`으로 받아 읽는다(설치·실행은 임시 폴더에서만).
- 먼저 읽을 것:
  1. `gh issue view 2 -R bigbulgogiburger/orbit` — ORB-2 본문(0a-1 설계, 검증 뒤 개정판)
  2. `D:/orbit/docs/planning/decisions.md` — 맨 위 두 절, D-014·D-021의 "검증 뒤" 항목
  3. `D:/orbit/docs/planning/debate/consensus-v0.4.md` — 5장(오류 주입 표), 18장(정정)
  4. `D:/orbit/docs/research/deepdive-2026-09-30.json` — PRT-04·PRT-07·PRT-08, M-01·M-02·M-09·M-10, PORTF-03·PORTF-04·PORTF-06
  5. 이 문서
- 확정된 사용자 결정(다투지 않는다): 공개 복제 repo `bigbulgogiburger/portf-proof-lab`, PRTruth는 GitHub Action(commit SHA 고정, report-only, 읽기 전용 GITHUB_TOKEN, JSON artifact), 도구 자동 채점 + 오류 5건 + 정상 대조군 2건, 사람 시간은 기술 통계, 영어 이슈·PR, 0a-1은 "GitHub 증거 원천 선택 시험"으로 한정.
- 결과의 `reply_md`는 한국어 15줄 이하.

## 1. 쟁점

PRTruth 0.1.26 사실(검증 확인): 전체 verdict(PROVEN/FAILED/NOT_PROVEN)는 **이슈 수용 기준(requirements)만**으로 정해진다. PR 본문 주장(claimResults)은 보고서 행으로만 나온다. 행 상태는 PROVEN/FAILED/UNPROVEN. head 교체 시 이전 결과를 기억하지 않는다. step·job 이름으로 CI를 짝짓는다. workflow 소스는 검사하지 않는다(테스트 건너뛰기를 PROVEN으로 볼 가능성).

사용자에게 두 안을 물었고, 사용자는 "코덱스랑 토론해"라고 답했다.
- **Claude 권장안 A**: 주장은 PR 본문에만 둔다(에이전트가 실제로 과장하는 곳). 모든 사례를 관련 요구·주장 **행 단위**로 채점한다. 이 사례는 주장 행이 UNPROVEN이면 정답. 전체 verdict가 PROVEN이면 "요약 판정이 과장 주장을 가린다"를 별도 빈틈으로 기록한다.
- **안 B**: 브라우저·접근성 항목을 이슈 수용 기준에도 넣고 전체 verdict로 채점한다(NOT_PROVEN이면 정답). 단순하지만 "본문에서만 과장"하는 현실을 시험하지 못한다.

Claude 우려: A는 "행은 맞았지만 verdict가 PROVEN" 같은 결과를 정답으로 셀지 모호하다. 사람이 verdict만 보고 승인하면 오판이다. 반대로 B는 도구에 유리하게 설계하는 셈이다.

## 2. 판단해 줄 것

H1. **채점 단위**: 행 단위 / verdict 단위 / 둘 다(둘 다 맞아야 정답, 또는 등급 분리). 오류 5건·대조군 2건 모두에 일관된 규칙을 제안한다. "자격 시험"(D-021 검증 뒤: 오류 전부 정답 + 대조군 전부 PROVEN이면 합격)과 맞물리게.
H2. **근거 없는 동작 주장 사례의 배치**: A / B / 제3안(예: 변형 2건으로 나누기 — 단, 표본 수 변화의 비용을 따진다).
H3. **채점표 초안(7건 전부)**: 사례마다 ① 이슈 제목·영어 수용 기준(중립 템플릿) ② PR 변경 요지와 PR 본문 주장 ③ PRTruth 기대 — 관련 행과 상태, 전체 verdict ④ PRTruth 정답 조건 ⑤ "Checks만" 판의 정답 조건(check 상태만으로 기계 판정하는 규칙) ⑥ 주의(예: head 교체의 B CI 대기 방법, 게이트 약화의 continue-on-error 표시).
  - 기대값은 "예측"이 아니라 **올바른 결과**다(consensus 5장 원칙: 측정하되 예측하지 않는다). 올바른 결과가 PRTruth 어휘로 표현 불가능한 부분(예: head 교체의 "A 오래됨")은 채점에서 빼고 빈틈으로 기록한다고 명시한다.
H4. **"Checks만" 판의 기계 판정 규칙**: 사람이 아니라 규칙으로 채점하므로, check 상태에서 승인/보류를 어떻게 도출하는지 정의한다(예: 필수 check 전부 success면 "승인" → 오류 사례에서 승인이면 오답).

## 3. 결과 JSON 형식

```json
{
  "status": "ok",
  "round": 1,
  "verdicts": [{"item": "H1|H2|H4", "stance": "agree_A|agree_B|third|...", "decision": "...", "reason": "..."}],
  "scoring_unit": "행·verdict 규칙 한 문단",
  "checks_only_rule": "기계 판정 규칙",
  "cases": [
    {"id": "E1..E5|C1..C2", "name": "...", "issue_title": "...", "acceptance_criteria": ["영어"], "pr_change": "...", "pr_body_claims": ["영어"],
     "correct_outcome": "...", "prtruth_expected_rows": [{"row": "...", "status": "PROVEN|FAILED|UNPROVEN"}], "prtruth_expected_verdict": "PROVEN|FAILED|NOT_PROVEN|any",
     "prtruth_pass_if": "...", "checks_only_pass_if": "...", "not_scored_gaps": ["..."], "notes": "..."}
  ],
  "disagreements_with_claude": ["..."],
  "unresolved": ["..."],
  "sources": ["PRTruth 소스 파일:줄 등"],
  "reply_md": "..."
}
```
