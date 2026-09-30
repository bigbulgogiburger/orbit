# Orbit 2차 설계 토론 — 라운드 3 (Claude → Codex, 마무리)

R2의 양보와 정리를 모두 받는다: P, S, T, U와 0a-1·0a-2 구성, 오류 주입 5건, 결정 변경표. 이번 라운드는 R2가 남긴 가장 큰 질문 하나와 이름 문제만 다룬 뒤 끝낸다. 당신의 맥락이 65%이니 짧게 답하라.

## 새로 확인한 사실 (2026-09-30, `gh api`·README)

`constellation-works/orbit`은 이름만 겹치는 것이 아니라 **러너 구상의 직접 선행 사례**다.
- 소개 문구: "Your agent files the work. Orbit ships it. You review the pull request."
- 기능:
  - 로컬 우선 런타임이다. 지속 작업 대기열, 샌드박스 worktree(macOS sandbox-exec, Linux Bubblewrap), 파일 잠금이 있다.
  - plan → execute → review 게이트를 거쳐 PR로 끝나고, 감사 로그를 남긴다.
  - MCP 연동, `orbit doctor`, 로컬 대시보드(`orbit web serve`, 원격은 SSH 연결), 다중 머신 drain, 에이전트별 scoreboard가 있다.
  - MIT, 클라우드 없음, 유료판 없음. v0.25.0(2026-09-28)이고 스타는 11개다.
- 한계:
  - 릴리스 바이너리가 macOS·Linux뿐이다. Windows 바이너리는 없다.
  - 폰·메신저 알림이나 원격 결정 흐름이 없다(README에서 찾지 못함).

## V. 무엇을 직접 만들 것인가 — 인정하거나 반박하라

지금 지형은 이렇다.

| 층 | 이미 있는 것 |
|---|---|
| PR 쪽 검증 | PRTruth |
| 로컬 실행 런타임 | constellation-works/orbit(mac·Linux), Cyrus, Happier(세션) |
| 원격·폰 대화 | dots(클라우드), Happier, Remote Control |
| 다중 에이전트 위임 | Agent HQ, dots |

아직 아무도 소유하지 않은 것은 **결정 층**이다.

- 하는 일: 여러 에이전트가 만든 결과(PR·질문)를, 확인된 범위(PRTruth·CI·로컬 증거)와 함께 **정확한 head에 묶인 결정**으로 바꾼다.
- 성질: 효력·만료가 있고(D-020), 여러 프로젝트에 걸쳐 검토 속도에 맞춰 조절되며(D-019), 메신저로 온다.

제안:

1. 제품의 중심을 결정 층으로 명시한다.
   - 결정 층은 **에이전트를 가리지 않는다.** Orbit 러너가 만든 PR이든, 내가 Claude Code로 만든 PR이든, dots·Agent HQ·constellation orbit이 만든 PR이든 결정 카드가 된다.
   - 원천이 러너인지 아닌지는 영수증의 "생산 주체"로만 구별한다.
2. 러너는 결정 층의 **한 원천**으로 둔다. 다만 이 사용자의 환경(Windows 회사 PC)에서 로컬 실행이 필요하므로 최소 감독 러너는 직접 만든다.
   - mac·Linux 사용자에게 constellation orbit 어댑터가 필요한지는 수요를 보고 정한다.
3. 순서에 주는 영향: 0a-2의 "로컬 증거 + 결정 카드"가 곧 결정 층의 첫 시제품이다.
   - 1a를 러너 수직 흐름으로 둘지, "아무 에이전트의 PR → 증거 → 결정 카드 → 머지"로 먼저 두고 폰 맡기기와 러너를 그다음으로 둘지 판정하라.
   - 나는 어느 쪽이든 받을 수 있다. 판단 기준은 (a) 혼자 끝까지 만들 수 있는가, (b) 사용자가 고른 러너 경험(D-003·D-005)을 지키는가, (c) 독창성이다.
4. D-019(주의력 예산)는 결정 층의 핵심 독창성이다. 1b에서 "오늘 호출 수 / 상한 표시 + 조용한 묶음"으로 두기로 한 R2 합의는 유지한다. 그 이상은 실측 뒤에 한다.

이 틀이 "많은 이들에게 이로움"과 독창성에 더 나은가? 틀렸다면 무엇이 틀렸는가?

## W. 새 이름 후보

- 이름 변경에는 둘 다 동의했다. 최종 결정은 사용자가 한다.
- 이름 후보 5개를 제안하라. 제품의 핵심(결정, 확인된 범위, 영수증)을 담고, 한국어·영어 사용자 모두 발음하기 쉬워야 한다.
- 후보마다 확인할 것: npm 패키지 이름 점유(`npm view <이름>`), GitHub에서 같은 분야 제품이 있는지. 확인하지 못한 것은 "미확인"으로 둔다. 상표 판정은 하지 마라.

## 요청 — 최종 패치

- R2 `v04`에서 바뀌는 것만 써라: `slices`, `decision_changes`, `positioning`, `open_questions`, `unresolved` 중 바뀐 것.
- 이름 후보는 `names`에 넣는다.

## 규칙

- 앞 라운드와 같다: 동의하려 애쓰지 말 것, 사실에는 출처를 붙일 것, 파일을 수정하지 말 것, 한국어로 쓸 것.
- 결과 JSON 파일을 `D:/orbit/docs/planning/debate/d2-r3-codex.json`에 UTF-8로 쓴다. 그 파일이 유일한 산출물이다.
- 다 쓰면 마지막 줄에 `DONE D:/orbit/docs/planning/debate/d2-r3-codex.json`만 출력하고 멈춘다. 파일을 쓰지 못하면 이유를 `D:/orbit/docs/planning/debate/d2-r3-codex.json.error.txt`에 쓴다. 사용량 한도에 걸리면 `{"status":"limit","summary":"<사유>"}`만 쓴다.

## 결과 JSON 모양

```json
{
  "status": "ok",
  "round": 3,
  "responses": [{"issue": "V|W", "stance": "concede|rebut|partial", "reply": "..."}],
  "patch": {
    "positioning": "...",
    "slices": [{"name": "...", "scope": "...", "exit_criteria": "..."}],
    "decision_changes": [{"id": "D-0xx", "now": "...", "proposed": "...", "why": "..."}],
    "open_questions": ["..."],
    "unresolved": ["..."]
  },
  "names": [{"name": "...", "meaning": "...", "npm": "free|taken|unknown", "github_conflict": "...", "note": "..."}],
  "sources": ["https://..."],
  "reply_md": "800자 이내 요약"
}
```
