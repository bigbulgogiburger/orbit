# 테스트

> 참조 시점: 테스트·fixture 를 추가하거나, caseworker DoD 프로브를 설계할 때
> 갱신 트리거: 테스트 러너·파일 배치가 바뀔 때, 새 fixture 환경이 추가될 때, 게이트가 건수를 읽는 방식이 바뀔 때

## 개요
- 스캔 경로: `test/**/*.test.ts`, `test/contract/helpers.ts`, `test/runner/helpers.ts`, `test/runner/fake-agent.mjs`, `test/contract/fixtures/*.json`, `docs/data-boundary/boundary-table.md`, `package.json`
- 러너: Node 내장 `node:test` + `node:assert/strict`, 실행은 `tsx --test`(빌드 없음). 2026-10-01 기준 291건(계약 64 + 경계표 43 + 러너 184)

| 파일 | 담는 것 | 하한(DoD) |
|------|--------|-----------|
| `test/contract/invariants.test.ts` | 기준 PASS 1 + 금지 9종을 하나씩 깨뜨려 HOLD+이유 | 10 (D2) |
| `test/contract/freshness.test.ts` | amend 유지, tree·정책 변경, base 이동+같은 patch-id, unknown | 6 (D3) |
| `test/contract/validate.test.ts` | 이름이 `reject:` 로 시작하는 거부 케이스 + 통과 케이스 | reject 7 (D4) |
| `test/contract/host-neutral.test.ts` | 핵심 4파일 호스트 단어 0건, adapter.ts 에는 있음 | 2 (D6) |
| `test/contract/examples.test.ts` | fixture 3건 parse + 판정 = expect | 6 (D5) |
| `test/contract/counterexamples.test.ts` | Codex 검토가 찾은 PASS 반례(전부 HOLD 여야) | — |
| `test/docs/boundary-table.test.ts` | 공개 데이터 경계표(`docs/data-boundary/boundary-table.md`)의 표식·6열 머리·세 칸 채움·칸 단위 근거·대상 버전·주체 행·약속 문장·카드 노출·보호 표·갱신 규칙·금지어·LF·숨김 없음 통과 16 + 실제 표를 메모리에서 한 곳만 망가뜨린 `reject:` 27 | 43 (D2), reject 27 (D3) |
| `test/runner/policy.test.ts` | 정책 파일 엄격 검사(`reject:` 14) + 고정본 우선·base 읽기·head 변경 무시·둘 다 없음·틀린 정책 | 23 (ORB-3 D2) |
| `test/runner/tap.test.ts` | TAP 요약: skip·todo 계산, 머리·요약 없음·합 불일치·중복 | 11 (D3) |
| `test/runner/check.test.ts` | **임시 git 저장소에서 실제 검사**: 통과·E1·E2·실패·낯선 파일·정책 head 변경 무시·고정본 우선·정책 없음/승인 안 됨 거절·시간 초과·비밀·node_modules 연결 | 38 (D4) |
| `test/runner/status.test.ts` | 통과·보류·실패·미검증·미실행·오래됨(트리·정책) + 실제 저장소에서 새 커밋·정책 고정 뒤 | 13 (D5) |
| `test/runner/secrets.test.ts` | 환경변수 허용 목록·비밀 이름 제거·값 가리기(JSON 이스케이프 0~8겹·7만 자 긴 값 포함)·`readSecret` | 15 (D6 하한 13) |
| `test/runner/cli.test.ts` | 명령별 종료 코드·JSON·사용법 오류 64·`bin/orbit.mjs` 실행 | 14 (D7) |
| `test/runner/git.test.ts` | git 호출 환경(부모 비밀 미전달·fsmonitor 끔)·위험한 리비전 거절·원격 주소 자격 정보 제거 | 4 (D11) |
| `test/runner/agents.test.ts` | 에이전트 프로파일 엄격 검사(`reject:` 거부·셸 메타문자·상대 경로 cli)·내장 프로파일·명령줄·`loadAgents` | 7 (ORB-13 D2) |
| `test/runner/review-parse.test.ts` | 답 해석(정상·지적 없음·코드 펜스·읽지 못한 답 21종·중복 키·상한)·프롬프트·지침 지문 | 8 (D3) |
| `test/runner/review.test.ts` | **실제 git + 가짜 에이전트**: 지적 없음·있음·해석 실패·비정상 종료·출력 상한·시간 초과(10초)·CLI 없음·빈/큰 diff·읽기 전용 구조·환경·출력 비실행·junction·거절·오래됨·서랍 | 19 (D4) |
| `test/runner/review-status.test.ts` | 지적·지적 없음(승인 아님)·미실행·실패·오래됨 사유 3종·unknown·다른 저장소·성공 우선 | 10 (D5) |
| `test/runner/review-judge.test.ts` | 실제 검사·리뷰 산출물을 `judgeMergeGate` 에: 지적 없음만으로 PASS 불가·열린 필수 지적·실패·오래됨 + 대조군 PASS | 5 (D6) |
| `test/runner/review-hardening.test.ts` | Codex 1라운드 재현: 설정의 textconv·external diff 미실행(대조 포함)·큰따옴표 든 비밀의 JSON 이스케이프 가림(2겹·5겹 종단)·저장된 기록 둘에서 성공 우선·변경 ID 독립 계산·CLI 경로가 디렉터리면 미실행 | 7 (D11) |
| `test/runner/proc.test.ts` | 제한 시간 뒤 파이프를 쥔 자식이 남아도 유예 안에 반환(실제 8초 자식)·평범한 명령 대조 | 2 (D11) |
| `test/runner/cli-review.test.ts` | `orbit review run·status·list` 종료 코드·출력·JSON·제어 문자 정리·사용법 64 | 8 (D8) |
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

- 러너 약화 사본 대조(ORB-3 1라운드): 고친 줄 14개를 하나씩 되돌려(연결 정리·서브모듈 무시·HEAD 재확인·출력 절단·NO_BASE·낯선 파일 가림·연결 폴더 지문·영수증 확정 순서·건너뜀 상한·git 환경·옵션 중복·TAP 안내 줄·not ok 모순·비밀 이름) 대응 테스트가 실패하는지 봤다 — 새 방어를 넣을 때 같은 방식으로 확인한다
- 러너 위반 주입(ORB-3 D8): `src/runner/check.ts` 의 `let result: CheckReceipt["result"] = "failed";` 를 `"passed"` 로 바꾸면 E2 테스트가 실패해야 한다. 토큰에 큰따옴표가 있어 프로브는 `String.fromCharCode(34)` 로 조립한다
- 러너 테스트는 `test/runner/helpers.ts` 의 `initRepo`·`commit`·`tapScript`·`policyText`·`projectFiles` 로 임시 git 저장소를 만든다(저장소 하나에 약 1~5초 — 파일 하나가 1분 안팎)
- 러너 테스트 환경: 임시 설정 폴더(`tmp("orbit-home-")`)를 `ORBIT_HOME`/`home` 인자로 넘긴다 — 내 PC 설정 폴더를 건드리지 않는다

## 변경 시 주의사항
- NEVER 테스트 기대값을 약하게 바꿔 초록 만들기 — 규칙이 바뀐 거면 이유를 커밋·리뷰 기록에 남긴다
- NEVER github-c1 실측값 수정
- NEVER 반례 테스트 삭제 — 규칙 변경으로 기대가 바뀌면 같은 반례가 왜 이제 다른 결과인지 주석으로
- 새 HoldReason·규칙을 넣으면 invariants(단독 깨뜨리기)와 counterexamples(공격 시나리오) 둘 다
