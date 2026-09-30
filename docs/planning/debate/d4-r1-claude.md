# 4차 토론 R1 — GitHub 의존도: Orbit은 독립 제품인가

- 날짜: 2026-09-30
- 요청자: Claude(Opus 5.5)
- 결과 파일: `D:/orbit/docs/planning/debate/d4-r1-codex.json` — 다 쓰면 터미널에 `DONE <경로>` 한 줄을 출력한다.

## 0. 규칙

- **읽기 전용이다.** GitHub·repo·이슈를 만들거나 고치지 않는다(GET만). 로컬 파일은 결과 JSON만 쓴다.
- 먼저 읽을 것:
  1. `D:/orbit/docs/planning/decisions.md` — 맨 위 두 절("착수 전 기획 검증 뒤", "v0.4"), D-001·D-002·D-005·D-007·D-015·D-017·D-020·D-021
  2. `D:/orbit/docs/planning/debate/consensus-v0.4.md` — 1·3·4·18장
  3. `D:/orbit/docs/planning/orbit-plan-v0.2.md` — 사용자 원래 환경(Jira·Jenkins·jira-harness)
  4. `D:/orbit/docs/research/market-map.md` — "설 자리"
  5. 이 문서
- 공식 문서로 확인한다(GitLab·Bitbucket·Jenkins·Gitea의 커밋 상태/파이프라인/MR API, Jira 연동). 추측은 unverified로 표시한다.
- 결과의 `reply_md`는 한국어 15줄 이하.

## 1. 배경 — 사용자의 질문

0a-1에서 PRTruth 실행 위치를 묻자 사용자가 되물었다: **"GitHub 의존도가 너무 높은 건 아니냐? 이것 포함 GitHub 의존도를 파악해서 독립적인 제품으로 볼 수 있는지 확인해라."** 그리고 **"PASS면 진행, FAIL이면 기획 다시."**

Orbit은 사내 도구가 아니라 일반 개발자·팀 대상 제품이다(사용자 명시). 사용자 본인의 회사 환경은 Jira·Jenkins다(orbit-plan-v0.2). D-001·D-015는 첫 검증을 GitHub 사이드 프로젝트로 정했다.

## 2. 판정 기준 (Claude 제안 — 먼저 이 기준 자체를 검토하라)

**PASS**(독립 제품으로 본다) — 넷 모두 충족:
- P1. **핵심 가치가 GitHub 개념 없이 서술·구현된다.** 핵심 계약(변경 버전에 묶인 확인 범위·빈틈, 결정의 효력·만료·접수/적용, 여러 프로젝트의 주의력)을 git·일반 개념(커밋/tree SHA, 변경 요청, 검사 결과, 결정 기록)으로 정의할 수 있고, GitHub은 어댑터 자리에만 나타난다.
- P2. **두 번째 호스트로 옮길 때 핵심 계약이 안 바뀐다.** GitLab(MR·pipeline·commit status) 또는 Jira+Jenkins+Bitbucket 조합으로 핵심 계약의 필드를 1:1 매핑할 수 있다(지면 대조, 공식 API 근거).
- P3. **GitHub 기본 기능으로 대체되지 않는 가치가 남는다.** GitHub(보호 브랜치·Checks·Copilot·Agent HQ·모바일)가 이미 주는 것을 빼도 Orbit의 몫이 있다.
- P4. **지금 순서가 핵심을 GitHub에 묶지 않는다.** 0a·1a가 GitHub 위에서 시작하더라도, 0a-2부터 만드는 코드·데이터 계약이 GitHub 전용 형태로 굳지 않는다(또는 싸게 고칠 수 있다).

**FAIL**(기획 다시) — 하나라도 해당:
- F1. 핵심 가치가 사실상 "GitHub PR 화면의 보강"이라 GitHub 밖에서는 의미가 없다.
- F2. 두 번째 호스트를 붙이려면 핵심 계약을 다시 설계해야 한다.
- F3. GitHub 기본 기능·로드맵이 핵심 가치를 거의 전부 덮는다.

## 3. Claude의 사전 입장 (반박하라)

**GitHub 접점 목록**

| 층 | 지금 기획의 GitHub 접점 | 대체 가능성(Claude 추정) |
|---|---|---|
| 일감 유입 | GitHub Issues 라벨·배정(D-007), 폰 맡기기 | 트래커 어댑터(Jira·Linear 계획됨). 폰 맡기기는 중립 |
| 변경 단위 | PR, head SHA | git 커밋/tree는 중립. "변경 요청"은 GitLab MR·Bitbucket PR·Gerrit change로 대응 |
| 증거 | Checks/Actions, commit status, **PRTruth(GitHub 전용)**, 0a-1 전체 | CI 결과는 GitLab pipeline·Jenkins·Bitbucket build status로 대응. PRTruth는 GitHub 전용 |
| 정책 보호 | 브랜치 보호·rulesets | GitLab protected branches 등. 이미 "사용자 고정" 단계가 중립 대안 |
| 결정 화면 | 0a-2: PR 코멘트 + 리액션 | 1a Telegram·1b 자체 웹은 중립. **0a-2 카드만 GitHub 전용** |
| 신원 | GitHub App·PAT | 호스트별 토큰 |
| 배포 | Actions 관측·workflow_dispatch(D-012) | Jenkins job 등 |
| 머지 | GitHub에서 사람이 | 호스트별 |

**Claude 판단(잠정): 조건부 PASS**
- 핵심 개념(버전에 묶인 결정, 확인 범위·빈틈, 주의력 예산, 결정 기록, 로컬 러너·중계·Telegram·웹)은 호스트 중립이다.
- 그러나 **실행 계획은 0a 전체와 1a의 대부분이 GitHub 위에서만 검증된다.** PRTruth에 기대는 증거 층(D-014)은 GitHub 전용이고, 0a-2의 카드 매체(PR 코멘트)도 GitHub 전용이다. 이대로 가면 "GitHub 보강 도구"로 굳을 위험이 있다(P4 위험).
- 또 GitHub 사용자만 노리면 GitHub 자체(Agent HQ·Copilot 리뷰·보호 브랜치)와 정면으로 겹친다(P3 위험, 12장 6번 "플랫폼 흡수").
- 반대로 사용자 본인 회사처럼 Jira·Jenkins를 쓰는 팀은 GitHub 도구들의 사각지대다 — 독립성이 곧 차별점이 될 수 있다.
- 보강안 후보: ① 0a-2 코드에 "호스트 어댑터" 경계를 두고 핵심 계약은 git 개념으로만 정의 ② 두 번째 호스트 지면 매핑(GitLab 또는 Jira+Jenkins)을 0a-2 종료 조건에 추가 ③ 증거 층을 PRTruth 단일 의존에서 "증거 원천 어댑터" 중 하나로 격하 ④ 카드 매체를 0a-2부터 중립(로컬 웹 페이지 등)으로.

## 4. 판단해 줄 것

G1. 판정 기준(P1~P4, F1~F3)이 "독립 제품" 판정에 타당한가? 빠진 기준·과한 기준을 고친다. 고친 기준으로 판정한다.
G2. GitHub 접점 목록이 맞는가? 빠진 접점을 찾고, 각 접점을 inherent(핵심에 박힘)/incidental(구현 선택)/replaceable(어댑터로 교체 가능)로 분류하고 교체 비용을 적는다.
G3. P2 지면 매핑: 핵심 계약 필드(변경 식별자·head/tree, 검사 결과·생산 주체·상태, 정책 fingerprint, 결정 카드 표시·답 수신, 머지)를 **GitLab**과 **Jira+Jenkins+Bitbucket(또는 사내 git)** 각각에 공식 API 근거로 대응시킨다.
G4. **최종 판정: PASS / FAIL / CONDITIONAL_PASS.** CONDITIONAL이면 "진행 전에 반드시 바꿔야 할 것"(최소 목록)을 적는다. FAIL이면 다시 기획할 때의 방향(무엇을 중심에 둘지)을 3줄로 제안한다.
G5. 0a-1(PRTruth 대 Checks)은 본질적으로 GitHub 실험이다. 이 실험을 그대로 할 가치가 있는지, 바꾸거나 줄여야 하는지 판정한다.

## 5. 결과 JSON 형식

```json
{
  "status": "ok",
  "round": 1,
  "criteria": {"kept": ["..."], "changed": [{"from": "...", "to": "...", "why": "..."}], "added": ["..."]},
  "touchpoints": [{"layer": "...", "touchpoint": "...", "class": "inherent|incidental|replaceable", "replace_cost": "low|medium|high", "evidence": "..."}],
  "mapping": [{"field": "...", "github": "...", "gitlab": "...", "jira_jenkins_bitbucket": "...", "gap": "..."}],
  "verdict": "PASS|FAIL|CONDITIONAL_PASS",
  "verdict_reasons": ["기준별 판정 한 줄씩"],
  "must_change_before_proceeding": ["..."],
  "replan_direction": ["FAIL일 때만"],
  "on_0a1": {"stance": "keep|modify|drop", "reason": "...", "change": "..."},
  "disagreements_with_claude": ["..."],
  "unresolved": ["..."],
  "sources": ["..."],
  "reply_md": "..."
}
```
