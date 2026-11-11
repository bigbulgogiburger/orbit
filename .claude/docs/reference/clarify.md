# 되묻기 대화 (`src/clarify/`, ORB-197)

> 참조 시점: 되묻기 대화(에이전트 만들기 대화 · #198 일감 대화)를 고치거나 목적을 더할 때. API 는 [web-api.md](web-api.md), 화면은 [ui.md](../../../ui/.claude/docs/reference/ui.md), 두뇌 실행은 [brains.md](brains.md).

## 개요
사람이 설명을 적으면 두뇌가 필요한 것만 되물어(최대 20번) 칸을 채우고, 초안을 낸다. **초안은 자료일 뿐**이다 — 이 모듈에는 에이전트를 만드는 길이 없고(`createAgent` import 금지, 시험이 소스를 읽어 확인), 저장은 화면이 사람이 누른 기존 `POST /api/agents` 로 한다. 장치는 하나, 목적(`purposes.ts` 의 `ClarifyPurpose`)마다 칸 목록·초안 모양·도구 범위만 다르다.

| 파일 | 하는 일 |
|------|--------|
| `format.ts` | 사람 글(`humanText` — 모양·크기 확인 뒤 비밀 가림), 두뇌 글(`brainText` — 비밀·`***` 가 섞이면 거절), JSON 한 덩어리·모르는 키 금지(`object`)·질문(`parseQuestion` 보기 2~4·권장 번호)·`dataBlock`(자료 울타리) |
| `purposes.ts` | 목적 설정. `agent`: 칸 name(필수, 에이전트 이름 규칙)·does·doesNot·report(필수)·role·title, 지침 묶기(`## 할 일/하지 말 일/보고 방식`, 8000자), 초안 키는 name·title·role·does·doesNot·report·look 만, 대체 초안. `work` 는 HOLD(#198) |
| `store.ts` | 표 `clarify_sessions`(대화 하나 = 행 하나: asked 0~20 CHECK·charged_run·busy/busy_pid·data JSON), 점유·풀기(죽은 pid 면 읽을 때 푼다), `noteCharge`(원장을 SQL 로 읽어 charged_run 적기) |
| `engine.ts` | 턴(시작·이어 쓰기·[지금 초안 만들기])·닫기·저장 연결(`markSaved`)·되묻기 두뇌 고르기 |

## 턴 하나
1. 점유(`busy`) — 같은 대화의 턴이 겹치면 CONFLICT. 대화가 `open` 이 아니면 CONFLICT.
2. tx 안에서: `charged_run` 읽기 → `admit({kind:"review", trigger:"human", skillDraft:true, clarify:{id, chargedRun}})` → `startRun(kind:"manual", refs.clarify:{id, purpose, turn})` → 감사 `clarify.turn|draft`. 막히면 run `held`, 질문 수 그대로, 대체 질문 없음.
3. 빈 임시 폴더 + 프로필 덮기(`read-only`, `noTools:true`, `allowBash:false`, `toolsets:[]`, `allowedTools:[]`) → 두뇌 직전 입장 → `runBrain` → 끝난 뒤 입장(막히면 답을 버리고 held).
4. 도구 이벤트가 하나라도 있었거나·`mustHold`·형식 오류(모르는 키·모드와 다른 답·비밀)면 run `rejected` → **서버 대체**: 질문 단계면 첫 빈 필수 칸의 미리 적은 질문(asked+1, 줄에 `fallback`·`slot`), 아니면 칸 값으로 대체 초안. 대체 질문에 사람이 답하면 칸 검사를 통과할 때만 서버가 그 칸에 넣는다.
5. 5·10·15번째 질문 뒤 서버가 칸 값으로 만든 요약 줄. 끝: 빈 필수 칸 0 이거나 [지금 초안 만들기] 거나 asked=20 이면 지시문 단계가 `mode=draft`.
6. finally: 임시 폴더 지우기, `noteCharge`, 점유 풀기. 어떤 두뇌 출력으로도 던지지 않는다(500 없음).

## 예산(G1) — run 은 턴마다, "실행 횟수"만 대화 하나를 1번
- 원장 `cost_events.counts_run`(덧붙인 마이그레이션, 기본 1, CHECK 0/1). `recordRunCost` 가 run 의 `refs.clarify.id` 로 같은 대화에서 이미 `counts_run=1`·`status != 'none'` 인 줄이 있으면 0 으로 적는다. 토큰·시간·금액은 턴마다 그대로.
- 입장 검사 `budgetAdmission` 은 `conversationContinues`(charged_run 의 run 이 정말 그 대화의 것이고 원장에 1번·none 아님으로 정산됐는가)일 때만 runs 의 "+1" 을 뺀다. 미설정·hard(사용 ≥ 한도)·가격·사용량 모름·미정산 검사는 그대로 — 한도 1/1 이 찬 뒤 이어지는 턴도 막힌다.
- 첫 턴이 두뇌를 못 부르고 끝나면(원장 status none) 다음 턴이 1번을 맡는다.

## 두뇌(G3)
되묻기 두뇌는 `claude-code`(개발 모드 `fake`)만 — codex·orbit 은 HOLD "이 두뇌로는 도구를 끈 대화를 보장하지 못해요". 에이전트가 일할 두뇌는 저장 때 따로 고른다. `tools:"repo-read"`(#198) 는 켜는 길이 없고 요청하면 HOLD.

## 변경 시 주의사항
- 초안에 권한·autoPickup·autoStart·heartbeatSec·brain·reviewBrain·reportsTo 키를 더하지 않는다 — 모르는 키는 형식 오류 → 대체 초안. 화면은 초안으로 이름·직함·역할·지침만 채우고 스위치는 늘 꺼진 채로 시작한다.
- 감사(`clarify.start|turn|draft|result|close|saved`)에는 id·목적·턴 번호·결과·run id·사람만. 사람·두뇌 원문을 넣지 않는다. run `error` 는 고정 문구.
- 글 검사는 `src/skills/draft-format.ts`·`src/observe/template-draft-format.ts` 와 같은 규칙의 **자기 복사본**이다(기능 모듈끼리 import 금지). 한쪽 규칙을 바꾸면 셋을 같이 본다.
- 표 `clarify_sessions` 는 마이그레이션 단계 덧붙이기만. #198 은 `work_item_id`·`agent_id` 칸, `mayAnswer`·`{answer}` 형식, 목적 중립 화면 `clarify-chat.tsx` 를 쓴다.
