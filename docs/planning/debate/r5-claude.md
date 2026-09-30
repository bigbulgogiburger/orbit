# Orbit 설계 토론 — 라운드 5 (마지막 대조 확인)

Claude가 R1~R4를 합쳐 합의 문서를 썼다: `D:/orbit/docs/planning/debate/consensus-v0.3.md`. 사용자에게 올리기 전에, 이 문서가 토론 내용을 정확히 옮겼는지 대조해 달라. 원자료는 같은 폴더의 `r1-codex.json`~`r4-codex.json`, `r2-claude.md`~`r4-claude.md`, 그리고 `D:/orbit/docs/planning/decisions.md`다.

## 특히 확인할 것 — R4 뒤에 Claude가 더한 내용

1. D-016 행: "봇은 중계 쪽에서 돈다. 러너가 텔레그램에 직접 붙는 방식은 기본안에서 뺀다." decisions.md의 D-016에는 봇 구성(공용 / 사용자별)이 미정으로 남아 있었다.
2. D-009 행: 원래 D-017이 2단계로 미뤘던 "WSL2·컨테이너 격리 실행"을 1b의 격리 진단으로 앞당긴다.
3. 7장 약관 항목: 제품 이름과 로고에 Claude Code·Anthropic·OpenAI 이름을 쓰지 않는다.
4. 10장 끝 "새로 더하는 것"과 14장의 질문 2(어느 PC에서 돌리는가).
5. 12장 "누가 무엇을 양보했나"가 당신의 입장을 공정하게 적었는가.

## 판정 기준

- 문서가 당신이 동의하지 않은 것을 합의처럼 적었거나, 당신의 입장을 틀리게 옮겼거나, 사실이 틀린 곳만 지적하라.
- 문체나 취향 차이는 지적하지 않는다.
- 파일을 수정하지 말 것. 한국어로 쓸 것.

## 결과

- 결과 JSON 파일을 `D:/orbit/docs/planning/debate/r5-codex.json`에 UTF-8로 쓴다. 그 파일이 유일한 산출물이다.
- 모양: `{"status":"ok","round":5,"faithful":true|false,"issues":[{"section":"...","quote":"문서의 해당 문장","problem":"...","fix":"고칠 문장"}],"additions_verdict":[{"item":"1~5","verdict":"agree|disagree|partial","reason":"..."}]}`
- 다 쓰면 마지막 줄에 `DONE D:/orbit/docs/planning/debate/r5-codex.json`만 출력하고 멈춘다. 파일을 쓰지 못하면 이유를 `D:/orbit/docs/planning/debate/r5-codex.json.error.txt`에 쓴다. 사용량 한도에 걸리면 `{"status":"limit","summary":"<사유>"}`만 쓴다.
