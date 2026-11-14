# ORB-224 개발 가이드 — 맥에서 red-harness 시험이 끝나지 않던 문제

## 요구
- R1. 맥에서 `os.freemem()` 이 700MB 보다 작아도 `test/observe/red-harness.test.ts` 가 끝나고 통과한다.
- R2. 메모리 기다림이 상한에 걸리면 출력에 이유가 남는다.
- R3. 시험이 자식을 무한정 기다리지 않는다(시간 제한).
- R4. 시험이 확인하는 내용(건강한 화면을 RED 로 잘못 분류하지 않음)은 약하게 하지 않는다 — 기존 단언 두 줄 그대로, 상한 이유 줄 단언을 더한다.

## 원인
`test/observe/fix-r1-red.mjs` 는 `freemem() < 700MB` 인 동안 10초마다 끝없이 기다렸다. 맥의 `os.freemem()`(그리고 `process.availableMemory()`)은 "완전히 빈 페이지"만 세서, 실제 여유가 32%(약 6GB)일 때도 70~160MB 로 나온다. 윈도우는 대기 메모리까지 세서 문제가 없었다.

## 설계
- `fix-r1-red.mjs`: `MEMORY_WAIT_MAX_MS = 60_000` 상한. 사람 멈춤(`PAUSE.txt` 있고 `GO.txt` 없음)은 지금처럼 상한 없이 기다린다. 멈춤이 아닌데 메모리만 모자란 채 상한을 넘으면 `Memory wait capped after <ms>ms (freemem <N>MB < 700MB) - continuing` 한 줄을 찍고 진행한다.
- `red-harness.test.ts`: 이미 쓰던 "복사본 스크립트 글자 치환"으로 상한을 0 으로 낮추고 메모리 모자람(`lowMemory`)을 강제로 참으로 만든다 — 어느 PC 에서든 상한 분기를 탄다. 치환이 먹었는지 `assert.match` 로 확인하고(원본 글자가 바뀌면 조용히 무시되지 않게), 출력에 상한 이유 줄이 있는지 단언을 하나 더한다(Codex r1 MAJOR 반영). 자식 `spawn` 에 `timeout: 150_000`, 시험에 `{ timeout: 180_000 }`.
- 범위 밖: 맥 메모리를 제대로 재는 새 함수(`vm_stat` 읽기 등) — 이 시험 하네스에는 과하다.

## 확인 기록 (2026-11-14 맥, 18GB)
- 고치기 전: ORB-216 가지 전량 게이트에서 이 시험이 46분 넘게 멈춤(자식 CPU 0, "Waiting" 루프)
- 고친 뒤: freemem 94MB 일 때 `npx tsx --test test/observe/red-harness.test.ts` → pass 1 · fail 0, 0.6초
- 상한 0 사본을 직접 돌림(freemem 346MB): `Memory wait capped after 0ms (freemem 346MB < 700MB) - continuing` 출력

## DoD
| id | 확인할 것 | 기대 |
|---|---|---|
| D1 | red-harness 시험이 지금 맥에서 끝나고 통과(freemem 값도 찍음) | `Tests 1 passed` · `HARNESS_GREEN` |
| D2 | 위반 주입: 하네스의 상한 상수를 지우면 시험이 빨리 실패한다(멈추지 않음) | `INJECTION_FIRED` |
| D3 | 기존 단언 두 줄이 그대로 있다 | `ASSERTS_KEPT` |
| D4 | 시간 제한이 있다(spawn·test) | `TIMEOUTS_OK` |
| D5 | 새 시험 파일 없음 — 샤드 배정 그대로 | `TEST_SHARDS_OK` |
| D6 | 상한 이유 줄이 하네스에 있다 | `CAP_LINE_OK` |
| D7 | 위반 주입: 상한 분기를 지우면 시험이 실패한다(메모리가 많은 PC 에서도) | `INJECTION_FIRED` |

## 리스크
- 실제 증거 수집 실행(#52 오케스트레이터)에서 메모리가 정말 모자라도 60초 뒤 진행한다 — 이유 줄이 남고, 사람이 멈추려면 `PAUSE.txt` 를 쓰면 된다.
