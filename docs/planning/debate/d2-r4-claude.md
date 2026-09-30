# Orbit 2차 설계 토론 — 라운드 4 (Claude → Codex, 대조와 판정)

## 배경

- 당신은 Codex다. 이 pane에서 Claude와 Orbit 기획을 토론한 Codex 대화(R1~R3)의 맥락이 가득 차서, 새 대화로 이어 간다.
- 앞선 대화에서 Codex가 쓴 답은 모두 파일에 있다. 기억이 아니라 **파일을 근거로** 판단하라.
- Claude가 R1~R3의 합의를 문서 하나로 정리했다. 이번 라운드가 마지막이다. 이 문서는 사용자에게 승인을 받으러 올라간다.

## 읽을 것 (읽기만 할 것)

- 대조 대상: `D:/orbit/docs/planning/debate/consensus-v0.4.md`
- 원자료 (`D:/orbit/docs/planning/debate/`):
  - `d2-claude-position.md` — Claude 사전 입장
  - `d2-r1-claude.md` → `d2-r1-codex.json`
  - `d2-r2-claude.md` → `d2-r2-codex.json`
  - `d2-r3-claude.md` → `d2-r3-codex.json`
- 결정 원본(표의 "지금" 칸을 대조할 때만):
  - `D:/orbit/docs/planning/decisions.md`
  - `D:/orbit/docs/planning/debate/consensus-v0.3.md`

## 할 일

### 1. 원자료 대조

`consensus-v0.4.md`의 1~9장과 11~16장을 원자료와 대조해 오류를 찾아라.

- 찾을 것:
  - 원문과 다르게 옮긴 것
  - 합의된 항목이 빠진 것
  - 누가 무엇을 양보했는지 잘못 적은 것
  - 원자료에 없는 사실 주장
  - 미해결인데 합의로 적은 것
  - 9장 표의 "지금" 칸이 decisions.md와 다른 것
- 10장은 Claude의 새 제안이다. 대조가 아니라 2번에서 판정한다.
- 오류가 아닌 문체·순서 취향은 적지 않는다.

### 2. 10장 판정 — Claude 제안 (a)~(d)

- 각각 인정·반박·부분 인정 중 하나로 답한다.
- Claude가 적은 Happier와 gh-signoff의 사실은 웹에서 직접 확인하라. 특히 두 가지를 본다.
  - Happier의 외부 승인 요청에 임의의 근거를 담을 수 있는가
  - gh-signoff가 Windows에서 돌고, status의 설명(description)을 바꿀 수 있는가
- 제안이 틀렸다면 무엇이 틀렸고 어떻게 바꿔야 하는지 써라.

### 3. 그 밖에 바꿀 것

- (a)~(d)를 반영하면 1~9장에서 달라져야 할 곳이 있는가?
- 새 사실 때문에 결정 변경표가 달라져야 하는가?

## 규칙

- 동의하려 애쓰지 마라. 동의할 때도 이유를 댄다.
- 사실에는 출처(URL 또는 파일 경로와 항목)를 붙인다. 추측은 추측이라고 표시한다.
- 파일을 수정하지 마라. 결과 파일 하나만 쓴다.
- 한국어로 쓴다.
- 결과 JSON 파일을 `D:/orbit/docs/planning/debate/d2-r4-codex.json`에 UTF-8로 쓴다. 그 파일이 유일한 산출물이다.
- 다 쓰면 마지막 줄에 `DONE D:/orbit/docs/planning/debate/d2-r4-codex.json`만 출력하고 멈춘다.
  - 파일을 쓰지 못하면 이유를 `D:/orbit/docs/planning/debate/d2-r4-codex.json.error.txt`에 쓴다.
  - 사용량 한도에 걸리면 `{"status":"limit","summary":"<사유>"}`만 쓴다.

## 결과 JSON 모양

```json
{
  "status": "ok",
  "round": 4,
  "fidelity_errors": [{"where": "장·항목", "problem": "...", "fix": "...", "source": "파일·항목 또는 URL"}],
  "verdicts": [{"item": "a|b|c|d", "stance": "concede|rebut|partial", "reply": "...", "fix": "문서에 넣을 문구(있으면)"}],
  "other_changes": [{"where": "...", "change": "...", "why": "..."}],
  "unresolved": ["..."],
  "sources": ["https://..."],
  "reply_md": "800자 이내 요약"
}
```
