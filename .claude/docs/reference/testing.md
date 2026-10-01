# 테스트

> 참조 시점: 테스트·fixture 를 추가하거나, caseworker DoD 프로브를 설계할 때
> 갱신 트리거: 테스트 러너·파일 배치가 바뀔 때, 새 fixture 환경이 추가될 때, 게이트가 건수를 읽는 방식이 바뀔 때

## 개요
- 스캔 경로: `test/**/*.test.ts`, `test/contract/helpers.ts`, `test/contract/fixtures/*.json`, `docs/data-boundary/boundary-table.md`, `package.json`
- 러너: Node 내장 `node:test` + `node:assert/strict`, 실행은 `tsx --test`(빌드 없음). 2026-10-01 기준 107건

| 파일 | 담는 것 | 하한(DoD) |
|------|--------|-----------|
| `test/contract/invariants.test.ts` | 기준 PASS 1 + 금지 9종을 하나씩 깨뜨려 HOLD+이유 | 10 (D2) |
| `test/contract/freshness.test.ts` | amend 유지, tree·정책 변경, base 이동+같은 patch-id, unknown | 6 (D3) |
| `test/contract/validate.test.ts` | 이름이 `reject:` 로 시작하는 거부 케이스 + 통과 케이스 | reject 7 (D4) |
| `test/contract/host-neutral.test.ts` | 핵심 4파일 호스트 단어 0건, adapter.ts 에는 있음 | 2 (D6) |
| `test/contract/examples.test.ts` | fixture 3건 parse + 판정 = expect | 6 (D5) |
| `test/contract/counterexamples.test.ts` | Codex 검토가 찾은 PASS 반례(전부 HOLD 여야) | — |
| `test/docs/boundary-table.test.ts` | 공개 데이터 경계표(`docs/data-boundary/boundary-table.md`)의 표식·6열 머리·세 칸 채움·칸 단위 근거·대상 버전·주체 행·약속 문장·카드 노출·보호 표·갱신 규칙·금지어·LF·숨김 없음 통과 16 + 실제 표를 메모리에서 한 곳만 망가뜨린 `reject:` 27 | 43 (D2), reject 27 (D3) |
| `test/version.test.ts` | 골격 | — |

## 핵심 패턴
기준 입력은 **모든 조건이 PASS** 인 게이트 입력을 매번 새 객체로 만들고, 한 칸만 깨뜨린다:
```ts
// test/contract/counterexamples.test.ts
function run(edit: (i: MergeGateInput) => void) {
  const input = gateInput();   // helpers.ts — 매번 새 객체
  edit(input);
  return judgeMergeGate(input);
}
assertHoldWith(run((i) => (i.checks[0]!.commands = [])), "NO_REPORT_OR_ZERO_RUN");
```
- `helpers.ts` 빌더: `repo` `current` `change` `checkReceipt` `aiReview` `humanReview` `cardIssued` `answerReceived` `gateInput` `mergeObservation`, 상수 `OID` `PATCH` `POLICY` `DIFF` `INSTR` `CHANGE_ID`
- 선택 기준: 이유 목록 전체가 정해진 경우 `assert.deepEqual(v.reasons, [...])`(invariants), 다른 이유가 함께 붙을 수 있으면 "포함" 단언(counterexamples·examples)
- import 는 확장자 포함 `../../src/contract/judge.ts`, 파일 경로는 `new URL("…", import.meta.url)`

fixture 모양(`test/contract/fixtures/*.json`):
```
{ env, note, records: { change, checks, aiReviews, humanReviews, decisions,
  gate: { current, targetRef, expectedTargetOid, requiredScopes }, observation }, expect: { gate, reasons } }
```
`github-c1.json` 은 0a-1 C1 **실측값**(`docs/experiments/0a-1/runs/C1/`) — 지어내지 않는다. 결정 이벤트만 예시값. gitlab-legacy·git-only-airgap 의 OID 는 예시값이고 `note` 에 적혀 있다.

## DoD 프로브 (caseworker 게이트)
게이트는 `# tests N`(TAP)을 건수로 못 읽는다(`tests=N` 같은 `=`/`:` 형식이나 숫자 한 줄만 읽음). 그래서 테스트 프로브는 래퍼로 감싼다:
```bash
node -e "const r=require('child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','test/contract/invariants.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout||'');const m=/^# tests ([0-9]+)/m.exec(r.stdout||'');console.log('tests='+(m?m[1]:''));process.exit(r.status===null?1:r.status)"
```
- 정규식에 `\d` 대신 `[0-9]` — Git Bash·`node -e` 를 거치며 백슬래시가 사라진다
- 위반 주입 프로브(D7)는 `src/contract/judge.ts` 를 `.bak` 로 복사 → `"HOLD"`→`"PASS"` → invariants 실패 확인 → 복구. 건수 없는 sentinel 이라 `min_tests` 를 두지 않는다
- 경계표 위반 주입(ORB-9 D4·D5)도 같은 꼴: 표 파일을 사본으로 두고 `GitHub App`→`GitHub Bot` 또는 끝에 `Surien` → `boundary-table.test.ts` 실패 확인 → 복구. 표 파일을 바꾸므로 D1~D7 은 순차로만 돌린다

## 변경 시 주의사항
- NEVER 테스트 기대값을 약하게 바꿔 초록 만들기 — 규칙이 바뀐 거면 이유를 커밋·리뷰 기록에 남긴다
- NEVER github-c1 실측값 수정
- NEVER 반례 테스트 삭제 — 규칙 변경으로 기대가 바뀌면 같은 반례가 왜 이제 다른 결과인지 주석으로
- 새 HoldReason·규칙을 넣으면 invariants(단독 깨뜨리기)와 counterexamples(공격 시나리오) 둘 다
