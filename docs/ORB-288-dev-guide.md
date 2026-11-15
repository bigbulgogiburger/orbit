# ORB-288 — '일 집기' 스위치가 두 칸으로 겹치던 문제 · 집은 일감의 담당 · 깨우기 결과 말

이슈 #288 · 가지 `feat/ORB-288` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 요구
| # | 요구 | 근거 |
|---|------|------|
| S75 | 스위치를 여러 번 눌러도 칸은 하나, 체크 상태 = 서버 값 | 인수조건 1 (Critical) |
| D-21 | 스스로 집기로 집힌 일감 상세에서 집은 에이전트와 착수 카드가 보인다 | 인수조건 2 |
| S72 | 깨우기 결과에 `proposed` 원값이 본문으로 안 보이고, 착수 카드로 가는 길이 있다 | 인수조건 3 |
| S62 | 막힌 집기(`held:hold`)가 '✓ 끝 · 다른 결과'로 안 보인다 | 인수조건 3 |

## 원인
- S75: 에이전트 화면 '설정' 칸 안에서 형제인 `PickupSwitches` 와 `AgentBrainEditor` 가 **같은 key**(`${a.id}:${a.version}`)를 썼다. 스위치 저장으로 판(version)이 오르면 React 가 같은 key 둘을 맞추다 옛 칸을 못 지워 두 칸(위: 옛 상태, 아래: 새 상태)이 남았다. 새로 고침하면 처음부터 그려 하나로 돌아왔다.
- D-21: 집기는 담당을 바꾸지 않고 착수 카드만 낸다(서버 `pickupProject` — 명세대로). 화면이 그 카드의 에이전트(`payload.agentId`)를 담당 칸에 보이지 않았다.
- S72·S62: 깨우기 줄이 결과 코드를 일반 표(`outcomeLabel`)로만 읽었다 — `proposed` 는 '제안을 받았어요', `held:hold` 는 표에 없어 '다른 결과', 상태 표지는 `done` 그대로 ✓ 끝.

## 설계
- `ui/src/pages/org.tsx`: key 에 접두를 붙여 서로 다르게(`pickup:…`·`brain:…`). 스위치는 지금처럼 PATCH 뒤 서버 값을 다시 읽어 그린다(미리 바꿔 보이지 않음).
- `ui/src/lib/pickup.ts`(새, 순수 함수):
  - `pickedBy(startCards, queue)` — 열린 카드 '착수 카드 결정 대기', 답한 카드 '착수 카드 적용 대기', 적용돼 줄 선 것 '착수 카드 적용됨 · 다음 틱에 시작'. 링크는 그 카드. 적용·거절·낡음·만료 카드와 이미 시작한 줄은 없음.
  - `wakeLine(wake)` — 보류(`held` 또는 `…:hold`)는 상태 키 `held`(◇ 보류), 이유는 코드 접두를 떼어 한국어로 + 그 코드의 다음 길(`nextSteps`). 집기 결과 `proposed`→'착수 카드를 냈어요 — 결정을 기다려요'+'착수 카드 보기'(일감 화면 — 카드 링크가 있는 곳), `queued`·`declined`·`started` 도 문장으로. 원값은 `CodeHint` 작은 표지로만. 집기가 아닌 깨우기는 예전 문장 그대로.
- `ui/src/pages/work.tsx`: 담당 칸 `AssigneeCell` — 담당(없으면 '없음') · 집음: <에이전트> · <기다리는 것 링크>. 담당 값 자체·판정은 그대로(효력은 적용된 카드만).
- `ui/src/pages/heartbeat.tsx`: `WAKE_STATE.held`(◇ 보류, warn), 깨우기 줄은 `wakeLine` 으로.
- 서버는 고치지 않았다(응답에 이미 `payload.agentId`·`queue.agentId`·`wake.target.workItemId` 가 있다).

## 시험
- `test/web/orb288-pickup.test.ts`(새, 샤드 s4): 설정 칸 형제 key 가 겹치지 않음 · 화면 전체에서 판에 묶인 key 가 한 파일에 두 번 나오지 않음(옛 코드에서 두 시험 모두 실패 확인) · `pickedBy` 경우들 · `wakeLine` 경우들(원값·'다른 결과'·'제안을 받았어요' 가 본문에 없음) · 실제 하트비트: 집기 → `proposed` 깨우기 문장·일감 링크, 카드의 에이전트 = 리드, 담당은 그대로 null · autoStart + 무인 조건 없음 → ◇ 보류 + 접두 없는 이유.
- 고친 단언: `orb240-pickup-switch.test.ts`(key 접두), `orb255-run-text.test.ts`(깨우기 결과 줄이 `wakeLine` 을 지나 `outcomeLabel` 을 씀 — 단언 수는 늘림).

## 범위 밖
- 집기가 담당 자체를 바꾸는 것(명세 §5.3 그대로 — 적용 전엔 '집음 대기'로만) · 착수 카드 제목의 '을(를)'(서버 문구, 조사 도우미 #293 몫) · `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md`

## 화면 확인
- 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4811, ORBIT_DEV) · Aside repl: 리드 화면 「스스로 집기」 켬→끔→켬 → 매번 '일 집기' 칸 1개·스위치 1개·화면 체크 = 서버 값 / 하트비트 「지금 한 바퀴」 → '✓ 끝 · 결과: 착수 카드를 냈어요 — 결정을 기다려요 · 착수 카드 보기' + 작은 `proposed` / 일감 상세 담당 '없음 · 집음: lead · 착수 카드 결정 대기' — 스크린샷 scratchpad `u288/orb288-{agent,heartbeat,work}.jpg`(커밋 안 함)

## 리뷰
- Codex r1: MAJOR 1 — 막힘을 푼 뒤 서버가 옛 기록을 `held:hold:reset` 으로 바꾸는데 보류로 못 읽음 → `isHeldOutcome` 이 `:reset` 꼬리를 받게 고치고 시험 추가(확정·수정). 델타 재심은 하지 않음 — 묶음 PR 의 델타 verify 에서 함께 본다.
