# ORB-132 개발 가이드 — 스킬 꾸러미를 Claude 스킬처럼 폴더로

> **한 줄로(ELI5)**: 지금 스킬은 종이 한 장(`SKILL.md`)이다. Claude 스킬처럼 **서류철 하나**로 바꾼다 — 맨 앞 장은 `SKILL.md`(YAML 머리말 + 절차), 뒤에 참고 글(`references/`)·실행 코드(`scripts/`)·양식(`assets/`)·시험 문장(`evals/evals.json`)을 끼울 수 있다. 승인 카드는 서류철 전체에 도장을 찍고, Orbit 은 그 안의 어떤 파일도 실행하지 않는다.

- 이슈: #132 · 다음 이슈 #133(스킬 만들기 대화)이 이 형식을 쓴다
- 결정: `docs/planning/decisions.md` D-026 "2026-10-27 변경"(사용자 승인, 이 브랜치에서 덧붙임)
- 참고 원문: anthropics/claude-plugins-official `plugins/skill-creator/skills/skill-creator/SKILL.md` "Anatomy of a Skill"·"Progressive Disclosure"

## 요구

| # | 요구(검증 가능한 문장) | DoD |
|---|---|---|
| R1 | 스킬은 꾸러미(폴더)다: 필수 `SKILL.md` + 선택 `references/`·`scripts/`·`assets/`·`evals/evals.json`. 그 밖의 최상위 이름은 거절한다. | D2 |
| R2 | `SKILL.md` 머리말은 **YAML**(`---` 줄 ~ `---` 줄)이다. 키는 `name`(필수, `SKILL_NAME`)·`description`(필수)·`compatibility`(선택)만, 값은 한 줄 스칼라(따옴표 있음/없음)만 받는다. 모르는 키·여러 줄 값·앵커·태그 등 그 밖의 YAML 은 거절한다(런타임 의존성 0 — 작은 손 파서). 옛 `---json` 머리말도 계속 읽는다. | D2 |
| R3 | 꾸러미 한도: **글 파일만**(UTF-8 로 온전히 풀리고 NUL·제어·방향 문자 없음 — 기존 `text`/`parseSkillMd` 규칙 재사용), 파일 수 ≤ 32, 파일당 ≤ 64KB, 합 ≤ 256KB, `SKILL.md` 는 지금 상한(24KB) 유지. 경로는 `/` 로 나눈 상대 경로, 각 조각 `^[A-Za-z0-9._-]{1,64}$`, `.`/`..`/빈 조각·역슬래시·절대 경로·대소문자만 다른 중복 거절, 깊이 ≤ 4. 디스크에서 읽을 때 심볼릭 링크·정션은 거절(lstat). | D2, D3 |
| R4 | 모든 파일에 기존 비밀 거절을 건다(`maskSecrets` 결과가 원문과 다르면 거절, 어느 파일인지 오류에 경로만 — 값은 안 보임). `evals/evals.json` 은 JSON 모양(`skill_name`·`evals[]{id, prompt, expected_output?, files?, expectations?[]}`)을 검사한다 — #133 이 쓴다. | D2 |
| R5 | **꾸러미 해시**: 파일이 `SKILL.md` 하나뿐이면 그 바이트의 sha256(옛 해시와 같음 — 이미 있는 제안·활성 판이 만료되지 않는다). 둘 이상이면 경로 사전순으로 `path\0sha256(bytes)\n` 을 이은 목록의 sha256(`sha256:` 머리 유지). `baseHash`·`proposalHash` 모두 이 규칙. 줄 끝은 지금처럼 `\r\n`→`\n` 정규화한 바이트로 저장·해시. | D3 |
| R6 | 저장: 제안은 `skills/_proposed/<id>/`(폴더, 배타 생성 — 이미 있으면 CONFLICT), 활성·은퇴는 `skills/<global|project/<pid>>/<name>/<version>/`(지금도 폴더 — 그 안에 꾸러미 전체). 옛 `_proposed/<id>.md` 는 계속 읽는다. 적용 직전 재확인(기준 판 꾸러미 해시·제안 꾸러미 해시)과 "같은 바이트 그대로 옮기기"를 폴더 단위로 한다. 반쯤 옮겨진 상태가 남지 않게(임시 폴더에 다 쓴 뒤 이름 바꾸기, 실패하면 치움). | D3 |
| R7 | 제안 입력: 기존 `text`(SKILL.md 한 장)도 받고, 새로 `files: [{path, content}]` 도 받는다(둘 다 주면 거절). API `POST /api/skills`·CLI(있으면)·요약 run(`summary.ts`)이 같은 함수를 탄다. 요약 run 의 두뇌 답 형식은 이번엔 바꾸지 않는다(한 장 꾸러미) — YAML 머리말도 받도록만. | D2, D4 |
| R8 | 승인 카드 본문: 꾸러미 해시 + **파일 목록 전부**(경로·바이트·sha256 앞 12자) + `SKILL.md` 미리보기. `scripts/` 파일은 "실행 코드 — Orbit 은 실행하지 않습니다" 표시와 함께 전문(카드 본문 상한을 넘으면 나머지는 스킬 화면에서 — 단 해시는 전체를 묶는다). | D4 |
| R9 | 두뇌 지시 주입(`skillsContext`): 목록(이름·설명)은 그대로. 질의와 맞은 스킬은 `SKILL.md` 전문 + **다른 파일 목록**(경로·크기), 그리고 남는 바이트 상한 안에서 `references/` 글. `scripts/`·`assets/` 본문은 주입하지 않고 목록에 "(실행 코드 — 필요하면 사람이 보고 씀)"만. 꾸러미 해시가 기록과 다르면 지금처럼 붙이지 않는다. [자료] 울타리 규칙(§5.6)은 그대로. | D5 |
| R10 | API `GET /api/skills/:id` 가 꾸러미 파일 목록과 각 파일 글(상한 안)을 돌려준다. 화면 스킬 상세에 **파일 나무 + 미리보기**(선택한 파일), `scripts/` 는 경고 배지. "새 스킬 제안" 입력은 이번엔 `SKILL.md` 한 장(YAML 템플릿으로 바꿈) 그대로 — 대화형 만들기는 #133. `npm --prefix ui run build` 로 `web/` 갱신. | D6 |
| R11 | 끄기·되돌리기(옛 판 꾸러미를 새 제안으로)·같은 바이트 재사용·"지금 활성 판과 같음" 거절이 꾸러미 해시로 그대로 돈다. | D3 |
| R12 | 문서: 명세 §5.7·§4.2 skills 행, `CLAUDE.md` 의 스킬 관련 문구(있으면), `.claude/docs/reference/architecture.md` 스킬 줄을 꾸러미로 맞춘다. `decisions.md` 는 이미 고쳤다 — 더 고치지 않는다. | D7 |

## 범위 밖
- 스킬 만들기 대화·시험·평가(#133). 요약 run 이 여러 파일 꾸러미를 내게 하는 것(#133 에서 같이).
- 바이너리 assets(그림·글꼴). 이번엔 글 파일만 — 오면 거절 사유를 분명히.
- 위임 작업 폴더에 스킬 파일을 깔아 주는 일. 두뇌는 [자료]로만 본다.
- 스킬 파일을 Orbit 이 실행하는 어떤 길도.

## 지켜야 할 것(CLAUDE.md Key Rules 중 관련)
- 활성은 **적용된** 승인 카드로만, 사람이 본 바이트와 같을 때만. 접수만으로 켜지 않는다.
- 두뇌 답·사람 입력은 자료다 — 경로·크기·비밀·모양 검사 뒤에만 디스크에 쓴다. 쓰기는 `ORBIT_HOME/skills` 밖으로 절대 나가지 않는다(경로 조립 뒤 `resolve` 로 접두사 재확인).
- 런타임 의존성 0, 계약 파일(`src/contract/*`) 무관. 테스트를 약하게 고쳐 초록을 만들지 않는다.
- Windows: 줄 끝 CRLF 작업 사본, 경로 구분자 — 꾸러미 경로는 늘 `/` 로 저장하고 디스크 조립만 `join`.

## DoD (프로브)
| id | 무엇 | 어떻게 |
|---|---|---|
| D1 | 타입 검사 | `npm run typecheck` |
| D2 | 형식·한도·YAML·비밀·evals 모양 — 통과 예제 + 거절(`reject:`) 예제가 각각 돈다(모르는 키·여러 줄 YAML·`..`·역슬래시·대소문자 중복·33번째 파일·64KB 초과·NUL·비밀·잘못된 evals) | `npx tsx --test test/skills/package.test.ts`(새 파일) |
| D3 | 해시 규칙(한 장 = 옛 해시), 폴더 제안·적용·만료(기준 꾸러미의 아무 파일 한 바이트만 바꿔도 만료, 제안 꾸러미 파일 추가·삭제도 만료), 은퇴·되돌리기, 옛 `.md` 제안 읽기, 심볼릭 링크 거절 | `npx tsx --test test/skills/skills.test.ts test/skills/package.test.ts` |
| D4 | API `files` 제안·카드 본문(파일 목록·scripts 표시)·`text`+`files` 동시 거절·권한(기존 규칙) | `npx tsx --test test/skills/api.test.ts` |
| D5 | 주입: SKILL.md + 파일 목록 + references 는 상한 안, scripts·assets 본문 없음, 해시 불일치면 안 붙음 | `npx tsx --test test/skills/skills.test.ts` 또는 `test/memory/memory.test.ts` 의 맥락 시험 |
| D6 | 화면 소스 시험(파일 나무·scripts 배지) + `web/` 빌드 재현 | `npx tsx --test test/skills/ui-source.test.ts` · `npm --prefix ui run build` |
| D7 | 기존 스킬·요약·기억·메모리 시험 전부 | `npx tsx --test "test/skills/**/*.test.ts" "test/memory/**/*.test.ts"` |
