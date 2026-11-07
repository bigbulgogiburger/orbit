# ORB-148 개발 가이드 — 진단 두뇌 답의 ```json 울타리 받아 주기

> 한 줄: 진단 두뇌가 맞는 JSON 을 코드 울타리(```json … ```)로 감싸 보내면 지금은 이유 없이 보류된다. 답 **전체가** 울타리 한 덩어리일 때만 울타리를 벗겨 읽고, 그래도 JSON 객체가 아니면 이유를 말하는 고정 문구로 보류한다. 지시문에는 "코드 울타리·설명 없이" 를 더한다.

## 요구

| id | 요구(검증 가능한 문장) | 근거 |
|----|------------------------|------|
| R1 | 진단 두뇌 답 전체(앞뒤 공백 제외)가 JSON 객체 하나이면 지금과 똑같이 받는다(맨 JSON) | ORB-148 수정 방향 1 · 확정 결정 1 |
| R2 | 답 전체가 ```` ```json ```` 울타리 한 덩어리 또는 ```` ``` ```` 울타리 한 덩어리이면 울타리 안의 JSON 객체를 받는다 — 고정 읽기가 실제로 실행되고 그 결과가 다음 라운드 지시문으로 간다 | ORB-148 수정 방향 1·4 · 확정 결정 1 |
| R3 | 답 앞뒤에 설명글이 붙어 있으면 그 안의 JSON(울타리 포함)을 찾아 꺼내지 않는다 | ORB-148 수정 방향 1 · 확정 결정 1 |
| R4 | R1·R2 모양이 아니거나, 해석 결과가 JSON 객체(배열·숫자·문자열·null 아님)가 아니면 고정 HOLD 문구 `진단 두뇌의 답이 JSON 한 객체가 아니다 → 보류` 로 보류한다(진단 `skipped`, 고정 읽기 0번) | ORB-148 수정 방향 2 · 확정 결정 3 |
| R5 | 그 보류 문구·진단 기록·알림에 두뇌 답 원문을 싣지 않는다 | ORB-148 수정 방향 2 · 확정 결정 3 |
| R6 | 진단 지시문(`diagnosisPrompt`)에 "코드 울타리·설명 없이" 를 적는다 | ORB-148 수정 방향 3 · 확정 결정 4 |
| R7 | JSON 해석 실패가 아닌, OrbitError 가 아닌 그 밖의 예외는 지금의 일반 문구 `진단 답 또는 실행을 확인하지 못했다 → 보류` 를 그대로 쓴다 | 확정 결정 3 |
| R8 | 회귀 시험: 울타리 답 → 읽기 실행·다음 라운드 전달 / 설명글+JSON → 새 문구 보류·읽기 0 / 맨 JSON → 그대로. 각 시험은 위반 주입으로 빨개지는지 확인한다 | ORB-148 수정 방향 4 · CLAUDE.md "테스트를 약하게 고쳐 초록을 만들지 않는다" |
| R9 | 영향 TC: U40-O07 은 재측정 대상, 진단을 쓰는 B 회차 TC(자동 진단 `autoDiagnose` 포함)는 영향 받는 것으로 본다 — 자동 진단도 같은 `diagnose()` 를 지나므로 같은 규칙·같은 문구가 나온다 | ORB-148 영향 TC |

## 범위 밖

- 오브 꾸미기(`src/brains/orb-look.ts`)의 맨 JSON 처리·지시문 — 손대지 않는다(지시문이 울타리를 금지하고 실패 문구가 원인을 말한다).
- 스킬 경로(`src/skills/draft-format.ts` `jsonAnswer`)와 `src/skills/` 전체 — 수정·import 하지 않는다(규칙만 복제).
- 모델 답 품질(어떤 읽기를 제안하는가)은 시험하지 않는다.
- 설명글 속 JSON 을 찾아 꺼내는 기능.
- OrbitError 가 아닌 나머지 예외의 일반 문구 변경.
- 실제 claude-code 두뇌로 U40-O07 을 다시 재는 일 — 이 이슈의 코드 머지 뒤 UAT 회차에서 한다(DoD 의 사람 확인 항목으로만 남긴다).
- 참고만: `src/observe/template-draft-format.ts`(틀 초안 두뇌)도 맨 `JSON.parse` 만 쓰지만 이슈가 말하지 않으므로 손대지 않는다.

## 설계

### 손댈 파일
- `src/observe/operations.ts` — 해석 도우미 추가, 진단 루프 L177 교체, 지시문 L123 문구 추가.
- `test/observe/diagnosis-safety.test.ts` — ORB-148 회귀 시험 추가(기존 `world()`·`injectTool`·`registerAdapter` 하니스 재사용).

### 1) 해석 도우미 — `operations.ts` 안의 작은 함수(확정 결정 2)
v0.6 모듈끼리 import 금지라 `skills/draft-format.ts` 를 가져오지 않고, 같은 규칙(`jsonAnswer` L20-24)을 observe 안에 복제한다. 차이는 실패 처리뿐: 스킬은 `BAD_INPUT` 을 던지고, 진단은 이 파일 관례대로 `OrbitError("HOLD", 고정문구)` 를 던진다. `safeText`(비밀·인코딩 검사)는 복제하지 않는다 — 이슈가 요구하지 않고, 진단 답은 뒤에서 알려진 필드만 검증·`maskStrings` 로 가린다(기존 흐름 유지).

모양(이 줄들의 `// GUARD:` 표지는 DoD 위반 주입 프로브가 찾는다 — 지우거나 옮기지 않는다):

```ts
const DIAG_NOT_JSON = "진단 두뇌의 답이 JSON 한 객체가 아니다 → 보류";
// 답 전체가 JSON 객체 하나이거나 답 전체가 ```json(또는 ```) 울타리 한 덩어리일 때만 받는다 — skills jsonAnswer 와 같은 규칙.
// 설명글 속 JSON 은 꺼내지 않는다(자료·지시 섞임 방지). 원문은 오류에 싣지 않는다.
function diagnosisAnswer(text: string): Record<string, unknown> {
  const s = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(s); // GUARD:diag-fence
  let v: unknown;
  try { v = JSON.parse(fenced?.[1] ?? s); } catch { throw new OrbitError("HOLD", DIAG_NOT_JSON); } // GUARD:diag-not-json
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new OrbitError("HOLD", DIAG_NOT_JSON);
  return v as Record<string, unknown>;
}
```

규칙의 세부(정규식이 정한다, `jsonAnswer` 와 동일):
- `^…$` 앵커 — 울타리 앞뒤에 한 글자라도 설명이 있으면(공백 제외) 벗기지 않고 원문 그대로 `JSON.parse` → 실패 → 새 문구.
- info 문자열은 없음 또는 소문자 `json` 만. ```` ```JSON ````·```` ```text ```` 는 벗기지 않음 → 새 문구.
- 울타리가 둘 이상이면 비탐욕 캡처가 `$` 앵커 때문에 마지막 ```` ``` ```` 까지 늘어나 안쪽 울타리 글자가 섞이므로 `JSON.parse` 실패 → 새 문구.
- CRLF: 여는 줄의 `\r` 은 `\s*` 가, 닫는 줄 앞 `\r` 은 `JSON.parse` 가 공백으로 받아 준다.

### 2) 진단 루프 교체 — L177
`const raw = obj(JSON.parse(reply.text));` → `const raw = diagnosisAnswer(reply.text);`
- `obj()` 는 다른 곳(L184·L190·L198 등)에서 계속 쓰이므로 import 를 지우지 않는다.
- 정산(L169-175)은 해석 전에 이미 끝나므로 그대로 — 새 보류에서도 사용량·비용이 남는다(run `held`, 지금과 같음).
- "전부 검증 후 첫 명령 실행"(L204) 순서는 손대지 않는다. 해석 실패는 첫 읽기 전에 던져지므로 읽기 0.
- 바깥 catch(L269-273)는 그대로: OrbitError 면 `e.message`(새 고정 문구), 아니면 일반 문구(R7). 기존 관례를 따른다(알려진 실패 = `OrbitError("HOLD", 고정문구)`).

### 3) 지시문 — L123
`"… JSON 한 객체로만 답하라."` → `"… 코드 울타리·설명 없이 JSON 한 객체로만 답하라."` 처럼 `코드 울타리·설명 없이` 문자열이 그대로 들어가게 한다(오브 꾸미기 지시문의 표현을 따른다). 받아 주기(1)와 함께 둘 다 둔다(확정 결정 4).

### 4) 회귀 시험 — `test/observe/diagnosis-safety.test.ts`
모든 새 시험 이름은 `ORB-148` 로 시작한다(DoD 필터). 기존 "ORB117 later unavailable" 시험의 하니스를 따른다: `w.source.hostKey` 설정·`saveSource`, `injectTool` 로 가짜 `uptime` 출력과 호출 수 세기, fake 두뇌 `options`.
- 라운드별 답은 fake 두뇌의 `options.replies`(지시문 표식 → 고정 답, `src/brains/fake.ts` L114-117)를 쓴다: 표식 `"fake uptime"`(읽기 결과)이 지시문에 있으면 `'{"reads":[],"summary":"done"}'`, 없으면 `options.reply`(검사 대상 답). 이렇게 하면 "결과가 다음 라운드로 갔다" 가 표식 일치로 증명된다 — 전달이 안 되면 같은 울타리 답이 3라운드 반복돼 읽기 3번이 된다.
- 프로필은 `saveBrain(... options: { scenario: "ok", reply, replies })` 로 새로 저장하거나 `registerAdapter` 로 `original.run({ ...p, options: {...} })` 를 감싼다(기존 시험과 같은 방식, 끝에 `registerAdapter(original)` 원복).

시험 목록(최소 7건):
1. `ORB-148 fenced json` — 답 ```` ```json\n{"reads":[{"kind":"uptime"}],"summary":"…","codeChange":false}\n``` ```` → `status "succeeded"`, 읽기 1번, `rounds.length === 1`, `rounds[0].result` 에 `fake uptime`, 마지막 summary `done`.
2. `ORB-148 bare fence` — info 없는 ```` ``` ```` 울타리 → 1과 같은 결과.
3. `ORB-148 prose+json rejected` — `"다음을 읽겠습니다:\n```json\n{…}\n```"`(앞 설명글, 표식 문자열 `ORB148_RAW` 포함) → `status "skipped"`, `summary === "진단 두뇌의 답이 JSON 한 객체가 아니다 → 보류"`, 읽기 0, `rounds` 빈 배열, 결과·`persisted(w.app)` 에 `ORB148_RAW` 없음(R5), run `held`·사용량 남음.
4. `ORB-148 not an object rejected` — 맨 배열 `[{"reads":[]}]` 과 JSON 아닌 글 각각 → 3과 같은 문구·읽기 0.
5. `ORB-148 bare json` — 맨 JSON 답(울타리 없음) `{"reads":[{"kind":"uptime"}],…}` → 1과 같은 결과(R1 회귀).
6. `ORB-148 prompt` — `diagnosisPrompt(...)` 결과에 `코드 울타리·설명 없이` 가 들어 있다(ssh 원천 하나로 호출).
7. `ORB-148 generic` — 맨 JSON 답으로 `uptime` 읽기를 제안하고 `injectTool` 이 OrbitError 가 아닌 `Error("ORB148_TOOL_BOOM")` 를 던지면 → `status "skipped"`, `summary === "진단 답 또는 실행을 확인하지 못했다 → 보류"`(R7 — 새 문구로 바뀌지 않는다), 결과·`persisted(w.app)` 에 `ORB148_TOOL_BOOM` 없음.

### 기존 패턴과의 관계
- 따름: 고정 문구 `OrbitError("HOLD")`, 원문 미기록, 정산 먼저·해석 나중, 시험 하니스 재사용.
- 벗어남: 같은 규칙 코드가 `skills/draft-format.ts` 와 `observe/operations.ts` 두 곳에 생긴다(모듈 경계 규칙 때문에 의도된 복제). observe 쪽 도우미에 "skills jsonAnswer 와 같은 규칙" 주석을 단다 — skills 는 범위 밖이라 손대지 않는다.

## 작업 항목

레인 1개(`observe-diag`) — 손댈 파일이 두 개이고 시험이 구현을 바로 겨누므로 나누지 않는다.

| 레인 | 구성 요소 | 파일 |
|------|-----------|------|
| observe-diag | `DIAG_NOT_JSON` 상수 + `diagnosisAnswer()` 도우미(GUARD 표지 2개) | `src/observe/operations.ts` |
| observe-diag | L177 해석 줄 교체 | `src/observe/operations.ts` |
| observe-diag | L123 지시문에 `코드 울타리·설명 없이` | `src/observe/operations.ts` |
| observe-diag | ORB-148 시험 6건 이상 | `test/observe/diagnosis-safety.test.ts` |

레인 경계(부르는 쪽 → 받는 쪽):
- `diagnose()` 루프 → `diagnosisAnswer(reply.text)`: 문자열을 주고 객체를 받거나 `OrbitError("HOLD", DIAG_NOT_JSON)` 를 받는다.
- `diagnosisAnswer` 의 예외 → 바깥 catch(L269-273): `e.message` 가 진단 summary·알림 본문이 된다.
- 시험 → `diagnose(w.app, w.workId, w.source.id, "human")`·`diagnosisPrompt(...)`(이미 export) — 새 export 는 만들지 않는다(도우미는 파일 내부 함수).

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|----|-----------|-------------|------|-----------|
| D1 | 타입 검사 통과 | `npm run typecheck && echo TYPECHECK_OK` | `TYPECHECK_OK` | 아니오 |
| D2 | ORB-148 새 시험(울타리 json·맨 울타리·설명글 거부·객체 아님 거부·맨 JSON·지시문·일반 예외) | `npx tsx --test --test-reporter=tap --test-name-pattern="ORB-148" test/observe/diagnosis-safety.test.ts \| awk '…'` | `Tests N passed, 0 failed`, N≥7 | 아니오 |
| D3 | 영향 받는 기존 관측 시험 회귀 없음(diagnosis-safety·diagnosis-brains·observe·template-card·red-harness) | 5개 파일 TAP 실행 \| awk | `Tests N passed, 0 failed`, N≥80 | 아니오 |
| D4 | 전체 시험 | `npx tsx --test --test-concurrency=4 --test-reporter=tap "test/**/*.test.ts" \| awk '…'` | `Tests N passed, 0 failed`, N≥1700 | 아니오 |
| D5 | 지시문·고정 문구가 소스에 있다, 해석이 맨 `JSON.parse(reply.text)` 가 아니다 | `grep -qF "코드 울타리·설명 없이" … && grep -qF "진단 두뇌의 답이 JSON 한 객체가 아니다 → 보류" … && ! grep -qF "obj(JSON.parse(reply.text))" … && echo SRC_OK` | `SRC_OK` | 아니오 |
| D6 | (거부) 설명글+JSON 답이 새 문구로 보류·읽기 0 | `--test-name-pattern="ORB-148 prose"` TAP \| awk | `Tests N passed, 0 failed`, N≥1 | 아니오 |
| D7 | (위반 주입) 울타리를 벗기지 않게 하면 D2 가 빨개진다 | 사본 → `GUARD:diag-fence` 줄 `exec(s)` → `exec("")` → 시험 → 원복 | `INJECTION_FIRED` | 아니오 |
| D8 | (위반 주입) 해석 실패를 일반 예외로 되돌리면 D2 가 빨개진다 | 사본 → `GUARD:diag-not-json` 줄 `new OrbitError("HOLD", DIAG_NOT_JSON)` → `new SyntaxError("x")` → 시험 → 원복 | `INJECTION_FIRED` | 아니오 |
| D9 | (위반 주입) 설명글 앞에서 울타리를 꺼내게 하면 D2 가 빨개진다 | 사본 → `GUARD:diag-fence` 줄 `exec(s)` → `exec(s.slice(s.indexOf("```")))` → 시험 → 원복 | `INJECTION_FIRED` | 아니오 |
| D10 | 실제 claude-code 두뇌로 U40-O07 재측정: 사람 1회 진단 → 고정 읽기 ≥1·진단 succeeded 또는 원인 문구 보류 | — (orbit up + 실제 두뇌·SSH 원천 UAT) | 눈으로 확인 | 예 |
| D11 | (R7) JSON 해석 밖의 일반 예외는 예전 일반 문구로 보류되고 예외 글은 남지 않는다 | `--test-name-pattern="ORB-148 generic"` TAP \| awk | `Tests N passed, 0 failed`, N≥1 | 아니오 |
| D12 | (위반 주입) 바깥 catch 의 일반 문구를 새 문구로 바꾸면 D11 이 빨개진다 | 사본 → `: "진단 답 또는 실행을 확인하지 못했다 → 보류"` → `: DIAG_NOT_JSON` → 시험 → 원복 | `INJECTION_FIRED` | 아니오 |

위반 주입 프로브는 `cp` 로 사본을 떠 두고 → `sed` 주입 → 시험 → `mv` 로 복구한다(`git checkout --` 금지). 표지가 없으면 `NO_TOKEN`, 주입이 바꾼 게 없으면 `NO_CHANGE` 로 즉시 비0 종료한다.

## 리스크

| 리스크 | 왜 비싼가 | 완화 |
|--------|-----------|------|
| 받아 주는 범위가 넓어져 두뇌 답(자료)이 지시처럼 섞임 | 설명글 속 JSON 을 꺼내기 시작하면 나중에 좁히기 어렵고, 로그에 심은 글이 답 모양을 흉내 낼 수 있다 | `^…$` 앵커 정규식 한 줄만 허용, 설명글+JSON 거부 시험(D6)과 "꺼내기" 주입(D9)으로 고정 |
| 같은 규칙이 skills·observe 두 곳에 복제돼 어긋남 | 한쪽만 고치면 경로마다 규칙이 다시 달라진다(이 이슈의 원인과 같은 꼴) | observe 도우미에 "skills jsonAnswer 와 같은 규칙" 주석, 정규식 문자열 그대로 복사. 공용화는 모듈 경계 결정이 바뀔 때 |
| 새 보류에서 정산이 빠지거나 부분 읽기 실행 | 비용 미기록은 예산 게이트(BUDGET_UNKNOWN_USAGE)를, 부분 실행은 fail-closed 를 깬다 | 해석은 정산 뒤·첫 읽기 전 위치 그대로(L177 한 줄만 교체), 시험 3에서 run `held`·사용량·읽기 0 확인 |
| 답 원문이 보류 문구·알림·DB 에 남음 | 비밀·로그 조각이 감사·알림으로 퍼진다(D-003) | 문구는 상수, 시험 3에서 `persisted()` 전체에 표식 문자열 없음 확인 |
| 단위 시험만 초록이고 실제 claude-code 에서는 여전히 실패(예: 다른 울타리 꼴) | 실제 두뇌 경로가 이슈의 원래 증상 | D10 재측정을 UAT 회차에 남기고, 그때 나온 새 꼴은 새 이슈로(설명글 꺼내기로 넓히지 않음) |
