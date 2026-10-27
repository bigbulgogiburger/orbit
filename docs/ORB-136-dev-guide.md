# ORB-136 개발 가이드 — 스킬 꾸러미를 Agent Skills 규격대로 + 시험 지시문·미시험 카드 문구

> **한 줄로(ELI5)**: Claude 의 유명한 스킬 세 개(frontend-design·internal-comms·mcp-builder)를 Orbit 에 넣어 보니 셋 다 문 앞에서 막혔다. 공개 규격이 허락하는 이름표(license 등)·폴더·긴 설명을 Orbit 이 몰랐기 때문이다. 규격대로 받아 주되, 실행 코드는 지금처럼 **보관만** 하고 두뇌에게 주지 않는다. 덤으로 시험 AI 가 "시험이다"라는 말에 일 대신 평가 글을 쓰던 것과, 시험 안 한 판의 카드 문구를 고친다.

- 이슈: #136 · 선행: #132(꾸러미)·#133(만들기 대화) · 발견: UAT39(Aside, 2026-10-27)
- 결정: `decisions.md` D-026 "2026-10-27 변경 2"(사용자 승인 — 규격대로 넓히기)
- 원문: agentskills.io/specification — 머리말 `name`(≤64)·`description`(≤1024)·`license`·`compatibility`(≤500)·`metadata`(문자열 묶음)·`allowed-tools`(실험), "A skill directory may contain any files and directories beyond the required SKILL.md"

## 요구
| # | 요구 | DoD |
|---|---|---|
| R1 | 머리말 `license`(≤500)·`allowed-tools`(≤1000, 보관만·권한 없음)·`metadata`(들여 쓴 `키: 값` 한 단, 1~32개, 키 `[A-Za-z0-9_.-]{1,64}`, 값 ≤500) 를 받는다. 옛 JSON 머리말도 같은 규칙. 비밀은 키·값 모두 거절 | D2 |
| R2 | 설명 ≤1024자, 이름 1~64자(넓히기만 — 기존 저장 스킬 그대로 읽힘) | D2 |
| R3 | 경로 모양·깊이·대소문자 중복 검사는 그대로, 최상위 이름 제한은 없앤다. 빈 폴더는 해시에 안 잡히므로 거절 | D2 |
| R4 | 파일 역할 `skillFileRole`: skill·evals·reference(폴더 안 .md·.markdown·.txt·.rst, evals/ 제외)·code(scripts/·실행 확장자·`#!`)·asset·other. 주입은 reference 만, 카드에 code 전문과 license·allowed-tools·metadata 표시 | D3 |
| R5 | 시험 run 지시문은 "사용자 요청을 실제로 처리한 답"만 — '스킬 시험'이라 알리지 않음. 비교(스킬 없음)에는 스킬 칸 자체를 빼기 | D4 |
| R6 | 시험하지 않은 반복의 제안 카드 참고 줄: "이 판은 아직 시험하지 않았습니다" | D4 |
| R7 | 화면·CLI 의 실행 코드 표시를 경로 접두사 대신 역할로 | D5 |

## DoD
| id | 무엇 | 어떻게 |
|---|---|---|
| D1 | 타입 검사 | `npm run typecheck` |
| D2 | 원조 모양 합성 꾸러미 통과·역할표, metadata 거절 11종·비밀, 경계(1024·64) | `npx tsx --test test/skills/package.test.ts` |
| D3 | 주입: examples/*.md 들어감, .py·`#!`·루트 LICENSE 본문 안 들어감, 카드에 코드 전문·라이선스 | `npx tsx --test test/skills/skills.test.ts` |
| D4 | 시험 지시문·비교 칸 없음·미시험 카드 문구 | `npx tsx --test test/skills/drafts.test.ts` |
| D5 | 화면 소스 시험 + 빌드 재현 | `npx tsx --test test/skills/ui-source.test.ts` · `npm --prefix ui run build` |
| H1 | 원조 3개 원본 폴더가 `parseSkillPackage` 통과(저장소에 싣지 않음 — scratchpad 검사) · 고친 판으로 Aside UAT 나머지 두 스킬 | 사람 확인 |
