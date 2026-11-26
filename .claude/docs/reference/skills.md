# 스킬 도메인 가이드 (ORB-30·132·133·136·138·140 · D-026)

> 참조 시점: `src/skills/`·`src/web/api/skills.ts`·`ui/src/pages/skills.tsx`·`skill-draft.tsx` 를 고치거나, 꾸러미 규격·주입·승인 카드·만들기 대화(시험·채점)를 바꿀 때
> 갱신 트리거: 꾸러미 한도·머리말 키·파일 역할·카드 본문 규칙·두뇌 지시문(BUILD/TEST/GRADE)·채점 근거 규칙·자동 요약의 근거·입장 규칙·두뇌에 넘기는 글의 가림이 바뀔 때, D-026 이 개정될 때

## 개요
- 스캔 경로: `src/skills/*.ts`(6개), `src/web/api/skills.ts`(`route(` 10개 - 그중 하나가 만들기 동작 8개로 펼쳐져 실제 길은 17개), `ui/src/pages/skills.tsx`·`skill-draft.tsx`, `test/skills/`(9개), `docs/planning/spec-v0.6.md` §5.7, `docs/ORB-132·133·136·140-dev-guide.md`
- **사양 원문은 spec §5.7**(규격·경계·저장·기준 해시·만들기 대화) - 이 문서는 코드 위치와 고칠 때 함정만
- 스킬 = Agent Skills 규격(agentskills.io/specification) 폴더 꾸러미. Orbit 은 스킬의 **어떤 파일도 실행하지 않는다** - 전부 검사된 글 자료
- 사람에게 보이는 글(오류·카드·만들기 화면 이유)은 해요체, 화면 낱말은 「모델」(두뇌)·「이슈」(일감)(#340·#436). 두뇌 지시문(`draft-format.ts` 의 `*_INSTRUCTIONS`·`RETRY_INSTRUCTIONS`)은 예외로 평서체 그대로

## 상태 전이
```mermaid
stateDiagram-v2
  [*] --> proposed: proposeSkill (요약 run · 웹 · CLI · 만들기 대화 제안)
  proposed --> active: skill-activate 카드 적용 + 기준·제안 해시 재확인
  proposed --> [*]: 카드 거절·만료
  active --> retired: retireSkill
  retired --> proposed: revertSkill (옛 꾸러미를 새 제안으로)
```
만들기 대화(`skill_drafts`)는 따로 `open → proposed → closed`.

## 파일
| 파일 | 책임 |
|------|------|
| `package.ts` | 규격 파싱·검사: `SKILL_NAME = /^[a-z0-9-]{1,64}$/`, 한도(`MAX_PACKAGE_FILES` 32·파일 64KB·합 256KB·SKILL.md 24KB), `parseSkillMd`(YAML/옛 JSON, `HEAD_KEYS` = name·description·compatibility·license·allowed-tools·metadata), `skillFileRole`, `readSkillPackage`/`writeSkillPackage`(lstat·경계·원자 저장), 꾸러미 해시 |
| `skills.ts` | `skills` 표·`proposeSkill`·`retireSkill`·`revertSkill`·`packageApprovalBody`(카드 본문)·`skillsContext`(주입)·`SKILL_KIND = "skill-activate"` |
| `summary.ts` | 위임 뒤 요약 요청(`skill-summary` 별도 run, `admit(kind:"review", trigger)` - 요청 줄이 `human` 이 아니면 `leaveRuns: 1`)·대기열·`recoverStaleRequests` |
| `drafts.ts` | 만들기 대화 원본: `skills/_drafts/<id>/chat.jsonl` + `iteration-<n>/` 꾸러미·evals·시험·채점·의견, DB `skill_drafts` 는 목록·상태·점유. `proposeDraft`·`comparison` |
| `draft-runs.ts` | `buildTurn`·`testDraft`·`stopDraft` - 빈 임시 폴더의 읽기 전용 호출, run 종류 `skill-build`·`skill-test`·`skill-grade`(각자 run·원장) |
| `draft-format.ts` | 두뇌 JSON 검사 `parseBuild`·`parseEvals`·`parseGrade`, 지시문 `BUILD_INSTRUCTIONS`·`TEST_INSTRUCTIONS`·`GRADE_INSTRUCTIONS`, `dataBlock`(백틱 울타리 자동 넓힘) |

## 핵심 패턴

### 파일 역할 → 두뇌에 무엇을 주나
| role | 판정 | 두뇌 주입 |
|------|------|----------|
| `skill` | `SKILL.md` | 전문(해시가 기록과 같을 때만) |
| `reference` | 폴더 안 `.md/.markdown/.txt/.rst`(`evals/` 제외) | 남은 맥락 바이트 안에서 [자료]로 |
| `code` | `scripts/`·실행 확장자(`CODE_EXT`)·`#!` | 목록만 - "실행 코드 - 필요하면 사람이 보고 씀" |
| `asset`·`evals`·`other` | `assets/`·`evals/`·루트의 다른 파일 | 목록만 |

```ts
// src/skills/draft-runs.ts:26 - 시험·만들기 두뇌에도 같은 기준(목록은 전부, 본문은 skill·reference 만)
return pack === null ? "(스킬 없음)" : { name: pack.parsed.name, files: pack.files.map((f) => ({ path: f.path, size: f.size })),
  content: pack.files.filter((f) => f.role === "skill" || f.role === "reference").map(({ path, content }) => ({ path, content })) };
```

### 승인 카드 본문 (`packageApprovalBody`, ORB-138)
- 해시·license·allowed-tools("글로 보관만, Orbit 은 이 권한을 주지 않아요", `skills.ts:173`)·metadata(줄마다 300자 clip)·파일(경로·바이트·SHA 앞 12자)·SKILL.md 미리보기·실행 코드 전문, 8000자 상한
- 파일 목록 예산 `room = 7000 - head - tail - 120`. **skill·code·reference 는 반드시 싣는다** - 못 실으면 카드를 만들지 않음(`BAD_INPUT`). 나머지만 "…외 N개 파일"

### 만들기 대화 - 시험·채점
- 시험 run 에 "시험"이라고 알리지 않는다(알리면 일 대신 스킬 평가 글을 쓴다, UAT39). 비교(스킬 없음) 쪽에는 스킬 자료 칸 자체를 넣지 않는다
- 채점 통과 근거(`quotedEvidence`, ORB-140): 결과 글의 정확한 인용, 또는 큰따옴표 인용을 하나 이상 품은 설명. 따옴표는 짝으로 읽고(짝 안 맞음·줄바꿈·빈 인용 거절), `…`·`...` 로 자른 인용은 조각이 원문에 순서대로, 조각마다 문자·숫자 2개 이상. 채점 못 한 칸은 걸린 규칙을 `모델 답을 받지 않았어요 - <규칙>`(`draft-runs.ts:67`)으로 남긴다. 화면에는 "모델 답 모양이 맞지 않아 받지 않았어요…"(`SHAPE_TEXT`)만, 걸린 규칙은 실행 기록에
- 채점 못 함·보류는 0점도 통과도 아니다 - 통과율 분모에서 빼고 칸 수를 따로. 시험 결과 24,000자 초과는 채점 두뇌를 부르지 않음(held)
- 모든 호출은 `admit(kind:"review", trigger:"human", skillDraft:true)` - `core/hooks.ts` 의 `skillDraft` 표식으로 사람 버튼에도 ESTOP

### 저장·제안
- 제안 폴더는 `skills/_proposed/<id>/`(옛 `<id>.md` 도 읽음), 활성·은퇴는 `skills/<global|project/<pid>>/<name>/<version>/`. 요약 run 은 한 장 `SKILL.md` 를 같은 제안 함수(`proposeSkill`)로 넘긴다
- 화면 `skill-draft.tsx` 는 대화·질문·초안/시험/평가·의견·제안과 SSE 재조회를 연결한다. 만들기 API 는 기존 스킬 결정 권한을 공유(`mustDecide`)
- 만들기 API 는 `route(` 10개 - 그중 `POST /api/skills/drafts/:id/<동작>` 하나가 `turn`·`test`·`stop`·`evals`·`feedback`·`improve`·`propose`·`close` 8개로 펼쳐진다(`src/web/api/skills.ts:48`). `GET /api/skills/drafts/:id` 는 지금 모두 멈춤인지(`estop`)도 싣는다(ORB-324)

### 머리말 오류 글 (ORB-263)
- 받지 않는 머리말 키는 키 이름만 짚고 값은 넣지 않는다. 키 이름이 비밀처럼 보이면(`noSecrets` - 자르기 전 전체 이름도 실제 환경 비밀로 봄) 이름까지 가린다
```ts
// src/skills/package.ts - unknownHeadKey
try { noSecrets(name, env, ""); noSecrets(raw, env, ""); } catch { key = null; }
const head = key === null ? "머리말에 받지 않는 키가 있어요. 비밀처럼 보여서 키 이름은 가렸어요" : `머리말에 받지 않는 키가 있어요: ${key}`;
bad(`${head}. ${HEAD_KEYS_TEXT}`);
```

### 두뇌에 넘기는 이슈 글 (#413)
- 자동 요약 지시에 넣는 이슈 제목·본문은 `maskWorkText`(`src/org/work.ts` - 공용 Orbit 인증 가림) 뒤에 다시 `outputMasker(secretValues(env))` 로 가리고 8000자에서 자른다(`summary.ts:171`). DB 의 이슈 줄은 그대로 두고 읽는 자리에서 가린다

## 선택 기준
- **스킬을 새로 들일 때**: 이미 쓴 `SKILL.md`·폴더가 있으면 `POST /api/skills`·`orbit skill add`(근거 run 없음), 대화로 다듬고 시험·채점까지 보려면 만들기 대화(`skill_drafts`), 위임이 되풀이되어 생긴 요령이면 자동 요약(근거 run 2개 이상) 또는 사람 버튼 `POST /api/runs/:id/skill-proposal`(run 하나). 어느 길이든 끝은 같은 `proposeSkill` → `skill-activate` 카드 적용
- **두뇌에 파일 내용을 줄 때**: role 이 `skill`·`reference` 면 본문, `code`·`asset`·`evals`·`other` 면 경로·크기 목록만(`packageData`, `draft-runs.ts:26`)
- **채점 결과가 없을 때**: 0점도 통과도 아니게 `held` 로 두고 분모에서 뺀다. 새 채점 규칙을 넣을 때도 이 셋(통과·실패·채점 못 함)을 지킨다
- **사람 요청과 자동 요청을 가를 때**: 부르는 쪽 인자가 아니라 `skill_requests.trigger` 칸으로만(ORB-200). 자동이면 예산 실행 횟수의 마지막 자리를 남긴다(`leaveRuns: 1`, ORB-297)

## 의존성 & 관계
- 주입: `registerContext` → `contextFor`(24KB 상한, `[자료]` 울타리). 1글자 이름도 `short(s)` 매치로 주입
- 승인: `approvals/`(`registerApprovalKind("skill-activate")`) - 적용 덩어리 안에서 기준·제안 꾸러미 해시 재확인
- 두뇌: `runBrain`([brains.md](brains.md)). 웹 권한은 기존 스킬 결정 권한(프로젝트 owner·approver / 전체 owner)
- CLI: `orbit skill add <SKILL.md|폴더> [--project id]`(`src/cli/memory.ts:46`) - 제안만, 카드를 적용해야 켜짐

## 주의사항
- NEVER 스킬 꾸러미의 파일을 실행하거나 scripts·assets 본문을 두뇌 지시에 넣지 않는다
- NEVER 사람이 본 바이트와 다른 꾸러미를 켜지 않는다 - 적용 직전 기준·제안 해시 재확인, 한 장 해시는 옛 SHA 유지(ORB-132)
- NEVER 주입되는 파일(skill·reference)이나 실행 코드 이름을 카드에서 "외 N개"로 숨기지 않는다(ORB-138)
- NEVER 채점 통과를 승인으로 치지 않는다 - 카드 적용만 active 로 간다
- NEVER `allowed-tools` 를 권한으로 해석하지 않는다 - 글로 보관만
- NEVER 이슈 글·run 요약을 가리지 않고 요약 두뇌에 넣거나, 머리말 오류 글에 값이나 비밀처럼 보이는 키 이름을 싣지 않는다(#413·ORB-263)
- 자주 하는 실수: 두뇌 지시문에 "시험"을 드러냄, 근거 검사를 `output.includes(evidence)` 하나로 되돌림(구조·개수·없음 기준이 늘 채점 못 함), 꾸러미 테스트 fixture 의 설명 길이·경로 조각 64자 경계

## ORB-200 - 자동 요약은 되풀이가 근거일 때만
- run 끝 리스너는 **같은 프로젝트·같은 에이전트의 대상 위임 run 이 이번 것 포함 2개 이상**(`REPEAT_MIN`)일 때만 요청 줄을 남긴다(1개면 줄 없음, 담당 없는 run 은 세지 않음). 센 run id(최대 10개)를 `skill_requests.evidence_run_ids` 에 남긴다(마이그레이션 덧붙임).
- 요약을 시작할 때 **줄에 적힌 목록과 상관없이 DB 에서 다시 센다**(R1 - 업그레이드 전 줄은 목록이 NULL 이라 검사를 건너뛰었다). 같은 프로젝트·같은 에이전트이고 **통과 영수증이 있는** 것만, 2개 미만이면 두뇌를 부르지 않고 `refused`(이유 "되풀이 근거가 모자라요. 같은 에이전트의 통과한 위임 실행이 2개 이상이어야 자동으로 요약해요(지금 N개)", `summary.ts:225`). 줄의 목록은 참고일 뿐. 리스너는 영수증 서랍을 읽지 않는다(가벼운 조건만 - 후보 ≥ 2 면 줄을 넣고 판정은 시작 때).
- 다시 셀 때는 **통과 영수증을 먼저 보고 모은 뒤에** 근거 상한(`EVIDENCE_MAX` 10개 - 이번 것 먼저, 그다음 최근 것부터)을 적용한다(R2 - 먼저 자르면 영수증 없는 최근 후보가 통과 run 을 밀어냈다). 훑는 양은 최근 후보 `EVIDENCE_SCAN_MAX`(200)개까지, 10개를 찾으면 멈춘다.
- 사람인지는 **줄의 `trigger` 칸으로만** 가른다 - `human` 이면 run 하나가 근거(사람 버튼 `POST /api/runs/:id/skill-proposal`), 그 밖(`auto`·모르는 값)은 되풀이를 다시 센다. 비대화형 CLI 의 `auto` 직접 요청도 run 1개면 거절.
- 스킬 켜기 승인 요청의 payload `evidenceRunIds` 와 본문 "근거 run N개: …" - 자동이면 센 run 들, 사람 버튼이면 그 run.
- 손으로 쓴 스킬 제안(`POST /api/skills`·`orbit skill add`)·만들기 대화·되돌리기는 대상 밖(근거 run 없이 지금처럼, payload 에 `evidenceRunIds` 없음).
