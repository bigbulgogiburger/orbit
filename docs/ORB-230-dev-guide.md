# ORB-230 — 원장 보정 뒤 soft 경고도 풀기

2026-11-14 맥 종단 시험: #223 원장 보정(PR #227) 뒤 잘못 센 사용량으로 열린 **hard** 사건은 `ledger-fix` 로 풀렸지만 같은 창의 **soft**(경고) 사건은 창이 끝날 때까지 남았다.

## 결정 (unattended — 이슈 본문 작업 범위 그대로)

- `resolveAfterRepair`(src/budget/budget.ts)가 hard 다음에 지금 창의 열린 soft 사건도 본다. 바로잡은 사용량이 경고 기준(한도 × softPct%) **아래**이고 그 창에 모르는 값(가격·사용량 모름)이 없을 때만 `resolution = 'ledger-fix'` 로 풀고 감사(`budget.resolve`, `why: ledger-fix`, `level: soft`)를 남긴다.
- soft 는 입장에 영향이 없다(표시만) — 풀어도 막힘·통과가 바뀌지 않는다. 알림은 새로 보내지 않는다(경고가 사라지는 것뿐).
- 진짜 사용량으로 경고 기준을 넘은 soft 는 그대로다. 창이 지나면 지금처럼 `rollWindows` 가 푼다.

## 시험

- `test/budget/orb230-soft-after-repair.test.ts` — 잘못 센 줄 7 + 진짜 1 = 8(경고 80%)로 열린 soft 는 보정 뒤 풀림·감사 1건, 진짜 8번으로 열린 다른 프로젝트 soft 는 그대로. 이미 원장 보정이 끝난 DB(#227 뒤)도 다음에 열 때 남은 soft 를 푼다(원장 확인 `onLedgerChecked` — hard 는 실제 보정 때만 본다).
