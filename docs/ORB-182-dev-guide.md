# ORB-182 개발 가이드 — 관측: 서버 3대 UAT41 결함 묶음

> 확정 결정(5건, `.claude/runtime/issues/feat-ORB-182.json` 의 `decisions`, 2026-11-09)을 그대로 따른다. 뒤집지 않는다.
>
> | # | 갈림길 | 확정 |
> |---|--------|------|
> | K1 | 적용된 행동 카드를 틱이 자동 실행할까 | 하지 않는다. 사람이 '한 번 실행' 단추를 눌렀을 때만 실행. 명세 §12 문장을 함께 고친다 |
> | K2 | 서버별 지문 갈림을 어떻게 막나 | JSON 한 줄 로그는 서버를 가리키는 최상위 키(node·host·hostname·instance·server·pod·container·pid·시각)를 **지문 입력에서만** 뺀다. 조각 표시는 그대로. 글자 로그는 그대로 |
> | K3 | 비밀 대입 뒤 인증 방식 낱말 처리 | authorization 뿐 아니라 비밀 열쇠 뒤에 오는 Bearer·Basic·DPoP·Token 낱말도 값과 한 덩어리로 가린다. 진짜 겹침의 못 읽음(fail-closed)은 그대로 |
> | K4 | journalctl --since 형식 | journalctl 에만 `YYYY-MM-DD HH:MM:SS UTC`(밀리초 없이, 초 내림). docker 는 ISO 그대로 |
> | K5 | 진단 동시 요청 빈 skipped 행 | 사전 CONFLICT(이미 진단 중)에는 행을 남기지 않는다 |

## 요구

| id | 요구 (검증 가능한 문장) | 근거 |
|----|------------------------|------|
| R1 | journalctl 원천은 `--since` 에 `2026-11-09 07:56:06 UTC` 꼴을 넘긴다. docker logs 는 ISO 를 그대로 넘긴다. 입력(저장된 `since`) 검사 규칙은 그대로다 | ORB-182 (1) · K4 |
| R2 | 인자 형식 회귀 시험이 있다 | ORB-182 인수조건 |
| R3 | `password=<값> token=Bearer <값>` 이 든 JSON 로그 한 줄이 있어도 tail·docker·journalctl 세 원천이 "읽었어요" 로 계속 읽는다 | ORB-182 (2) · K3 |
| R4 | 그 로그로 LEAK_CANARY 일감이 생기고, 표식 값은 일감·incident·감사·알림 어디에도 0건이다. 진짜 겹침(가린 뒤 편집 값을 못 찾음)은 여전히 HOLD 다 | ORB-182 인수조건 · K3 · CLAUDE.md Key Rules(fail-closed·비밀) |
| R5 | 같은 오류가 web1·web2 에서 나면 일감 1건, 횟수 합산, `sourceIds` 2곳 | ORB-182 (3) · 명세 §12 · D-028 |
| R6 | JSON 로그의 서버 식별 최상위 키는 지문 입력에서만 빠진다. 일감 조각·제목은 원래 줄을 쓰고, 글자 로그의 지문은 지금과 같다 | ORB-182 (3) · K2 |
| R7 | 틱은 적용된 행동 카드를 실행하지 않는다 | ORB-182 (4) · K1 |
| R8 | ESTOP 해제만으로 서버 재시작이 일어나지 않는다. 사람이 단추를 누르면 한 번만 실행되고 ESTOP·예산·최신성 재확인은 그대로다 | ORB-182 (4) · K1 · D-028 |
| R9 | 카드 본문·적용 문구·일감 화면 안내가 "적용 뒤 사람이 '한 번 실행' 을 눌러야 실행" 과 맞는다 | ORB-182 (4) · K1 |
| R10 | 진단 동시 요청의 409 쪽은 `observe_diagnostics` 행을 남기지 않는다. 그 밖의 skipped 기록은 그대로다 | ORB-182 (5) · K5 |
| R11 | 원천 입력이 거절되면 오류에 어느 칸인지 이름이 나온다. 입력 값은 오류에 싣지 않는다 | ORB-182 (6) · CLAUDE.md Key Rules(비밀) |
| R12 | 지문을 저장한 직후 "서버 지문을 먼저 확인" 안내가 남지 않는다 | ORB-182 (6) |
| R13 | 원천 제거 직후 지운 원천의 `/actions` 다시 읽기가 404 를 내지 않는다 | ORB-182 (6) |
| R14 | '읽었어요' 배지에 기호(`✓`)가 붙는다 | ORB-182 (6) · `common.tsx` "늘 기호 + 글자" |
| R15 | G-06·G-09·G-11·G-19·G-20·G-33·Z-01 재측정이 P 다 | ORB-182 인수조건 |

## 범위 밖

- `docs/planning/decisions.md`(D-028 등) 수정. K1·K2 는 D-028 원문("적용된 카드 하나에 한 번만 실행", "정규화한 메시지 + 스택 첫 줄의 지문")과 어긋나지 않아 고치지 않는다
- 유출 사고 대응·비밀 값 교체. UAT41 에서 표식 값 0건을 확인했다(이슈 본문 "유출은 없음")
- 기존 일감의 지문 옮기기(마이그레이션). 리스크 절 참고
- JSON 안쪽(중첩) 키, 글자 로그의 서버 이름 정규화(K2 는 최상위 키만)
- `#/trackers` 의 토큰 '없음' 배지 등 관측 밖 배지(이슈 본문은 '읽었어요' 만 적었다. 다른 UAT41 이슈 몫)
- 거절된 카드 안내 끝의 '·' 등 UAT41 의 다른 부수 결함(#183~#187 몫)

## 설계

### 1. journalctl 시각 형식 — `src/observe/commands.ts` (기존 패턴: `readWords` 안에서 인자 변환)

`iso()` 로 검사한 값을 journalctl 용으로 바꾸는 작은 함수를 더한다.

```ts
const journalSince = (v: unknown): string => `${iso(v).slice(0, 19).replace("T", " ")} UTC`;
```

- `readWords` 의 `case "journalctl"` 만 `journalSince(c.since)` 로 바꾼다. `docker-logs` 는 `iso(c.since)` 그대로
- 초를 내리므로 시작 시각은 요청보다 빠르거나 같다 — 놓치는 줄이 없고, 겹친 줄은 기존 `eventKey`/`seen` 이 걸러 낸다
- 진단 두뇌가 제안한 journalctl 읽기도 같은 `readWords` 를 지나므로 함께 고쳐진다
- `remote()` 가 낱말마다 작은따옴표로 감싸므로 공백이 든 값도 그대로 안전하다

### 2. 비밀 가림 경계 — `src/observe/transport.ts` (기존 패턴: `SECRET_ASSIGNMENT` 갈래 추가, 벗어나지 않음)

재현으로 확인한 원인: `outputMasker` 의 `TOKEN_SHAPES`(`Bearer\s+[A-Za-z0-9._~+/=-]{20,}`)가 `mask(raw)` 에서 `Bearer <값>` 을 `***` 로 먼저 바꾼다. 그런데 편집 값은 `token=Bearer`(낱말까지)라서 `text.includes(mask(편집 값))` 이 실패해 HOLD 가 된다. 또한 값이 20자 미만이면 `token=[가림] <값>` 으로 **값이 남는다** — 같은 수정이 이 틈도 막는다.

`SECRET_ASSIGNMENT` 의 값 갈래에, authorization 뒤의 기존 갈래와 나란히 한 갈래를 더한다.

```ts
`(?:(?<=authorization["']?${SEP})[a-z][a-z0-9._~+-]*[^\\S\\r\\n]+${VALUE}|`,
`(?:bearer|basic|dpop|token)[^\\S\\r\\n]+${VALUE}|`, // GUARD:orb182-scheme
`${VALUE})`,
```

- 스크래치 시제품으로 확인: `token=Bearer <긴 값>`(JSON 안·글자 줄), `password: Basic <값>`, 짧은 값 모두 값까지 가려지고 HOLD 없음
- `safeLog` 의 `includes` 검사와 `throw new OrbitError("HOLD", …)` 는 **그대로 둔다**. 시험으로 고정: `token=Bearer\n<긴 값>`(줄바꿈으로 편집과 마스크가 어긋나는 꼴)은 여전히 HOLD
- JSON 줄의 값이 닫는 따옴표 앞에서 끝나면 기존 규칙대로 줄 끝까지 가려진다. 가린 뒤의 줄은 JSON 이 아닐 수 있다(더 가리는 쪽, 안전)

### 3. JSON 로그 지문 — `src/observe/group.ts` (기존 패턴: `piecesFrom` 의 지문 계산, 입력만 바꿈)

```ts
const SERVER_KEYS = new Set(["node", "host", "hostname", "instance", "server", "pod", "container", "pid",
  "time", "timestamp", "ts", "at", "@timestamp", "datetime"]); // GUARD:orb182-server-keys
/** 지문 입력만 — 서버를 가리키는 최상위 키를 뺀다. 조각·제목·eventKey 는 원래 줄을 쓴다. */
function groupingText(line: string): string {
  let value: unknown;
  try { value = JSON.parse(line); } catch { return line; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return line;
  const kept = Object.entries(value).filter(([key]) => !SERVER_KEYS.has(key.toLowerCase()));
  return kept.length === Object.keys(value).length ? line : JSON.stringify(Object.fromEntries(kept));
}
```

- `piecesFrom` 의 지문만 `hash(`${normalize(groupingText(line))}\n${normalize(stack)}`)` 로 바꾼다. `message`(제목 입력)·`snippet`·`eventKey` 는 그대로
- **뺄 키가 없으면 원래 줄을 돌려주므로** 글자 로그와 서버 키 없는 JSON 은 지문이 바뀌지 않는다
- 일감 합치기는 이미 `collect` 가 한다(`count++`·`sourceIds` 합산). 고치지 않는다

### 4. 틱 자동 실행 제거 — `src/observe/operations.ts` · 명세 §12 (기존 패턴에서 **벗어남**: `observe-actions` 틱을 없앤다)

- `registerTickTask("observe-actions", …)` 를 지우고, 이 변경으로 쓸모없어진 `registerTickTask` import 도 지운다. 그 자리(파일 끝)에 왜 없는지 한 줄 주석 + `// GUARD:orb182-no-auto-exec`
- 실행 길은 이미 있는 `POST /api/observe/actions/:id/execute`(`src/web/api/observe.ts`) 하나로 충분하다. 화면 단추도 이미 있다(`ui/src/pages/approvals.tsx:148`). `executeAction` 의 적용 카드 확인·`actionStale`·`admit`(ESTOP·예산)·`observe_executions` 점유는 **손대지 않는다**
- 문구: 카드 본문(`proposeAction`)과 `registerApprovalKind` 의 `apply` 를 "승인을 적용한 뒤 사람이 '한 번 실행' 을 누르면 한 번만 실행합니다" 로 바꾼다. 카드 뷰 해시는 저장된 본문으로 계산하므로 이미 나간 카드에 영향이 없다
- `docs/planning/spec-v0.6.md` §12 행동 문단에 "적용만으로는 실행되지 않고 사람이 카드의 '한 번 실행' 을 눌렀을 때만 실행한다(틱은 실행하지 않는다, ORB-182)" 를 더한다(K1)

### 5. 진단 동시 요청 — `src/observe/operations.ts` `diagnose` (기존 패턴: finally 기록, 조건만 추가)

`tx` 가 끝난 뒤 `claimed = true` 로 표시하고, catch 에서 `CONFLICT` 이면서 아직 `claimed` 가 아니면 `rejected = true` 로 둔 뒤 다시 던진다. finally 의 `INSERT INTO observe_diagnostics …` 를 `if (!rejected)` 로 감싼다.

- tx 안에서 던지면 run·wake·행이 전부 되돌려지므로 지울 것이 없다 — 행만 안 만들면 된다
- HOLD 등 다른 사전 거절의 skipped 행과 알림은 그대로다(기존 시험이 기대)

### 6. 작은 묶음

| 무엇 | 파일 | 어떻게 |
|------|------|--------|
| 거절 칸 이름 (R11) | `src/observe/commands.ts` · `src/observe/store.ts` | `bad(field?)` — 칸 이름이 있으면 오류 끝에 `— 「<칸>」 칸을 확인하세요`. `word(v, pattern?, field?)`·`integer(…, field?)`·`path` 도 이름을 받아 넘긴다. 이름은 **화면 칸 이름과 같은 고정 글자**만, 입력 값은 넣지 않는다. 대상: 서버 주소·포트·사용자 이름·Host 별칭·SSH 실행 파일·서비스 이름·컨테이너 이름·서버 파일 절대 경로·읽을 줄 수·키 파일 절대 경로·AWS 리전·로그 그룹·필터 패턴·프로필 이름·에러 정규식(store). 화면은 이미 `e.message` 를 보인다 — 화면 수정 없음 |
| 지문 저장 직후 안내 (R12) | `src/observe/transport.ts` `confirmHost` | `"못 읽음 — 서버 지문을 먼저 확인하세요"` 를 상수로 빼서 `sshRead` 와 함께 쓰고, `s.problem` 이 그 글자이면 `problem`·`problemCode` 를 비우고 `status = "new"`. 다른 문제 글은 건드리지 않는다 |
| 원천 제거 직후 `/actions` (R13) | `src/web/api/observe.ts` | `GET /api/observe/sources/:id/actions` 에서 `getSource` 호출을 빼고 `actionsFor(c.app, id)` 만 — 지운 원천은 빈 목록(200). 화면 쪽 SSE 다시 읽기와 경합을 없앤다 |
| 배지 기호 (R14) | `ui/src/pages/observe.tsx` | `읽었어요` 앞에 `<span aria-hidden="true">✓</span>`(`StateBadge` 의 기호 관례). `test/observe/ui-structure.test.ts` 의 줄 길이(120)·평균(60) 제약을 지킨다 |
| 안내 문구 (R9) | `ui/src/pages/observe.tsx` | `ObservationNote` 의 "행동을 바꾸려면…" 뒤에 "적용 뒤 카드의 '한 번 실행' 을 눌러야 실행돼요" 를 붙인다 |

### 시험

- 서버 쪽은 모두 `test/observe/observe.test.ts` 에 더한다(`world()` 재사용). 이름 머리표로 프로브가 골라 돈다: `ORB-182-journal`·`ORB-182-secret`·`ORB-182-group`·`ORB-182-action`·`ORB-182-diag`·`ORB-182-source`
- 틱은 `runTickTasks`(`src/core/hooks.ts`)로 직접 돌린다. 재시작 호출은 `w.calls()` 에서 `'restart'` 로 찾는다
- 화면은 `test/observe/ui-structure.test.ts` 에 `ORB-182-ui`. 화면 소스를 고쳤으니 `web/` 을 깨끗한 사본에서 다시 빌드해 같은 커밋에 넣는다(`test/web/ui-bundle.test.ts`)
- `.claude/docs/reference/observe.md` 의 행동 절에 "틱은 실행하지 않는다", 묶기에 지문 입력 키 목록을 덧붙인다. 명세 §12 묶기·가림 문장에도 한 줄씩 맞춘다(문서가 코드와 어긋나지 않게)

## 작업 항목

### 레인 `server` (opus)
소유: `src/observe/commands.ts`·`transport.ts`·`group.ts`·`operations.ts`·`store.ts`, `src/web/api/observe.ts`, `test/observe/observe.test.ts`, `docs/planning/spec-v0.6.md`, `.claude/docs/reference/observe.md`

- journalctl `--since` 변환(§1)
- `SECRET_ASSIGNMENT` 인증 방식 낱말 갈래(§2) — 표식 값 0건·fail-closed 시험
- JSON 지문 입력(§3)
- `observe-actions` 틱 제거, 카드·적용 문구, 명세 §12(§4)
- 진단 CONFLICT 행 없음(§5)
- 거절 칸 이름, 지문 저장 뒤 안내, `/actions` 빈 목록(§6)

### 레인 `ui` (sonnet)
소유: `ui/src/pages/observe.tsx`, `web/**`, `test/observe/ui-structure.test.ts`

- '읽었어요' 기호, `ObservationNote` 안내 문구(§6)
- `web/` 재빌드(깨끗한 사본에서)

### 레인 경계 (한쪽이 부르고 다른 쪽이 받는 지점)

| 부르는 쪽 | 받는 쪽 | 약속 |
|-----------|---------|------|
| `ui` `AddSource.submit` → `POST /api/observe/sources` | `server` `parseConnection`·`addSource` | 거절이면 `BAD_INPUT`, 메시지에 칸 이름. 화면은 `e.message` 그대로 표시 |
| `ui` `ActionButton` → `POST /api/observe/sources/:id/confirm-host` | `server` `confirmHost` | 응답·다음 목록의 `problem` 이 비어 있음. `status` 는 `new` |
| `ui` `SourceSettings` `useApi` → `GET /api/observe/sources/:id/actions` | `server` 라우트 | 지운 원천도 200 `{actions: []}` |
| `ui` `approvals.tsx` 단추(수정 없음) → `POST /api/observe/actions/:id/execute` | `server` `executeAction`(수정 없음) | 이 길만이 서버를 바꾼다 |

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|----|-----------|-------------|------|-----------|
| D1 | 서버·시험 타입 검사 | `npm run typecheck` | `TYPECHECK_OK` | 아니오 |
| D2 | 화면 타입 검사 | `npm --prefix ui run typecheck` | `UI_TYPECHECK_OK` | 아니오 |
| D3 | journalctl `--since` 는 systemd 252 형식, docker 는 ISO, 형식이 틀린 since 는 거절 | `--test-name-pattern=ORB-182-journal` (observe.test.ts) | `# fail 0`, 2건 이상 | 아니오 |
| D4 | 세 원천이 secretlike 로그 뒤 읽었어요 + LEAK_CANARY 일감 + 표식 0건. 인증 방식 낱말 변형. **거부 케이스**: 진짜 겹침은 HOLD | `--test-name-pattern=ORB-182-secret` | `# fail 0`, 5건 이상 | 아니오 |
| D5 | web1·web2 → 일감 1건·횟수 합산·sourceIds 2곳. 조각에 node 남음. 글자 로그 지문 불변 | `--test-name-pattern=ORB-182-group` | `# fail 0`, 3건 이상 | 아니오 |
| D6 | 틱이 적용 카드를 실행 안 함, ESTOP 해제+틱에도 재시작 0회, 단추 길은 한 번만 | `--test-name-pattern=ORB-182-action` | `# fail 0`, 3건 이상 | 아니오 |
| D7 | 진단 409 쪽 행 0, 비-CONFLICT skipped 는 남음 | `--test-name-pattern=ORB-182-diag` | `# fail 0`, 2건 이상 | 아니오 |
| D8 | **거부 케이스**: 잘못된 서비스 이름 거절 + 칸 이름 있음 + 입력 값 없음. 지문 저장 뒤 안내 비움. 지운 원천 /actions 200 빈 목록 | `--test-name-pattern=ORB-182-source` | `# fail 0`, 3건 이상 | 아니오 |
| D9 | 화면 소스: 기호·안내 문구 | `--test-name-pattern=ORB-182-ui` (ui-structure.test.ts) | `# fail 0`, 1건 이상 | 아니오 |
| D10 | 화면 묶음 도장 재현 | `test/web/ui-bundle.test.ts` | `# fail 0`, 26건 이상 | 아니오 |
| D11 | 관측 회귀 전체 | observe·diagnosis-safety·incident-title 시험 | `# fail 0`, 119건 이상 | 아니오 |
| D12 | 위반 주입: 틱 자동 실행을 되살리면 시험이 잡는다 | 사본 → 주입 → D6 → 복구 | `INJECTION_FIRED` | 아니오 |
| D13 | 위반 주입: `journalSince` → `iso` 면 시험이 잡는다 | 사본 → 주입 → D3 → 복구 | `INJECTION_FIRED` | 아니오 |
| D14 | 위반 주입: 인증 방식 낱말 갈래를 지우면 시험이 잡는다 | 사본 → 주입 → D4 → 복구 | `INJECTION_FIRED` | 아니오 |
| D15 | `decisions.md` 와 판정 기본값을 건드리지 않음 | `git diff --quiet main -- docs/planning/decisions.md src/contract/judge.ts` | `PROTECTED_UNCHANGED` | 아니오 |
| D16 | 실서버 재측정: G-06·G-09·G-11·G-19·G-20·G-33·Z-01 P | 없음 (UAT 회차, `D:/orbit-uat41`) | 7건 전부 P, 회차 끝에 terraform destroy | **예** |
| D17 | 실화면: '읽었어요' ✓, 지문 저장 직후 안내 없음, 원천 제거 직후 콘솔 404 없음, 거절 칸 이름 | 없음 (브라우저 UAT) | 네 가지 확인 | **예** |

프로브 전문은 사이드카 `.claude/runtime/issues/feat-ORB-182.plan.json` 의 `dod[].probe`. 시험 프로브는 게이트가 읽을 수 있게 `tests=<통과 수>` 한 줄을 함께 찍는다(노드 TAP 의 `# tests N` 은 게이트가 분모로 읽지 못한다).

## 리스크

| 되돌리기 비싼 결정 | 왜 | 완화 |
|--------------------|-----|------|
| 틱 자동 실행 제거(K1) | 카드 적용 뒤 실행되는 때가 바뀐다. 이미 적용·미실행인 카드는 이제 저절로 돌지 않는다 | 카드는 10분 기한(`ttlSec: 600`)이라 곧 만료된다. 문구·명세를 같이 고치고, 주입 프로브 D12 로 되살아남을 막는다. 이슈 인수조건과 일치 |
| 가림 정규식 변경(K3) | 비밀 경계라 잘못되면 유출 또는 읽기 정지 | 갈래를 **더하기만** 해 가리는 범위가 늘 뿐이다. `password=Token <낱말>` 은 뒤 낱말까지 더 가려지는데, 이는 더 가리는 쪽이다. HOLD 경로 유지 시험 + 표식 0건 + 주입 프로브 D14 |
| 지문 입력 변경(K2) | 서버 키가 든 JSON 로그는 지문 값이 바뀌어, 배포 뒤 같은 오류가 새 일감 한 장으로 다시 시작한다(옛 일감은 남음) | 뺄 키가 없으면 줄을 그대로 쓰므로 영향은 서버 키가 든 JSON 로그뿐이다. 마이그레이션은 하지 않는다(옛 지문은 서버 키가 든 해시라 되짚을 수 없다) |
| 시크릿이 든 JSON 줄은 가린 뒤 JSON 이 깨질 수 있음 | 값이 닫는 따옴표 앞에서 끝나면 줄 끝까지 가려져, `node` 가 메시지보다 앞에 있으면 그 줄은 글자 로그로 묶여 서버별로 갈릴 수 있다 | K2 범위(JSON 한 줄)의 바깥. G-11 인수조건은 일감 생성·표식 0건이고 합치기를 요구하지 않는다. 더 가리는 쪽이라 안전하다 |
| systemd 호환 | 아주 오래된 systemd 의 `UTC` 접미사 지원은 확인하지 못했다(UAT41 은 systemd 252 만 실측) | 못 읽으면 기존처럼 "못 읽음(종료 코드 1)" 으로 멈춘다(fail-closed). 다른 판본에서 깨지면 새 이슈 |
| 재측정 환경 | D16 은 AWS UAT41 3대가 살아 있어야 한다 | `D:/orbit-uat41/infra` 상태를 먼저 확인하고, 회차가 끝나면 terraform destroy(메모리 `orbit-uat41`). Jenkins 토큰 BLOCKED 항목과 무관 |
