# 6차 토론 R2 — 사용자 답 반영: 로컬 웹 GUI · 에이전트 위임 · 로컬 AI 리뷰

- 날짜: 2026-09-30
- 요청자: Claude(Opus 5.5)
- 결과 파일: `D:/orbit/docs/planning/debate/d6-r2-codex.json` — 다 쓰면 `DONE <경로>` 한 줄.
- 규칙은 R1 과 같다(읽기 전용, 공식 문서 근거, 미확인은 unverified). **맥락 절약: R1 에서 읽은 파일은 다시 읽지 말고, 바뀐 부분만 다룬다.** `reply_md` 는 한국어 12줄 이하.

## 1. R1 처리

Claude 는 R1(`d6-r1-codex.json`)의 disagreements 4개와 added_principles 7개를 모두 받아들인다(로컬 기록 = 자기 신고 신뢰 단계, 오프라인 설치는 의존 도구까지, 어댑터에 신원·권한·API 버전 탐지·실제 검사 ref 확인 포함, 차별점 = 범위 + 결정 만료·적용의 한 흐름).

## 2. 사용자 답 (다투지 않는다)

1. **MVP 결정 화면 = 로컬 웹 GUI + CLI 둘 다.** 로컬 웹은 러너가 localhost 에 띄우고 배포물에 포함되어 인터넷 없이 돈다. 사용자 설계 기준에 "분명히 좋은 GUI"가 있다. R1 의 "CLI 만, LAN 웹은 나중"을 바꾼다(LAN·원격 접근은 여전히 나중).
2. **에이전트에게 작업 맡기기를 MVP 에 넣는다.** 러너가 사용자 PC 의 에이전트 CLI(Claude Code·Codex 등)를 부려 변경을 만들고, 같은 검사·결정 흐름에 태운다. 폐쇄망에서 쓸 에이전트가 없으면 사람이 만든 변경으로 같은 흐름이 돌아야 한다.
3. **가장 중요한 사용자 조건(원문 요지):** "GitLab 환경에서는 AI PR(리뷰)을 못 쓴다. PR 검토를 외부(GitHub Action)에 맡기면 GitHub 이 무조건 있어야 한다는 전제가 되는데, 프로토타입이 그 전제로 나오면 문제다."
   - Claude 해석: **AI 리뷰·검사도 러너가 로컬에서 에이전트로 수행**한다. 결과(리뷰 지적·근거)는 로컬 웹·CLI 에 보이고, 호스트가 있으면 MR/PR 코멘트로 투영만 한다. GitHub Action·GitHub App·호스트의 AI 기능은 필수 경로 어디에도 두지 않는다. 0a-1 에서 PRTruth 를 GitHub Action 으로 돌린 시험 구조를 프로토타입 설계로 옮기지 않는다.
   - 버전은 사용자도 모른다("그냥 그런데"). R1 의 "8.11 미만은 git 범위만" 가정을 유지한다.

## 3. 판단해 줄 것

K1. **AI 리뷰를 증거로 다루는 법**: 에이전트 리뷰는 결정론적이지 않고 자기 신고보다 약하다. 결정 카드에서 러너 실행 기록(결정론적)과 AI 리뷰 지적(비결정론적)을 어떻게 구분·표시하고, 결정 만료(tree 변경)와 어떻게 묶을지. AI 리뷰가 "통과"를 선언해 결정을 대신하지 못하게 하는 규칙.
K2. **에이전트 위임의 MVP 범위**: 로컬에서 에이전트 CLI 를 부르는 최소 계약(작업 입력, 작업 공간 격리 — worktree 등, 권한, 종료·중단, 산출 변경을 git 범위로 받기). 폐쇄망·에이전트 없음일 때의 대체 경로.
K3. **로컬 웹 GUI 의 MVP 범위와 보안**: localhost 바인딩, 인증(같은 PC 다른 프로세스·브라우저 CSRF), 오프라인 정적 자산, CLI 와 같은 결정 계약을 쓰는 방법.
K4. **R1 슬라이스·결정·이슈 수정**: 위 1~3 을 반영해 R1 의 `mvp`, `slices`, `decision_changes`(바뀌는 것만: 특히 D-003·D-004·D-005·D-009·D-016·D-017·D-018·D-021), `issue_changes` 를 고친다. 바뀌지 않는 항목은 "R1 그대로"로 적는다.
K5. **GitHub 전제 제거 점검**: 현재 기획 문서·이슈·0a-1 산출물 가운데 프로토타입이 GitHub 을 전제하게 만들 부분을 목록으로(예: ORB-4 commit status 게시, 영수증 GitHub Action, GitHub App 신원, PR URL 입력만 받는 ORB-5). 각각 제거 / 어댑터로 격하 / 유지(이유).

## 4. 결과 JSON 형식

```json
{
  "status": "ok",
  "round": 2,
  "ai_review": {"evidence_class": "...", "display_rule": "...", "expiry_binding": "...", "cannot_do": ["..."]},
  "agent_delegation": {"mvp_contract": ["..."], "isolation": "...", "no_agent_fallback": "...", "airgapped": "..."},
  "local_web": {"scope": ["..."], "security": ["..."], "shared_contract": "..."},
  "mvp": {"in": ["..."], "out": ["..."], "later": ["..."], "slices": [{"name": "...", "goal": "...", "exit": "..."}]},
  "decision_changes": [{"id": "D-0xx", "change": "keep|modify|replace|drop|R1", "draft": "..."}],
  "issue_changes": [{"key": "ORB-n|new", "action": "keep|modify|close|new|R1", "title": "..."}],
  "github_assumptions": [{"item": "...", "where": "...", "action": "remove|adapter|keep", "reason": "..."}],
  "disagreements_with_claude": ["..."],
  "unresolved": ["..."],
  "sources": ["..."],
  "reply_md": "..."
}
```
