# ORB-259 — 관측: '연결·읽기 확인' 문구 · 진단 표지 · 모두 멈춤 표지

이슈 #259 · 가지 `feat/ORB-259` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 요구
| # | 요구 | 근거 |
|---|------|------|
| R1 | 확인(probe) 뒤 '읽었어요' 대신 연결 확인 문구와 다음 정기 읽기 시각 | 인수조건 1 |
| R2 | 진단 줄에 영어 상태 원값(skipped 등)이 없고, 건너뛴 이유와 다음 길·누른 뒤 알림이 있다 | 인수조건 2 |
| R4 | 모두 멈춤 중 사람이 누른 확인은 알림이 뜨고, 정기 읽기는 원천마다 '못 읽음' 알림을 쌓지 않는다 | UAT43 감사 댓글 (I-17) — R3 의 '멈춤' 분기로 해결, 시험만 더함 |
| R3 | 모두 멈춤(ESTOP) 중 읽기는 표지 '멈춤' + "모두 멈춤(ESTOP) 중이에요 — 하트비트에서 풀 수 있어요" | 인수조건 3 |

## 설계
- **확인은 연결만**(`src/observe/index.ts` `readSource(…, probe)`): 성공해도 `lastReadAt`·`lastAttemptAt`·커서를 그대로 두고 `lastProbeAt` 만 남긴다(새 선택 칸, 옛 행은 없음). 실패해도 `lastAttemptAt` 을 밀지 않는다 — 확인을 눌러 정기 읽기가 늦어지지 않게.
- **다음 정기 읽기 시각**(`nextReadAt`): 마지막 시도 + max(10초, 관측 에이전트 하트비트) — `observeTick` 과 같은 계산, 지났으면 지금, 켜진 틀이 없는 CLI 원천은 null. 원천 목록(`GET /api/observe/sources`)과 확인 응답(`POST …/probe`)에 싣는다.
- **모두 멈춤**: 입장 검사 거절을 `OrbitError("HOLD", …, { admission: code })` 로 던져 코드가 ESTOP 이면 원천 상태 `stopped`(새 값)·문구 `STOPPED_TEXT`, 못 읽음 알림은 보내지 않는다. CLI 가 이미 답한 뒤 멈췄으면 그 실행 기록(인증 등)은 남긴다(ORB-144 와 같음). 예산 등 다른 거절은 전처럼 '못 읽음'. AWS `get-log-events` 둘째 페이지에서 걸린 거절은 `src/observe/transport.ts` 가 해석 실패로 감쌀 때 거절 코드를 옮겨 같은 '멈춤'이 된다(Codex 리뷰 MAJOR).
- **화면 판정**(새 `ui/src/lib/observe.ts`, 순수 함수): `SOURCE_STATE`(읽었어요·연결 확인됨·못 읽음·멈춤·아직 안 읽음, 기호+글자) + `sourceState`(ok 인데 정기 읽기가 한 번도 없으면 '연결 확인됨'), `probeResult`(확인 뒤 알림 "연결을 확인했어요 — 에러는 정기 읽기(다음: N분 뒤)에 모아요"), `DIAG_STATE`(진단 중·끝남·건너뜀·실패), `diagnosisNote`(서버 요약 "<코드>: <이유>" 에서 코드를 떼고 코드별 다음 길: 격리 실행 장소 없음 → 실행 장소·프로젝트(무인 실행 허용), ESTOP → 하트비트, 예산 → 예산), `diagnoseToast`(누른 뒤 알림).
- **관측 화면**(`ui/src/pages/observe.tsx`): 원천 표지를 `StateBadge`(SOURCE_STATE)로, '마지막으로 읽은 때 · 다음 정기 읽기' 줄과 '연결 확인: N분 전' 줄, 멈춤이면 하트비트 링크. 진단 줄은 `진단 <표지>` + 이유 + 다음 길 링크.

## 시험 (새 파일 없음 — 샤드 배정 그대로)
- `test/observe/observe.test.ts` — 확인은 lastReadAt·lastAttemptAt·커서·일감을 안 바꾸고 lastProbeAt 만(정기 읽기는 그대로 모음) / 실패한 확인도 일정 안 밂 / ESTOP → stopped·문구·서버 명령 없음·못 읽음 알림 없음·풀면 다시 읽음 / 감사(I-17): 모두 멈춤 중 정기 읽기 세 번·원천 둘 → 관측 알림 0건(모두 멈춤 알림 하나만), 멈춤 분기를 끄면 실패 / nextReadAt 계산 / 웹 확인 응답·원천 목록에 nextReadAt. 기존 "ESTOP blocks reads…" 의 읽기 기대를 `unreadable` → `stopped` 로(새 요구, 약화 아님 — 서버 명령을 안 보내는 단언은 그대로)
- `test/observe/template-verify.test.ts` ORB-144 — ESTOP 뒤 상태 기대 `stopped`(ESTOP 문구·인증 기록 단언은 그대로) / 새 시험: AWS 둘째 페이지에서 ESTOP → stopped·못 읽음 알림 없음(코드 옮기기를 끄면 실패함을 확인)
- `test/observe/ui-structure.test.ts` — 확인 알림 문구(다음 N분 뒤·곧·시각 없음)·멈춤·못 읽음, 원천 표지 '연결 확인됨'·'멈춤', 진단 표지 한국어·이유에서 코드 뗌·다음 길 링크·알림, 화면 소스에 `진단: {x.status}` 없음. "readable badge" 단언은 표지가 SOURCE_STATE 로 옮겨 간 것에 맞춤(✓ 읽었어요 기호+글자 그대로)
- 위반 주입: ESTOP 분기를 끄거나 확인이 lastReadAt 을 쓰게 되돌리면 ORB-259 시험 3개가 실패함을 확인

## 범위 밖
- 진단 두뇌 종류 제한(#234) · 서버 말투 전체 해요체(#260) · `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md`

## 화면 확인
- 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4791, ssh 원천 하나 + 모두 멈춤 켬) · Aside repl: 관측 화면 원천 표지 "⏸ 멈춤", "마지막으로 읽은 때: 없음 · 다음 정기 읽기: 4분 뒤", 경고 줄 "모두 멈춤(ESTOP) 중이에요 — 하트비트에서 풀 수 있어요 [하트비트로 가기]", 「연결·읽기 확인」 누른 뒤 같은 문구 알림 — 스크린샷 scratchpad `orb259-observe-stopped.png`(커밋 안 함)
