# ORB-145 개발 가이드 — 사람이 시작한 위임에도 ESTOP, 착수 카드 위임의 후보 검사에 무인 실행 조건

> 한 줄: 사람이 착수 카드를 적용하면 "이 일감을 이 두뇌에게 맡긴다"는 승인일 뿐, 모델이 쓴 코드를 이 PC 에서 돌리라는 승인은 아니다. 그래서 (1) ESTOP(모두 멈춤)이 사람이 시작한 위임도 막고, (2) 착수 카드 위임의 후보 커밋 검사는 검사 직전에 무인 실행 조건을 다시 보며, (3) 카드 본문과 화면이 이 사실을 그대로 보인다.

## 요구

| id | 문장(검증 가능) | 근거 |
|---|---|---|
| R1 | ESTOP 이 켜져 있으면 `trigger: "human"` 위임(착수 카드·웹 "맡기기"·CLI)의 **새 시작(입장)** 이 `admission:ESTOP` 보류 run 으로 닫히고 일감은 할 일(todo)로 남는다. | ORB-145 결정 1(2026-11-07 "둘 다 걸기"), `src/heartbeat/gates.ts:79-81` |
| R2 | 진행 중인 사람 시작 위임이 **후보 검사 직전**에 ESTOP 을 만나면 검사를 돌리지 않고 `held` · `admission:ESTOP` 으로 끝난다(후보 커밋 ref 는 남는다). | 결정 1 |
| R3 | 사람이 직접 누른 검사(watch)·리뷰(review)·스킬 초안 외 사람 일의 ESTOP 동작은 바뀌지 않는다(ESTOP 중에도 통과). | 결정 1("사람이 직접 누른 검사·리뷰는 대상 아님") |
| R4 | 착수 카드로 시작한 위임(`approvalId` 있음)의 후보 검사 직전에 무인 실행 조건(격리 실행 장소 또는 **적용된** 무인 로컬 실행 허용 카드)을 본다. 없으면 검사하지 않고 run 은 `held` · outcome `admission:no_isolated_executor`, 사람에게 `delegate.held` 알림. | 결정 2, D-024, `src/delegate/delegate.ts:395-396` |
| R5 | 착수 카드 위임의 **입장(두뇌 실행 전)** 은 무인 실행 조건으로 막지 않는다 — 두뇌 실행은 사람이 승인했다. | 결정 2 |
| R6 | 착수 카드 본문에 후보 검사 조건(격리 실행 장소 → 그 안에서 검사 / 무인 로컬 실행 허용 카드 → 이 PC 에서 검사 / 둘 다 없음 → 검사하지 않고 보류·알림)이 보인다. | 결정 3 |
| R7 | 착수 카드 본문에 "모두 멈춤(ESTOP)이 켜지면 이 위임은 시작하지 않고, 진행 중이면 후보 검사 전에 멈춘다"가 보인다. | 결정 3 |
| R8 | 하트비트 화면의 ESTOP 안내가 사실과 맞는다 — "사람이 직접 누르는 검사·위임은 그대로 돼요" 같은 옛 문구가 없고, 사람이 시작한 위임도 멈춘다고 보인다. | 인수조건 2("화면·기록이 사실대로"), 결정 1 |
| R9 | `docs/planning/decisions.md` D-024 머리에 "2026-11-07 변경 (#145, 사용자 승인)" 이 붙고 원문(무인 실행 조건·비상 정지 문장)은 그대로 남는다. | 결정 4, 인수조건 1 |
| R10 | `.claude/docs/reference/brains.md` 가 새 규칙(사람 위임 ESTOP, 착수 카드 후보 검사의 무인 조건)을 적는다. | 이슈 작업 범위 |
| R11 | 위 판정은 fail-closed — 무인 조건을 확인 못 하면(프로젝트 없음·보관·표 모양 모름·오류) 검사하지 않는다. 시험은 약화하지 않는다. | CLAUDE.md, 인수조건 3·4 |

상태 이름 정리: 결정 문구의 `held(no_isolated_executor)` 는 이 코드에서 run status `held` + outcome `admission:no_isolated_executor` 이다(기존 검사 직전 재확인 경로 `delegate.ts:404` 와 같은 모양). D-024 원문의 `skipped(no_isolated_executor)` 는 하트비트 wake 쪽 표기로 그대로 둔다.

## 범위 밖

- 사람이 직접 누른 검사·리뷰에 ESTOP 을 거는 것(결정 1 에서 대상 아님).
- 착수 카드로 승인된 **두뇌 실행 자체**를 무인 조건으로 막는 것(결정 2).
- 후보 검사를 "사람이 커밋을 보고 다시 누를 때까지 멈춤"으로 바꾸는 안(결정 2 에서 채택 안 함).
- 웹 "맡기기"·CLI 로 사람이 **직접** 시작한 위임(`approvalId` 없음)의 후보 검사에 무인 조건을 거는 것 — 결정 2 는 착수 카드 위임만 정했다. (ESTOP 은 결정 1 에 따라 이 경로에도 걸린다.) → 리스크 K5 로 사용자에게 다시 묻는다.
- 정책 명령을 샌드박스·파일 경로 차단으로 격리하는 일(`~/.aws`·SSH 키·금고 노출 대응). 카드 본문에 파일 경로 위험을 새로 적는 것도 결정 밖이다(기존 `SANDBOX_NOTE` 문구는 그대로 둔다).
- 두뇌 실행 **중**의 ESTOP 중단(진행 중 두뇌를 죽이는 것). "다음 단계"는 후보 검사 직전 한 지점이다.
- UAT40·AWS 작업.

## 설계

### 1. 입장 요청에 단계·착수 카드 표시를 더한다 — `src/core/hooks.ts`
`AdmissionRequest` 에 선택 칸 두 개를 더한다(기존 호출은 그대로 컴파일된다).
```ts
/** 위임의 어느 단계에서 묻는가 — 없으면 "start"(입장). 검사 직전 재확인은 "check". */
stage?: "start" | "check";
/** 적용된 착수 카드(delegate-start)로 시작한 위임인가 — delegate.ts 가 approvalId 유무로 채운다. */
startCard?: boolean;
```
`REQUIRED_ADMISSIONS` 는 바꾸지 않는다. 모듈끼리 import 하지 않는 규칙(hooks 에 등록) 그대로 — delegate 는 heartbeat 를 import 하지 않고 `admit()` 만 부른다.

### 2. 게이트 판정 — `src/heartbeat/gates.ts`
- **estop**: 면제 조건에 `r.kind !== "delegate"` 를 넣는다. 곧 위임은 trigger·stage 와 상관없이 늘 ESTOP 을 본다. 아래 모양을 그대로 쓴다(DoD D9 주입 프로브가 이 토큰을 찾는다).
  ```ts
  if (!r.skillDraft && r.trigger !== "auto" && r.kind !== "delegate" && r.kind !== "orb-look" && !r.kind.startsWith("observe")) return { ok: true };
  ```
  막을 때 이유: auto 는 기존 문구 그대로("모두 멈춤(ESTOP) 중 — 새 자동 실행을 시작하지 않는다", 기존 시험이 본다), 사람 위임은 "모두 멈춤(ESTOP) 중 — 사람이 시작한 위임도 새로 시작하거나 후보 검사로 넘어가지 않는다". broken 이면 기존대로 problem 문구(fail-closed 유지). 주석 79행을 새 범위로 고친다.
- **unattended**: 사람 위임 분기를 더한다.
  ```ts
  if (r.kind === "delegate" && r.trigger === "human") {
    if (r.stage !== "check" || r.startCard !== true) return { ok: true };   // 입장·직접 맡김은 결정 범위 밖(R5)
    const u = unattendedOf(app, r.projectId);
    return u.ok ? { ok: true } : { ok: false, code: NO_ISOLATED, reason: u.reason };
  }
  ```
  - 착수 카드 검사 단계에서는 **두뇌 실행 장소의 격리 요구(95-97행)를 걸지 않는다** — 두뇌는 이미 사람 승인으로 돌았고, 남은 것은 검사뿐이며 검사는 프로젝트 장소 감싸개(`checkWrapperFor`)가 감싼다. 이것이 auto 위임과 다른 점이다.
  - auto 분기(기존 89-99행)는 한 글자도 바꾸지 않는다 — auto 는 stage 를 무시한다.
  - `unattendedOf` 는 그대로 재사용(프로젝트 없음·못 찾음·보관·격리 표 모름 → ok:false, fail-closed).

### 3. 위임 흐름 — `src/delegate/delegate.ts`
- `beginDelegate` 의 입장 admit(206행)에 `stage: "start"`, `startCard: i.approvalId !== undefined` 를 더한다. 입장 실패 처리(214-217행: held · `admission:${code}` · 일감 todo · `tell` 경고)는 그대로 — R1 의 "기록" 이 이것이다.
- `FlowCtx` 에 `startCard: boolean` 을 더하고 231행에서 넘긴다.
- 검사 직전 덩어리(392-404행): `if (c.trigger === "auto")` 를 없애고 **모든 위임**이 같은 tx 안에서 다시 묻는다.
  ```ts
  const adm = admit(app, { kind: "delegate", trigger: c.trigger, stage: "check", startCard: c.startCard, agentId: c.agent.id, projectId: w.projectId, workItemId: w.id, brain: c.agent.brain, runId: c.runId });
  ```
  (DoD D10 주입 프로브가 `stage: "check"` 토큰을 찾는다.) auto 는 기존과 같은 결과다. 사람 위임은 이제 ESTOP(R2)·예산·(착수 카드면) 무인 조건(R4)을 본다.
- 실패 시 기존 `finish("held", \`admission:${code}\`, "blocked", …)` 경로를 쓴다. summary 문구만 trigger 에 맞게 고른다 — auto: 기존 문구, 사람: "검사 직전 입장 검사(ESTOP·무인 실행 조건 등)에 막혀 후보를 검사하지 않았다 — 후보 브랜치는 남아 있다". `finish` 가 `tell(..., "warn")` 로 `delegate.held` 알림을 보낸다(R4 의 사람 알림). tx 안에서 비동기를 부르지 않는 #59 규칙 유지.
- 기존 패턴을 따른다: 검사 직전 재확인·held 경로·알림은 이미 auto 에 있던 것을 사람 위임으로 넓힌 것이다. 새 상태·새 알림 종류는 만들지 않는다.

### 4. 착수 카드 본문 — `src/delegate/start-card.ts`
`proposeDelegateStart` 의 body(133-143행)에 두 줄을 더한다(정적 문구 — 프로젝트 장소를 여기서 읽지 않는다. heartbeat 를 import 하지 않고, 장소가 바뀔 때마다 카드 해시가 바뀌지 않게).
- "후보 검사: 격리 실행 장소가 있으면 그 안에서, 적용된 무인 로컬 실행 허용 카드가 있으면 이 PC 에서 검사합니다. 둘 다 없으면 후보를 검사하지 않고 보류한 뒤 알립니다(no_isolated_executor)."
- "모두 멈춤(ESTOP)이 켜지면 이 위임은 시작하지 않고, 이미 돌고 있으면 후보 검사 전에 멈춥니다."
body 는 `approvalViewHash` 에 들어가므로 이미 발급된 미응답 카드는 다음 제안 때 새 버전이 된다(리스크 K3). `startQueued` 의 ESTOP 선확인(257-261행)은 그대로 둔다 — 게이트는 그 확인과 시작 사이 경합과 웹·CLI 경로를 덮는 두 번째 문이다.

### 4b. ESTOP 중 착수 대기를 사실대로 남기기 — `src/delegate/start-card.ts`·`ui/src/pages/work.tsx` (요구 R9)

- 지금 `startQueued`(start-card.ts:257)는 ESTOP 중이면 줄을 집지 않고 `waiting` 으로만 돌려보낸다 — run·감사·알림·화면 이유가 없고, 일감 화면은 "다음 하트비트 틱에 시작해요"라고 사실과 다르게 말한다.
- ESTOP 으로 대기시킬 때 줄을 집지 않은 채 `delegate_queue.result` 를 고정 문구 `ESTOP 중 대기 — 모두 멈춤을 풀면 다음 틱에 시작` 으로 한 번만 남기고(이미 같은 값이면 쓰지 않음), 그때만 감사 `delegate.queue.estop` 1건·알림 1건(dedupeKey 는 카드 id)을 남긴다. 틱이 반복돼도 늘지 않는다.
- ESTOP 이 풀린 뒤 시작할 때는 기존대로 `record(…)` 가 result 를 덮는다.
- `ui/src/pages/work.tsx` 의 대기 안내(약 393행)는 대기 줄의 `result` 가 ESTOP 문구면 "모두 멈춤(ESTOP) 중이라 시작하지 않아요 — 풀면 다음 틱에 시작해요" 를, 아니면 지금 문구를 보인다.

### 5. 화면 문구 — `ui/src/pages/heartbeat.tsx`
98행 "사람이 직접 누르는 검사·위임은 그대로 돼요." → "사람이 시작한 위임도 새로 시작하지 않고, 돌고 있으면 후보 검사 전에 멈춰요. 사람이 직접 누르는 검사·리뷰는 그대로 돼요." 112·131행의 "자동 실행" 설명도 같은 범위로 맞춘다. 고친 뒤 `npm --prefix ui run build` 로 `web/` 재빌드, `npm --prefix ui run verify` 로 재현 확인(깨끗한 사본에서 빌드 — orbit-review-ops 메모).

### 6. 문서 — `docs/planning/decisions.md`, `.claude/docs/reference/brains.md`
- D-024 의 "- 날짜:" 줄 위(항목 머리)에 `- **2026-11-07 변경 (#145, 사용자 승인)** — …` 를 덧붙인다. 내용: (a) 비상 정지는 사람이 시작한 위임도 막는다 — 새 시작과 진행 중 후보 검사 직전, 사람이 직접 누른 검사·리뷰는 대상 아님. (b) 착수 카드로 시작한 위임의 후보 커밋 검사는 사람이 누른 코드 실행이 아니므로 무인 실행 조건을 검사 직전에 본다 — 없으면 검사하지 않고 보류(`held`, `admission:no_isolated_executor`)·알림, 두뇌 실행은 막지 않는다. (c) 카드 본문이 이 두 가지를 보인다. 아래 원문은 한 글자도 지우지 않는다.
- brains.md: 실행 장소 표 local 줄(98행)·NEVER 목록(113행 근처)에 "착수 카드 위임의 후보 검사도 무인 실행 조건을 따른다(입장은 아님), ESTOP 은 사람 위임도 막는다"를 더한다. runner.md 의 "정책 명령은 같은 OS 사용자 권한(샌드박스 아님)" 서술은 사실 그대로라 바꾸지 않는다.

### 7. 시험
- `test/heartbeat/gates.test.ts` — 실제 게이트로 새 시험 추가(이름에 `ORB-145` 를 넣는다 — DoD 필터). 머리 주석 "사람 trigger 는 안 막음" 을 "사람 위임은 막음, 사람 검사·리뷰는 안 막음" 으로 고친다. 기존 시험은 watch·review 사람 요청과 입장 단계 사람 위임만 단언하므로 그대로 통과해야 한다 — 기존 단언을 지우거나 약화하지 않는다. 만약 기존 단언이 "사람 위임은 ESTOP 에 안 막힌다"를 직접 단언하면 그 줄만 결정 1 에 맞게 뒤집고(약화가 아니라 범위 정정) 커밋 본문에 근거를 적는다.
  1. `ORB-145 ESTOP: 사람 위임 입장(stage start)·검사 직전(stage check) 모두 ESTOP 으로 막힌다`
  2. `ORB-145 reject 경계: ESTOP 중에도 사람 watch·review 는 통과한다`
  3. `ORB-145 무인 조건: 착수 카드 위임의 검사 단계는 격리도 허용 카드도 없으면 no_isolated_executor`
  4. `ORB-145 무인 조건: 착수 카드 위임의 입장(stage start)·직접 맡김(startCard 없음) 검사 단계는 무인 조건에 막히지 않는다`
  5. `ORB-145 무인 조건: 적용된 허용 카드 또는 격리 장소(두뇌는 local)면 착수 카드 검사 단계가 열린다 — 접수만 된 카드·보관 프로젝트는 막힘`
- `test/delegate/start-card-unattended.test.ts`(새 파일) — 이 파일만 실제 heartbeat 게이트를 import 한다(다른 위임 시험은 `stubAdmissions()` 대역 그대로라 영향 없음). budget 은 무제한 예산을 깔거나 대역. 시험 이름에 `ORB-145`.
  1. 착수 카드 적용 → 틱 → 두뇌 끝 → 허용 카드·격리 없음 → run `held` · outcome `admission:no_isolated_executor`, 영수증 없음(`receiptIds` 없음), 후보 브랜치 ref 남음, `delegate.held` 알림 1건, 일감 blocked.
  2. 같은데 무인 로컬 실행 허용 카드가 **적용**돼 있으면 검사가 돌아 영수증이 생긴다.
  3. 착수 카드 위임이 도는 중(가짜 두뇌가 끝나기 전에 ESTOP 파일을 쓴다) → run `held` · `admission:ESTOP`, 영수증 없음.
  4. ESTOP 중에 `beginDelegate(trigger human)` 직접 호출(웹 맡기기와 같은 입력) → 보류 run `admission:ESTOP`, 일감 todo, 감사에 시작 기록 없음.
  5. 카드 본문에 R6·R7 문구가 있다.

## 구현 중 바뀜

- 2026-11-07 Codex 델타 r2: 감싸개 선택 tx 에 실행 장소 이름을 함께 저장하고, 실행 직전 같은 tx 에서 입장·장소 일치를 재확인한다. 장소가 바뀌면 사람·자동 위임 모두 `held`·`admission:EXEC_LOCATION_CHANGED`로 멈추며 후보 검사·영수증 없이 정리한다.

## 작업 항목

### 레인 `core` (opus) — 판정·흐름·카드·화면·시험
1. `src/core/hooks.ts`: `AdmissionRequest.stage`·`startCard` 추가.
2. `src/heartbeat/gates.ts`: estop 면제에서 delegate 제외, unattended 의 사람 착수 카드 검사 단계 분기, 주석·이유 문구.
3. `src/delegate/delegate.ts`: 입장 admit 에 stage/startCard, `FlowCtx.startCard`, 검사 직전 admit 을 모든 trigger 로, held summary 문구.
4. `src/delegate/start-card.ts`: 카드 본문 두 줄.
5. `ui/src/pages/heartbeat.tsx` 문구 → `npm --prefix ui run build`(web/ 갱신) → `npm --prefix ui run verify`.
6. 시험: `test/heartbeat/gates.test.ts` 추가 5건, `test/delegate/start-card-unattended.test.ts` 새로 5건.

레인 경계(부르는 쪽 ↔ 받는 쪽):
- `delegate.ts`(부름) → `core/hooks.ts admit()` → `heartbeat/gates.ts` 등록 함수(받음): 계약은 `AdmissionRequest` 의 `stage`·`startCard` 두 칸과 결과 코드 `ESTOP`·`no_isolated_executor`. 이 레인 안에서 끝난다.
- `start-card.ts startQueued`(부름) → `delegate.ts beginDelegate`(받음): `approvalId` 가 `startCard` 의 원천.

### 레인 `docs` (sonnet) — 결정·참고 문서
1. `docs/planning/decisions.md` D-024 머리에 2026-11-07 변경 덧붙이기(원문 보존).
2. `.claude/docs/reference/brains.md` 표·NEVER 목록 갱신.
경계: core 레인과 파일이 겹치지 않는다. 문구는 이 가이드 §설계 2·3 의 판정을 그대로 옮긴다(코드를 기다릴 필요 없음). 결과 코드 이름(`admission:ESTOP`, `admission:no_isolated_executor`)만 core 와 맞춘다.

## DoD

모든 명령은 프로젝트 루트(`D:/orbit-wt/ORB-145`)에서 Git Bash 로 돈다. 시험 프로브는 TAP 요약을 `Tests N passed, M failed` 한 줄로 바꿔 찍고, 0건이거나 실패가 있으면 비0 종료한다.

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|---|---|---|---|---|
| D1 | 타입 검사 통과 | `npm run typecheck && echo TYPECHECK_OK` | `TYPECHECK_OK` | 아니오 |
| D2 | 게이트 새 시험(ESTOP 사람 위임·사람 검사 리뷰 통과 경계·착수 카드 검사 단계 무인 조건) | `npx tsx --test --test-reporter=tap --test-name-pattern="ORB-145" test/heartbeat/gates.test.ts \| awk '…'` | `Tests N passed, 0 failed`, N≥5 | 아니오 |
| D3 | 착수 카드 위임 끝까지: no_isolated_executor 보류·허용 카드면 검사·진행 중 ESTOP·직접 시작 ESTOP·카드 본문 | `npx tsx --test --test-reporter=tap test/delegate/start-card-unattended.test.ts \| awk '…'` | `Tests N passed, 0 failed`, N≥5 | 아니오 |
| D4 | 영향 받는 기존 시험 회귀 없음(gates·start-card·delegate·delegate api·retry·pickup·heartbeat api·budget·hooks) | 위 9개 파일을 한 번에 TAP 실행 \| awk | `Tests N passed, 0 failed`, N≥120 | 아니오 |
| D5 | 전체 시험 | `npx tsx --test --test-concurrency=4 --test-reporter=tap "test/**/*.test.ts" \| awk '…'` | `Tests N passed, 0 failed`, N≥1700 | 아니오 |
| D6 | (거부) 화면에 옛 문구가 없고 새 범위 문구가 있다 | `! grep -qF "사람이 직접 누르는 검사·위임은 그대로" ui/src/pages/heartbeat.tsx && grep -qF "사람이 시작한 위임도" ui/src/pages/heartbeat.tsx && echo UI_TEXT_OK` | `UI_TEXT_OK` | 아니오 |
| D7 | web/ 빌드가 ui 소스와 재현 일치 | `npm --prefix ui run verify && echo UI_VERIFY_OK` | `UI_VERIFY_OK` | 아니오 |
| D8 | D-024 변경 표기 + 원문 보존 | `grep -qF "2026-11-07 변경 (#145, 사용자 승인)" docs/planning/decisions.md && grep -qF "**비상 정지**: \`ORBIT_HOME\` 에 ESTOP 파일이 있으면 새 자동 실행을 시작하지 않는다" docs/planning/decisions.md && grep -qF "착수 카드" .claude/docs/reference/brains.md && echo DOCS_OK` | `DOCS_OK` | 아니오 |
| D9 | (위반 주입) estop 면제에 사람 위임을 되돌리면 D2 시험이 실패한다 | 사본 → `r.kind !== "delegate" && ` 제거 → 시험 → 원복 | `INJECTION_FIRED` | 아니오 |
| D10 | (위반 주입) 검사 직전 admit 의 단계를 start 로 바꾸면 D3 시험이 실패한다 — 그 admit 줄에만 `// GUARD:check-admit` 표지를 두고 그 줄만 바꾼다(`touchRun` 의 `stage: "check"` 는 건드리지 않음) | 사본 → `sed -i '/GUARD:check-admit/s/stage: "check"/stage: "start"/'` → 시험 → 원복(표지 없으면 NO_TOKEN) | `INJECTION_FIRED` | 아니오 |
| D12 | ESTOP 중 착수 카드 적용(요구 R9): run 없음·줄 미집힘, 줄 result 에 ESTOP 대기 문구·감사 1건·알림 1건(틱 3번 돌려도 1건), 위임 보기 API 대기 줄에 그 이유, ESTOP 해제 뒤 다음 틱에 시작 | `npx tsx --test --test-reporter=tap --test-name-pattern="R9" test/delegate/start-card-unattended.test.ts | awk '…'` | `Tests N passed, 0 failed`, N≥1 | 아니오 |
| D13 | (거부) 일감 화면 대기 안내가 ESTOP 문구일 때 "다음 하트비트 틱에 시작해요" 만 말하지 않는다 | `grep -qF "모두 멈춤(ESTOP) 중이라 시작하지 않아요" ui/src/pages/work.tsx && echo WORK_TEXT_OK` | `WORK_TEXT_OK` | 아니오 |
| D11 | 실제 화면: 착수 카드 본문 두 줄·ESTOP 안내·보류 run 의 이유가 사실대로 보인다 | — (orbit up + 브라우저 UAT) | 눈으로 확인 | 예 |

정확한 프로브 문자열은 사이드카(`feat-ORB-145.plan.json`)의 `dod[].probe` 가 원본이다.

## 리스크

| id | 되돌리기 비싼 것 | 완화 |
|---|---|---|
| K1 | 이 PC(local, 허용 카드 없음)에서는 착수 카드 위임의 후보 검사가 기본적으로 모두 보류된다 — 기존 UX 가 크게 바뀐다. | 결정 2 의 의도된 결과. 카드 본문(R6)이 미리 말하고, 보류 알림·summary 가 "후보 브랜치는 남아 있다, 검사는 사람이 누르세요"를 보인다. 기존 위임 시험은 대역 게이트라 영향 없음, 새 파일만 실제 게이트. |
| K2 | 사람 위임의 검사 직전 재확인이 ESTOP·무인 조건 말고 **예산(budget)** 도 다시 본다(auto 와 같은 `admit` 전체 호출). 두뇌가 쓴 비용 뒤 예산이 바닥이면 사람 위임도 검사 전에 보류될 수 있다. | auto 와 같은 기존 패턴이고 fail-closed 방향. `runId` 를 넘겨 자기 자신은 빼고 센다. D4 에 budget.test.ts 를 넣어 회귀를 본다. 결과가 결정과 어긋나 보이면 verify 단계에서 사용자에게 보고(조용히 빼지 않는다). |
| K3 | 카드 body 가 바뀌어 `approvalViewHash` 가 달라진다 — 이미 발급된 미응답 착수 카드는 다음 제안 때 새 버전, 같은 스냅샷을 거절했던 카드도 한 번 다시 나온다(149행 declined 비교). | 한 번뿐이고 새 카드가 새 고지를 담으므로 의도에 맞다. 이미 **적용된** 카드의 대기열 줄은 body 를 다시 보지 않으므로 영향 없음(대신 새 게이트가 검사 직전에 막는다). |
| K4 | `startCard` 는 부르는 쪽이 채우는 표시다 — 빠뜨리면 착수 카드 위임이 무인 조건 없이 검사로 간다. | 원천을 `beginDelegate` 의 `approvalId` 하나로 고정하고, D3·D10 이 끝까지 경로(카드 적용 → 틱 → 검사 직전 보류)를 실제 게이트로 확인한다. |
| K5 | 웹 "맡기기"·CLI 로 사람이 직접 시작한 위임은 같은 위험(모델이 쓴 코드를 이 PC 에서 검사)이 있는데 결정 2 범위 밖이다. | 이번엔 ESTOP 만 건다(결정 1). verify 보고에 "직접 맡김 경로의 후보 검사 무인 조건은 미결정"을 적어 사용자에게 다시 묻는다. 확장은 `startCard` 조건 하나를 넓히면 되도록 분기를 한 곳에 둔다. |
| K6 | 화면 문구 변경으로 `web/` 산출물 해시가 바뀐다. | `npm --prefix ui run verify`(D7)로 재현 일치 확인, 깨끗한 사본에서 빌드. |
| K7 | D-024 는 사용자 승인으로만 고친다. | 결정 4 로 승인됨. 머리에 덧붙이기만 하고 원문을 지우지 않는다(D8 이 원문 문장 존재를 확인). |
