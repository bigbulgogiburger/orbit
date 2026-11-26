# 테스트

> 참조 시점: 테스트·fixture 를 추가하거나, caseworker DoD 프로브를 설계할 때, 화면 소스를 읽는 시험 하네스(`test/helpers/`)를 쓸 때
> 갱신 트리거: 테스트 러너·파일 배치가 바뀔 때, 새 fixture 환경·공용 도우미가 추가될 때, 게이트가 건수를 읽는 방식이 바뀔 때

## 개요
- 스캔 경로: `test/**/*.test.ts`(28개 폴더 + 루트 1개 · 533개 파일 · 줄 맨 앞 `test(` 4,784개, 2026-11-26 `grep -rhE '^test\(' test --include=*.test.ts | wc -l`), 폴더별 `helpers.ts`(계약 기준 입력은 `test/contract/helpers.ts`), 공용 `test/helpers/`(15개), `test/**/fake-*.mjs`(리뷰 가짜 에이전트 `test/runner/fake-agent.mjs`), `test/contract/fixtures/*.json`, `docs/data-boundary/boundary-table.md`, `package.json`
- 옛 셈: 2026-10-28 24개 폴더 · 212개 파일 · `test(` 약 1,940개 → 4주 사이 `test/web` 이 28 → 216개로 늘어난 것이 대부분(화면 시험)
- 파일 하나: `npx tsx --test --test-reporter=tap test/contract/invariants.test.ts`
- 러너: Node 내장 `node:test` + `node:assert/strict`, 실행은 `tsx --test`(빌드 없음). 전체 실행은 파일 4개씩(`--test-concurrency=4`) - 기본값(코어 수−1, 12코어면 11)으로 돌리면 프로세스 트리를 띄우고 끊는 두뇌·러너 시험이 서로 CPU·메모리를 뺏어 시간 한도(예: 10초 안 timeout)를 넘긴다(2026-10-14 전량 게이트 실측: 단독은 통과, 11개 동시엔 3건 실패). 단언을 늘리지 말고 동시 실행 수로 다룬다. (옛 기준: 2026-10-01 350건 = 계약 64 + 경계표 43 + 러너 243)

### 전량 게이트의 실패 파일 재실행 (ORB-424)

- `test:s1`~`test:s5`는 먼저 파일 4개씩 실행한다. Node 시험 러너가 실패 파일을 1~3개로 확인하면 각 파일을 단독으로 한 번씩 다시 실행한다.
- 실패 파일이 4개 이상이거나 시험 시간 초과·러너 종료·보고 누락으로 실패 파일을 확정할 수 없으면 그 조각은 바로 실패한다. 다시 실행한 파일 하나라도 실패하면 조각은 실패한다.
- 전부 다시 통과하면 파일마다 `[흔들림] 다시 돌려 통과`를 출력한다. `ORBIT_FLAKY_LOG`가 지정한 경로 또는 기본 `.claude/runtime/flaky-tests.jsonl`에 시각·조각·파일·첫 실패 시험 이름·오류 글 앞 200자를 한 줄씩 덧붙인다.
- 첫 실패를 그대로 확인하려면 `ORBIT_TEST_NO_RETRY=1`로 끈다. `npm test`는 전체를 한 번 실행한다. 흔들림 기록이 쌓이는 시험은 원인을 찾아 고쳐야 할 빚이다.

### 폴더 지도 (2026-11-26, 파일 수는 `*.test.ts` 만)
| 폴더 | 파일 | 조각 | 무엇을 | 도우미 |
|------|------|------|--------|--------|
| `web/` | 216 | s4 | 서버 보안·권한(`authz.test.ts`)·API·SSE·offload·화면 소스(170개가 `ui/src` 를 읽음)·말투(`orb260-tone`·`orb432-voice`·`orb432-long-dash`)·`ui-bundle`(빌드 도장) | `helpers.ts`(`memApp`·`serve`·`login`·`client`·`sse`·`confirmWorkerStopsOnWindows` `helpers.ts:247`), `home-render.ts`, `orb433-signal-harness.ts` |
| `runner/` | 55 | s1 | 검사·AI 리뷰·결정 카드·git·비동기 git(#55)·git 실행 수 | `helpers.ts`(`initRepo`·`commit`·`cardScenario`·`retryTransient`), `fake-agent*.mjs` |
| `brains/` | 33 | s5 | 어댑터·격리 인자·env·스트림 가림·작업 개체·읽기 전용 확인·두뇌 3종 로그인(#195) | `helpers.ts`·`orb195-helpers.ts`, `fake-brain-cli.mjs` |
| `observe/` | 30 | s2 | 관측 원천·가림·진단·행동·임계값·화면 구조 | `fake-tool.mjs`·`fake-cloud-cli.mjs` 외 `.mjs` 점검 도구 |
| `deploy/` | 24 | s2 | 배포 대상·카드·조정·터널·금고·꾸러미 경계 | `helpers.ts`·`ssh-helpers.ts`, 변이 `mutations.probe.ts`(단독) - [deploy.md](deploy.md) |
| `merge/` | 23 | s2 | 머지 게이트·push·호스트 없는 GitLab·쓰기 순서 | `helpers.ts` |
| `delegate/` | 16 | s3 | 위임·착수 카드·남은 worktree·체크아웃 풀기(#400) | `helpers.ts` |
| `tracker/` | 14 | s3 | GitHub·GitLab·Jira·바깥 변경·읽기 재시도(#380) | `helpers.ts`, `fake-gh.mjs` |
| `heartbeat/`·`exec/` | 12씩 | s3 | 틱·재시도·감시·루틴 / 실행 장소(ssh·docker·seal) | 각 `helpers.ts`, `fake-exec.mjs` |
| `build/`·`clarify/`·`core/`·`skills/` | 9씩 | s5 | 꾸러미(`package`·`egress`)·조각(`test-shards`·`run-test-shard`)·bin LF·`e2e/bench` 고정본 / 되묻기 대화 / DB·hooks·종료·인증 가림 / 스킬 꾸러미 규격·카드·주입·만들기 대화·채점 근거·화면 소스 | `clarify/helpers.ts`·`work-helpers.ts` |
| `org/` | 7 | s5 | 조직·일감·run | `helpers.ts` |
| `budget/`·`cli/`·`contract/`·`daemon/`·`gateway/` | 6씩 | s5 | 예산·CLI 도움말(`cli/fixtures/help-all.txt`)·계약·데몬·창구 | `contract/helpers.ts`·`gateway/helpers.ts` |
| `memory/`·`sism/`·`vault/` | 5씩 | s5(vault 만 s3) | 메모리·SI/SM·금고 | `sism/helpers.ts`, `vault/tool-shim.mjs` |
| `approvals/`·`doctor/`·`docs/`·`helpers/`·`notify/` | 1~4 | s5 | 승인·doctor·경계표·`withoutPath`·알림 | - |
| 루트 | 1 | s5 | `test/version.test.ts` 골격 | - |

선택 기준(새 시험 파일을 어디에 둘까):
- 서버 모듈 하나의 동작 → 그 모듈 이름 폴더(`test/<모듈>/`). 이슈 회귀는 `orb<번호>-<주제>.test.ts`
- 화면 소스(`ui/src`)를 읽거나 그리는 시험 → `test/web/`(화면이 한 모듈에만 딸리면 그 폴더도 됨, 예: `test/merge/push-ui.test.ts`)
- 새 top-level 폴더를 만들 때 → `package.json` 의 어느 `test:sN` 에 패턴을 넣는다(안 넣으면 `test:shards-check` 가 막음, [build-config.md](build-config.md))

- 시험은 내 PC 설정 폴더를 건드리지 않는다 - 임시 `ORBIT_HOME`, 금고는 `createMemoryVault` 주입, 바깥 도구는 가짜 CLI(`fake-*.mjs`)
- CLI가 없는 환경은 `test/helpers/env.ts`의 `withoutPath(env)`로 만든다(ORB-171). 입력을 복사하고 대소문자와 무관하게 PATH 키를 모두 지운 뒤 빈 `PATH` 하나만 둔다. `{ ...env, PATH: "" }`는 Windows의 상속 `Path`를 남길 수 있다. 회귀는 `test/helpers/env.test.ts`에서 가짜 파일을 실행 없이 찾기만 한다.
- 시험 저장소 준비의 `git add`·`commit` 이 부하 때 출력 없이 실패하면 `test/runner/helpers.ts` 가 종료 코드·신호를 남기고 `retryTransient` 로 준비만 다시 한다(판정은 다시 안 함, #424)

### 공용 도우미 `test/helpers/` (15개)
| 파일 | 하는 일 |
|------|--------|
| `app.ts` | `makeApp`(`ORBIT_DEV=1` 기본) + `seedBrains` - 예전 시험이 기대하던 두뇌 프로필(`TEST_BRAINS`: claude-code·claude-review·codex·codex-review·orbit·fake)을 fixture 로 넣는다. 제품은 이 목록을 안 읽는다(두뇌 3종·로그인 방식, #195) |
| `env.ts` | `withoutPath` (위) |
| `voice.ts` | `bannedHits(rel, text)` - 화면 글에서 금지 낱말(장소·비상 정지·권장·문장 안 머지·긴 줄표 U+2014)을 찾는다. 따옴표 글과 JSX 글 조각(`{식}` 곁 포함, #436)을 보고 주석·표 열쇠·옛 글 비교는 건너뜀 |
| `field-parts.ts`·`field-mock.ts`·`settings-frame.ts`·`use-api-mock.ts`·`permit-mock.ts`·`card-answers-mock.ts`·`approval-decision-mock.ts`·`connect-paste*.ts`·`merge-gate-render.ts`·`activity-render.ts` | 화면 하네스 - `ui/src` 의 `.tsx` 를 `esbuild` `transformSync` 로 옮겨 `node:vm` `runInNewContext` 에서 그린다(React 없이). 권한·카드 답·aria 연결은 대역이 아니라 진짜 순수 함수를 쓴다 |

```ts
// test/web/orb432-voice.test.ts:326 - 화면 소스 전체에서 금지 낱말 찾기
import { bannedHits } from "../helpers/voice.ts";
const hits = files.filter((f) => !LANE_A2.test(f)).flatMap((f) => bannedHits(f, readFileSync(new URL(f, root), "utf8")));
```
- 화면 시험 쪽 규칙(어느 시험이 어느 소스를 읽는지, 이름을 바꾸기 전에 `grep -rl "ui/src" test`)은 [ui.md](../../../ui/.claude/docs/reference/ui.md) "시험"
- `*.probe.ts`·`*.probe.mjs`(`test/deploy/mutations.probe.ts`·`test/brains/orb195-mutations.probe.mjs`)는 `*.test.ts` 가 아니라 `npm test`·조각에 안 든다 - 변이 대조용, 다른 시험·게이트와 겹치지 않게 단독으로
- 아래 표는 ORB-2·3·6·9·13 의 파일별 DoD 하한 기록이다(그 뒤 이슈의 DoD 는 `docs/ORB-<n>-dev-guide.md`)

| 파일 | 담는 것 | 하한(DoD) |
|------|--------|-----------|
| `test/contract/invariants.test.ts` | 기준 PASS 1 + 금지 9종을 하나씩 깨뜨려 HOLD+이유 | 10 (D2) |
| `test/contract/freshness.test.ts` | amend 유지, tree·정책 변경, base 이동+같은 patch-id, unknown | 6 (D3) |
| `test/contract/validate.test.ts` | 이름이 `reject:` 로 시작하는 거부 케이스 + 통과 케이스 | reject 7 (D4) |
| `test/contract/host-neutral.test.ts` | 핵심 4파일 호스트 단어 0건, adapter.ts 에는 있음 | 2 (D6) |
| `test/contract/examples.test.ts` | fixture 3건 parse + 판정 = expect | 6 (D5) |
| `test/contract/counterexamples.test.ts` | Codex 검토가 찾은 PASS 반례(전부 HOLD 여야) | - |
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
| `test/runner/decisions.test.ts` | 결정 카드 상태기계(실제 임시 git 저장소): 카드 id·발급 멱등·버전·amend 동일, 접수·거절 각 갈래(`NOT_LATEST`·`VIEW_CHANGED`·`BAD_ANSWER`)·만료(변경 tree·정책)·base 이동 무관·중복 한 건·적용 재조회·지연 만료·서랍 검사·배타 생성·이벤트 목록 + **리뷰 1라운드 반례**: 손상 카드 게이트 제외·고아 이벤트·폴더 아닌 항목·이미 적용 STALE·접수/적용 중 새 버전(`beforeWrite` 훅)·옛 버전 적용·발급 중단 이어서 끝내기·폴백 쓰기(표식)·적용 충돌 분기(새 버전)·표식만 남은 적용/접수(`link` 주입) | 25 (ORB-6 D2) |
| `test/runner/card.test.ts` | 카드 화면: 정상 카드·고정 순서·글자 상태·추천(reject·hold)·정책 없음 거절·화면 해시(amend 동일)·AI 글 제어 문자(C0·C1)·앞선 필수 지적이 깨끗한 새 리뷰에 안 가려짐·호스트 단어 없음(주석 포함 전문 검사) | 10 (D3) |
| `test/runner/cli-card.test.ts` | `orbit card` 종료 코드·비대화형 거절·`--unverified`·중복·바뀐 화면·옛 버전·변경된 head·적용·지연 만료·JSON·사용법 64·**다른 프로세스 6개 동시 답**(연기 시험) + 접수 직전 재읽기(출력 도중 새 커밋)·이미 적용 뒤 STALE·손상 카드 종료 2·폴더 아닌 항목·이름 검사·`--json` 본 화면 해시 | 16 (D4) |
| `test/runner/decisions-judge.test.ts` | 실제 검사·AI 리뷰·카드 답을 `judgeMergeGate` 에: 답 없음·적용된 approve PASS·**접수만 된 답은 보류**·`IDENTITY_UNVERIFIED`·hold·reject·새 head·새 카드 버전·**손상된 카드의 옛 승인 불사용** | 8 (D5) |
| `test/version.test.ts` | 골격 | - |

## 핵심 패턴
기준 입력은 **모든 조건이 PASS** 인 게이트 입력을 매번 새 객체로 만들고, 한 칸만 깨뜨린다:
```ts
// test/contract/counterexamples.test.ts
function run(edit: (i: MergeGateInput) => void) {
  const input = gateInput();   // helpers.ts - 매번 새 객체
  edit(input);
  return judgeMergeGate(input);
}
assertHoldWith(run((i) => (i.checks[0]!.commands = [])), "NO_REPORT_OR_ZERO_RUN");
```
- `helpers.ts` 빌더: `repo` `current` `change` `checkReceipt` `aiReview` `humanReview` `cardIssued` `answerReceived` `gateInput` `mergeObservation`, 상수 `OID` `AT` `PATCH` `POLICY` `DIFF` `INSTR` `CHANGE_ID`
- 선택 기준: 이유 목록 전체가 정해진 경우 `assert.deepEqual(v.reasons, [...])`(invariants), 다른 이유가 함께 붙을 수 있으면 "포함" 단언(counterexamples·examples)
- import 는 확장자 포함 `../../src/contract/judge.ts`, 파일 경로는 `new URL("…", import.meta.url)`

fixture 모양(`test/contract/fixtures/*.json`):
```
{ env, note, records: { change, checks, aiReviews, humanReviews, decisions,
  gate: { current, targetRef, expectedTargetOid, requiredScopes }, observation }, expect: { gate, reasons } }
```
`github-c1.json` 은 0a-1 C1 **실측값**(`docs/experiments/0a-1/runs/C1/`) - 지어내지 않는다. 결정 이벤트만 예시값. gitlab-legacy·git-only-airgap 의 OID 는 예시값이고 `note` 에 적혀 있다.

## DoD 프로브 (caseworker 게이트)
게이트는 `# tests N`(TAP)을 건수로 못 읽는다(`tests=N` 같은 `=`/`:` 형식이나 숫자 한 줄만 읽음 - caseworker 0.7.0 `scripts/lib/probe.mjs` `parseTestCount` 에서도 그대로). 그래서 테스트 프로브는 래퍼로 감싼다:
```bash
node -e "const r=require('child_process').spawnSync('npx',['tsx','--test','--test-reporter=tap','test/contract/invariants.test.ts'],{shell:true,encoding:'utf8'});process.stdout.write(r.stdout||'');const m=/^# tests ([0-9]+)/m.exec(r.stdout||'');console.log('tests='+(m?m[1]:''));process.exit(r.status===null?1:r.status)"
```
- 정규식에 `\d` 대신 `[0-9]` - Git Bash·`node -e` 를 거치며 백슬래시가 사라진다
- 위반 주입 프로브(D7)는 `src/contract/judge.ts` 를 `.bak` 로 복사 → `"HOLD"`→`"PASS"` → invariants 실패 확인 → 복구. 건수 없는 sentinel 이라 `min_tests` 를 두지 않는다
- 경계표 위반 주입(ORB-9 D4·D5)도 같은 꼴: 표 파일을 사본으로 두고 `GitHub App`→`GitHub Bot` 또는 끝에 `Surien` → `boundary-table.test.ts` 실패 확인 → 복구. 표 파일을 바꾸므로 D1~D7 은 순차로만 돌린다

- 러너 약화 사본 대조(ORB-3 1라운드): 고친 줄 14개를 하나씩 되돌려(연결 정리·서브모듈 무시·HEAD 재확인·출력 절단·NO_BASE·낯선 파일 가림·연결 폴더 지문·영수증 확정 순서·건너뜀 상한·git 환경·옵션 중복·TAP 안내 줄·not ok 모순·비밀 이름) 대응 테스트가 실패하는지 봤다 - 새 방어를 넣을 때 같은 방식으로 확인한다
- 결정 카드 약화 사본 대조(ORB-6): 1차 방어 20곳 + 리뷰 1라운드 수정분 18곳 + 2라운드 수정분 3곳(적용 충돌 분기·`IN_PROGRESS`·`link` 전달) - 1라운드분은 (손상 카드 제외·이미 적용 최신성·쓴 뒤 재확인·발급 이어서 끝내기·고아 이벤트·폴더 아닌 항목·표시 최신성·폴백 표식·필수 지적 전부·C1 문자·접수 직전 재읽기·이름 검사·CLI 손상 거절·목록 종료 코드)을 대조했다. 1차 방어 20곳(배타 생성·접수 거절 각 갈래·발급 멱등·서랍 검사·적용 재조회·접수 전 적용·게이트 입력 걸러내기·추천 둘·해시·제어 문자·정책 없음·CLI 신원·지연 만료·본 화면 해시)을 한 줄씩 약하게 바꿔 대응 테스트가 실패하는지 봤다. **동등 변이**(같은 거절 코드를 돌려주는 이중 방어 - 접수 사전 `ALREADY_ANSWERED` 검사)와 **타이밍 의존 변이**(프로세스 동시 답을 덮어쓰기로 바꾸기 - 결정적 보증은 배타 생성 단위 시험)는 대조 대상에서 뺐다
- 러너 위반 주입(ORB-3 D8): `src/runner/check.ts` 의 `let result: CheckReceipt["result"] = "failed";` 를 `"passed"` 로 바꾸면 E2 테스트가 실패해야 한다. 토큰에 큰따옴표가 있어 프로브는 `String.fromCharCode(34)` 로 조립한다
- 러너 테스트는 `test/runner/helpers.ts` 의 `initRepo`·`commit`·`tapScript`·`policyText`·`projectFiles` 로 임시 git 저장소를 만든다(저장소 하나에 약 1~5초 - 파일 하나가 1분 안팎)
- 결정 카드 시험은 `helpers.ts` 의 `cardScenario({check, review, policy})` 로 정책·검사 영수증·AI 리뷰(가짜 에이전트 모드 `clean`·`findings`·`required-only`·`ansi`)가 갖춰진(또는 일부러 빠진) 저장소를 만든다. CLI 시험은 `main(args, {…, interactive})` 의 `interactive` 로 사람이 친 것/비대화형을 가른다
- 러너 테스트 환경: 임시 설정 폴더(`tmp("orbit-home-")`)를 `ORBIT_HOME`/`home` 인자로 넘긴다 - 내 PC 설정 폴더를 건드리지 않는다
- ORB-79: `request-git.test.ts`는 총 호출을 `gitSpawns.calls`로 기록해 warm 카드·발급 ≤9회와 diff 1회를 유지한다. `.sync`는 동기 Git 탐지용이다. `request-git-async`·`offload-async`는 cold/대체 경로·실제 worker reply·독립 군의 동시 수를, `async-start`·`request-git-races`·`async-evidence`는 새 await 구간의 종료·version·권한·화면·게이트 근거 변경을 검증한다. 약화 사본은 단언 실패로 확인하며, 성능 수치는 같은 fixture의 교차 측정으로 따로 판단한다.
- 정책의 R9는 base blob 대기 중 고정본 추가를 거절한다. 카드의 마지막 diff 중 정책 변경과 병합의 마지막 작업공간 조회 중 권한 철회도 쓰기 전에 막히는지 확인한다.
- ORB-79 R3: 읽기만 비동기로 두고 Git 쓰기는 동기 실행한다. `git-writes-r3`는 쓰기 목록·후보 ref와 DB 기록 사이의 await 부재를, `write-order-r3`는 구조 검사와 5초 drain을 넘긴 실제 쓰기에서 ref·관측·감사가 DB 종료 전에 함께 남음을 확인한다. `posix-r3`는 Linux 분기를 강제해 정상 merge-tree의 직접/대체 조회 일치와 취소 미확인의 모름을 구분한다. 기존 무거운 읽기의 비동기 단언은 유지하고 쓰기의 동기 단언을 추가한다. 위반 주입은 일반 시험이 모두 끝난 뒤 단독 실행한다.
- ORB-176: `git-direct-r176`은 작업 신호 안의 읽기가 `git` 만 띄우는지(PowerShell·node 실행기 0)를 `cp.spawn` 기록으로 확인한다 - #79 의 작업 개체 경로를 되살린 사본은 이 단언으로 실패한다. `git-cancel-r2`·`offload-cancel-r1`의 Windows 기대는 "살아 있는 부모 아래 트리는 끊고, 확인은 모름"이다. 부모가 취소 직후 먼저 끝나 남은 분리된 손주는 Windows 에서 찾을 길이 없어(작업 개체 없음) 확인하지 않는다는 것만 단언한다. 성능은 시험이 아니라 실제 데몬 A/B 로 잰다(UAT40 7·8회차).
  - "확인된 정지 뒤의 복구"(같은 계산·제출한 문맥·일꾼 다시 띄우기)를 보는 시험(`offload`·`offload-crash`·`shutdown-r3` r2)은 Windows 에서 `confirmWorkerStopsOnWindows()`(web/helpers)로 일꾼의 정지 확인 답만 확인됨으로 바꾼다. Windows 의 실제 모름 길은 `offload-cancel-r1`·`shutdown-signal` 이 본다. 이 도우미를 새 시험에 쓸 때는 "복구가 시험 대상"인지 먼저 확인한다 - 모름을 덮는 데 쓰지 않는다.

## 변경 시 주의사항
- NEVER 테스트 기대값을 약하게 바꿔 초록 만들기 - 규칙이 바뀐 거면 이유를 커밋·리뷰 기록에 남긴다
- NEVER github-c1 실측값 수정
- NEVER 반례 테스트 삭제 - 규칙 변경으로 기대가 바뀌면 같은 반례가 왜 이제 다른 결과인지 주석으로
- 새 HoldReason·규칙을 넣으면 invariants(단독 깨뜨리기)와 counterexamples(공격 시나리오) 둘 다

## 배포 시험 (ORB-168)
- [deploy.md](deploy.md) 로 옮겼다 - 대상·금고·카드·조정·잠금 해제·운반 정체·시험
