# ORB-143 개발 가이드 — 에이전트가 제안하고 사람이 카드로 고정하는 클라우드 읽기 명령 틀

> 한 줄 요약: 두뇌(AI)는 클라우드 CLI 읽기 명령의 **틀**(argv + 시간·필터 칸 자리표 + 출력 해석 방식)을 **제안만** 한다.
> 사람이 카드로 적용하면 Orbit 이 그 틀로 **시험 읽기**를 직접 돌려 여섯 단계 ✓/✕ 와 실패 이유를 보여 주고,
> 사람이 **켜기**를 눌러야 하트비트가 그 틀을 반복한다. 이번 일의 중심은 "명령 거르기"가 아니라
> **실제로 잘 연결되는지 확인하는 것**(시험 읽기 단계별 결과 · 가짜 CLI 시험 · AWS 실환경 UAT)이다.
>
> Refs ORB-143 · ORB-52 · D-028(2026-10-28 개정, 사용자 승인) · D-003 · D-024

## 요구

검증할 수 있는 문장으로 적는다. 괄호 안은 근거.

| id | 요구 | 근거 |
|----|------|------|
| R1 | "검증"은 실제로 연결되고 동작하는지 확인하는 것이다 — 시험 읽기·가짜 CLI 시험·AWS 실환경 UAT 로 확인한다. 명령을 거르는 정적 검사는 검증을 대신하지 않는다 | 확정 결정 1, 사용자 요청 "일단 거르는게 아니라 검증하는거 잘 연결되는지" |
| R2 | 카드가 적용된 뒤 Orbit 이 시험 읽기를 직접 돌리고, **여섯 단계** 결과를 남긴다: ① CLI 있음 ② 자격 ③ 응답 ④ 해석 ⑤ 에러 줄 수 ⑥ 가린 샘플 | ORB-143 설계 메모 '승인', 확정 결정 1 |
| R3 | 단계마다 ✓ / ✕ / 건너뜀(앞 단계 실패) 중 하나와, ✕ 이면 **어느 단계에서 왜** 실패했는지 사람이 읽을 수 있는 이유 한 줄을 남긴다 | ORB-143 '검증(사용자 강조)' |
| R4 | DoD 에 AWS 실환경 UAT 를 사람 확인 항목으로 둔다 | ORB-143 '검증' |
| R5 | AWS 만 새 틀 경로로 진짜 연결 시험을 한다(계정은 사용자 준비). Azure·GCP·NCP·NHN 은 가짜 CLI(`injectTool`)로만 시험한다 | 확정 결정 2 |
| R6 | 시험 읽기를 통과해도 사람이 **켜기**를 누르기 전에는 하트비트 대상이 아니다 | ORB-143 설계 메모 '승인' |
| R7 | 두뇌는 읽기 명령 틀(argv + 시간 칸 자리표)을 **제안만** 한다. 실행·자격 접근은 하지 않는다 | ORB-143 '하는 일' 1 |
| R8 | 관측 화면의 대화로 만든다: AI 가 모르면 사람에게 묻고 → 틀 제안 → 카드 승인 → 시험 읽기 결과 확인 → 켜기 | 확정 결정 3 |
| R9 | 스킬 만들기 구조를 본뜬다: run 종류 분리, `admit(kind:"review", trigger:"human")`, 빈 임시 폴더 + 읽기 전용 두뇌 | ORB-143 설계 메모 '만들기 대화' |
| R10 | 승인 카드는 `registerApprovalKind` 새 종류다. 카드에 명령 전문(argv)·해시·정적 검사 결과를 싣고, 적용 뒤 시험 읽기(가린 결과)를 같은 카드 화면에 붙인다 | ORB-143 '하는 일' 2 (시점 해석은 §설계 4 참고) |
| R11 | **적용된** 카드만 그 틀을 고정한다. 적용 직전에 해시를 다시 확인한다 | ORB-143 '하는 일' 2 |
| R12 | 고정 뒤 하트비트·진단은 고정된 틀만 반복한다. Orbit 이 실행하고, 자격은 그 자식 환경에만 넘긴다 | ORB-143 '하는 일' 3 |
| R13 | 진단 때 두뇌는 고정 틀의 **칸**(시간·필터)만 바꾼다. 틀 본체 argv 는 바꾸지 못한다 | ORB-143 설계 메모 '진단' |
| R14 | 칸 값은 `-` 로 시작하면 거절, 길이·문자 검사를 통과해야 한다(옵션 주입 차단) | ORB-143 설계 메모 '진단' |
| R15 | 틀에 출력 해석 방식(JSON 경로: 배열·시각·메시지·id, 또는 줄 단위 텍스트)을 함께 고정한다. 해석 실패·잘림·종료 코드≠0 은 "못 읽음" | ORB-143 설계 메모 '출력 해석' |
| R16 | 화면에서 읽기 전용 역할 자격 만들기를 안내한다: Azure Log Analytics Reader · GCP `roles/logging.viewer` · AWS `CloudWatchLogsReadOnlyAccess` · NCP 읽기 서브 계정 | ORB-143 '하는 일' 4 |
| R17 | 자격은 이 PC 의 CLI 자체 로그인 재사용과 금고 키(`observe/<sourceId>/<field>`) 둘 다 지원하고, 둘 다 그 자식 환경에만 넘긴다(AWS 원천과 같은 모양) | 확정 결정 4 |
| R18 | 명령 거르기는 내부 권장안으로 **CLI 읽기 동사 표**를 쓴다(검증을 대신하지 않음) | 확정 결정 1 |
| R19 | D-028 머리에 "2026-10-28 변경 (사용자 승인 — ORB-143)" 을 덧붙이고 원문을 남긴다. 개정 문구: "AI 가 제안해도 사람이 적용한 카드로 고정된 읽기 틀은 쓴다" | ORB-143 '결정 문서' |
| R20 | 공개 경계표(`docs/data-boundary/boundary-table.md`)에 새 원천 행을 더한다 | ORB-143 설계 메모 |

## 범위 밖

- 클라우드마다 어댑터를 손으로 더하는 일(대신 틀 제안 + 카드 고정).
- Azure·GCP·NCP·NHN 진짜 계정 연결 시험 — 계정이 없어 가짜 CLI 까지만(확정 결정 2).
- Orbit 이 클라우드에서 읽기 역할·자격을 만들거나 바꾸는 일 — 화면 안내만.
- 명령 거르기 자체를 검증의 목적으로 삼는 것.
- 두뇌가 명령을 실행하거나 자격에 접근하는 것. Orbit 이 틀 제안용으로 `<cli> --help` 같은 명령을 대신 돌려 주는 것도 하지 않는다(카드 전 실행 0).
- AWS 실환경 계정 준비와 실행 자체(사용자가 준비하고 사람이 확인).
- 기존 ssh·CloudWatch 고정 읽기를 새 틀 경로로 옮기는 일 — 그대로 두고 새 원천 종류를 **병행**으로 더한다(호환 깨짐 0).
- `orbit observe` CLI 서브커맨드 확장 — 이번에는 웹 대화로만 만든다.
- 공개 lab 저장소의 새 경계표 태그·sha256 고정 — 사람이 전문을 읽은 뒤 따로 한다(DoD D15 사람 확인).

## 설계

### 0. 큰 그림 (상태 흐름)

```
원천 추가(kind:"cli-template")
  └ 만들기 대화(두뇌: 묻기 / 틀 제안만)          ← template-drafts · template-draft-runs
      └ 틀 버전 v_n 저장(바뀌지 않음, 해시 고정)  ← observe_templates  status=proposed
          └ 승인 카드 발급(argv 전문·해시·정적 검사) ← registerApprovalKind("observe-template")
              └ 사람이 터미널/웹 세션에서 적용 → 적용 직전 해시 재확인 → status=applied
                  └ 시험 읽기(Orbit 실행, 6단계 ✓/✕)  ← template-verify   결과는 카드 화면에 붙음
                      └ 사람이 "켜기"(전 단계 ✓ + 같은 해시) → status=enabled
                          └ 하트비트 readSource · 진단(칸만 바꿈)이 이 틀만 반복
```

기존 패턴을 따른다: 원천은 `Connection` 합집합 + `parseConnection` 재검증(`getSource`), 실행은 `invoke` → `runArgv`(셸 없음) + `checked()` fail-closed, 자격은 `loadCredentials` 스냅숏 → 자식 env 에만 대입(= `cloudRead` 선례), 카드는 `registerApprovalKind` + `staleReason` 재계산(= `observe-action`·`SKILL_KIND`), 만들기 대화는 스킬 만들기(`src/skills/drafts.ts`·`draft-runs.ts`·`draft-format.ts`).
벗어나는 곳: (a) 틀은 원천 설정이 아니라 **버전 있는 별도 표**에 둔다(바뀐 틀 = 새 버전 = 새 카드), (b) 시험 읽기는 단일 `status/problem` 문자열이 아니라 **단계 배열**을 남긴다(기존 probe 보다 구조가 풍부).

### 1. 원천 종류 — `src/observe/types.ts`, `src/observe/commands.ts`

- `Connection` 에 셋째 종류를 더한다:
  `{ kind: "cli-template"; cloud: "aws" | "azure" | "gcp" | "ncp" | "nhn"; auth: { kind: "cli-login" } | { kind: "keys" } }`
  틀 자체는 원천에 넣지 않는다(§3 표). 원천은 "어느 클라우드, 어떤 자격 방식"만 안다.
- `parseConnection` 에 모양 검사, `sourceLabel` 에 표시("Azure — 명령 틀 v3" 꼴).
- **모든 분기 점검**: 지금 코드는 곳곳에서 `kind === "cloudwatch"` 아니면 ssh 로 본다(`index.ts` readSource·`operations.ts` diagnose·`proposeAction` ssh 가드·`secrets.ts` fieldsFor·`group.ts` 입력 선택). 새 종류가 else 로 흘러 ssh/CloudWatch 경로를 타지 않게 각 분기를 명시적 `switch` + 모르는 종류는 `HOLD` 로 바꾼다. 테스트로 고정(D4).

### 2. 틀 모양·정적 검사·칸 채우기·출력 해석 — 새 파일 `src/observe/template.ts`

```ts
type TemplateSpec = {
  cli: "aws" | "az" | "gcloud" | "ncloud" | "nhncloud";      // 읽기 동사 표를 고르는 열쇠
  program: { exe: string; prefix: string[] };               // 셸 없이 띄울 실제 실행 파일 + 진입 인자
  args: (string | { slot: "start" | "end" | "filter" })[];  // 글자 토큰과 칸 자리표
  slots: { start?: TimeSlot; end?: TimeSlot; filter?: { max: number; fallback: string } };
  parse: { mode: "json"; items: string; time: string; timeFormat: "epoch-ms" | "epoch-s" | "iso"; message: string; id?: string }
       | { mode: "lines" };
  env: { name: string; field: SecretField }[];              // keys 자격일 때만: 금고 필드 → 자식 env 이름
};
```

- **해시**: `templateHash(spec)` = 키 정렬한 정규 JSON 의 sha256. 카드 payload·켜짐 기록·하트비트 매 읽기에서 같은 함수로 다시 계산해 비교.
- **Windows `.cmd` 문제**(`src/runner/proc.ts:184` `resolveExecutable` 은 `.cmd/.bat` 거절 — 그대로 유지): 틀의 `program.exe` 는 셸 없이 띄울 수 있는 실제 실행 파일(절대 경로 `.exe` 또는 PATH 의 `.exe/.com`)만 받는다. az 는 `…\CLI2\python.exe` + `prefix ["-I","-m","azure.cli"]`, gcloud 는 번들 python + `["-I","<절대경로>\\lib\\gcloud.py"]` 꼴로 **진입점을 틀에 고정**한다. 정적 검사: `exe` 가 `.cmd/.bat` 로 끝나면 거절, `prefix` 를 쓰는 python 진입은 첫 인자 `-I`(격리 모드 — `PYTHON*` env·작업 폴더 무시) 필수. `.cmd` 를 셸로 돌리는 길은 만들지 않는다.
- **정적 검사(거르기, R18)** `checkTemplate(spec) → { ok, items: {rule, ok, reason}[] }`:
  1. CLI 읽기 동사 표: `prefix` 뒤 첫 비옵션 토큰들이 표의 읽기 동사여야 한다. 표(초안, 구현 때 공식 문서로 다시 확인): aws `logs filter-log-events`·`logs get-log-events`, az `monitor log-analytics query`·`monitor activity-log list`, gcloud `logging read`. NCP·NHN 은 공식 문서에서 읽기 동사를 확인한 것만 넣고, **확인 못 하면 표가 비어 그 틀은 거절**(fail-closed).
  2. 금지 플래그: 엔드포인트 바꾸기(`--endpoint-url` 등), 파일로 쓰기(`--output-file` 류), 파일 읽기 인자(az 의 `@파일`), 디버그 덤프(`--debug`). 표에 없는 동사·`@` 로 시작하는 토큰 거절.
  3. 칸 자리표는 바로 앞 토큰이 `--` 로 시작하는 글자 플래그일 때만 허용(칸이 동사·위치 인자가 되지 못하게).
  4. 글자 토큰·`exe`·`prefix` 에 제어 문자 금지, 개수·길이 상한(입력에 비례한 상한).
  결과는 카드에 그대로 싣는다. 이것은 "검증"이 아니라 거르기이고, 카드 문구도 그렇게 쓴다.
- **칸 채우기(R13·R14)** `fillSlots(spec, values) → string[]`: 시간 칸은 두뇌/하트비트가 준 값을 숫자·ISO 로 파싱한 뒤 **Orbit 이 형식에 맞춰 다시 써서** 넣는다(두뇌 글자를 그대로 넣지 않음). 필터 칸은 `-` 로 시작 금지, 길이 ≤ `max`(최대 256), 제어 문자 금지, 허용 문자 정규식. 위반은 `ContractError` 가 아니라 `OrbitError("HOLD", "칸 값 거절 — …")`. 이 검사 한 줄에 `// GUARD:slot-dash` 표지를 붙여 DoD 위반 주입 프로브가 찾게 한다.
- **출력 해석(R15)** `parseOutput(spec, stdout) → { id, text, at }[]`: json 모드는 점 경로(`events`·`tables.0.rows` 등, 배열 첨자 숫자만)로 배열·시각·메시지·id 를 꺼낸다. 배열이 아님·필드 없음·시각 파싱 실패·상한 초과는 `OrbitError("HOLD","못 읽음 — <무엇이> <왜>")`. id 가 없으면 `sha256(time+message)`. lines 모드는 줄 단위(시각 없음 → 시간 창은 칸으로만).

### 3. 틀 저장 — `src/observe/store.ts`

- `migrate(app.db, "observe-templates", …)` 로 새 표 `observe_templates(id, source_id, version, spec JSON, hash, status CHECK IN ('proposed','applied','enabled','retired'), approval_id, test JSON, created_by, at, updated_at)`. 한 원천에 `enabled` 는 최대 하나(부분 유니크 인덱스).
- 한 번 저장한 `spec` 은 고치지 않는다. 바꾸면 새 버전 → 새 카드. 새 버전을 켜면 이전 `enabled` 는 `retired`. 새 버전이 적용·켜지기 전까지 이전 켜짐은 그대로 돈다.
- 원천 쓰기 권한은 기존대로 전체 owner(`owner(app, personId)`).

### 4. 승인 카드 — 새 파일 `src/observe/template-card.ts`

- `registerApprovalKind("observe-template", { label: "관측 명령 틀 고정", expireWhenStale: true, staleReason, apply, effectLive })`.
- `proposeTemplate(app, sourceId, spec, actor)`: `checkTemplate` 통과한 것만 저장(status=proposed) + 카드 발급. payload = `{ sourceId, templateId, version, hash, argvPreview(칸은 ⟨start⟩ 꼴), program, parse, env 이름들, check }`. 금고 값·자격 값은 payload 에 없다(이름만).
- `staleReason`: DB 의 spec 으로 해시 재계산 ≠ payload.hash → "틀이 바뀌었다", `approvalViewHash` 불일치, 같은 원천의 더 새 카드 존재, 원천 삭제·종류 바뀜. 해시 비교 줄에 `// GUARD:template-hash` 표지.
- `apply`: status=applied(같은 해시만). 실행은 하지 않는다 — "적용됨, 이제 시험 읽기를 누르세요".
- 효력 조건은 기존 규칙 그대로: `applied && answer==="approve" && identityVerified && channel!=="messenger"`. 메신저는 보류만.
- **카드에 싣는 시험 읽기(R10)의 시점**: 카드 전에 Orbit 이 미승인 틀을 실행하면 D-028 개정 취지("적용한 카드로 고정된 틀은 쓴다")를 넘으므로, **카드 발급 시점에는 정적 검사 결과만** 싣고, 적용 뒤 시험 읽기 결과를 같은 카드 화면에 "적용 뒤 확인" 칸으로 붙인다(`observe-action` 의 `executionsFor` 와 같은 방식). 이 해석은 사용자 확인 대상으로 §리스크에 올린다.

### 5. 시험 읽기 = 이번 일의 중심 — 새 파일 `src/observe/template-verify.ts`

`testTemplate(app, templateId, actor) → TestReport` 를 사람이 누른다(`admit(kind:"observe", trigger:"human")`, run `operation:"template-test"`). 카드가 적용되고 `staleReason` 이 없을 때만 돈다.

```ts
type Step = { step: "cli" | "credentials" | "response" | "parse" | "errors" | "sample";
              ok: true | false | "skipped"; reason: string; detail?: string };
type TestReport = { templateId: string; hash: string; at: string; ok: boolean; steps: Step[] };
```

| 단계 | ✓ 조건 | ✕ 이유 예(사람이 읽는 한 줄) |
|------|--------|------------------------------|
| ① CLI 있음 | `resolveExecutable(exe)` 가 경로를 줌 + python 진입이면 진입 파일 존재 | "az 실행 파일을 PATH 에서 못 찾았어요 — Windows 의 az.cmd 는 셸이 필요해서 쓰지 않아요. python.exe -I -m azure.cli 로 고정하세요" |
| ② 자격 | keys: 금고 필드 다 있음. cli-login: 응답 단계의 stderr 가 CLI 별 자격 오류 꼴(`ExpiredToken`·`AccessDenied`·`az login`·`gcloud auth login` 등)이 아님 | "자격이 없어요 — 금고에 access-id 가 비어 있어요" / "CLI 로그인이 만료됐어요(az login 다시)" |
| ③ 응답 | started · exit 0 · 시간 초과 아님 · 잘림 아님 | "종료 코드 2 — <가린 stderr 첫 줄 200자>" / "출력이 상한을 넘어 잘렸어요 — 못 읽음" |
| ④ 해석 | `parseOutput` 성공 | "items 경로 `tables.0.rows` 가 배열이 아니에요" |
| ⑤ 에러 줄 수 | `group.ts` 의 `errorsInMessages` 를 **저장 없이** 돌려 개수 | (읽은 줄 0 은 ✓ + "시간 창 안에 로그가 없거나 필터가 좁아요" 표시) |
| ⑥ 가린 샘플 | `safeLog` 로 가린 최대 20줄·2,000자 + 가린 뒤 알려진 비밀 값이 남지 않았는지 재확인 | "가린 뒤에도 비밀 값이 남아 샘플을 보여 줄 수 없어요" |

- 앞 단계가 ✕ 면 뒤는 `skipped`(이유: "앞 단계 ③ 실패"). 전체 `ok` 는 여섯 다 ✓ 일 때만. "unknown" 이 ✓ 로 가는 길은 없다.
- 결과는 `observe_templates.test` 에 `hash` 와 함께 저장 → 카드 화면·관측 화면에 표시. 비밀 값은 어디에도 남지 않는다(D-003).
- 실행 경로는 하트비트와 **같은 함수** `templateRead`(§6)를 쓴다 — 시험만 통과하고 실제 읽기는 다르게 도는 일을 막는다.

### 6. 실행·자격 — `src/observe/transport.ts`, `src/observe/secrets.ts`

- `templateRead(app, s, tpl, credentials, slotValues, beforeLaunch)`: `env = childEnv(app.env)` → keys 면 `tpl.env` 의 이름만 금고 값으로 대입, cli-login 이면 CLI 별 설정 위치 env(예: `AZURE_CONFIG_DIR`·`CLOUDSDK_CONFIG`, AWS 는 기존 `defaults` 목록)만 데몬 env 에서 옮김. `invoke(app, program.exe, [...prefix, ...fillSlots(...)], env)` → `checked()` → `parseOutput` → 메시지 `safeLog`. cwd 는 빈 임시 폴더.
- 자식 env 에 넣을 수 있는 이름은 CLI 별 **허용 목록**(aws: `AWS_ACCESS_KEY_ID`·`AWS_SECRET_ACCESS_KEY`·`AWS_SESSION_TOKEN`, ncp: 공식 문서로 확인한 이름만, az·gcloud: CLI 가 env 비밀로 로그인하지 않으므로 keys 목록 비움 → 그 클라우드는 cli-login 만, 화면이 그렇게 안내)이고 정적 검사가 확인한다. `HOST_OR_ORBIT` 접두 차단(`src/runner/secrets.ts`)·`childEnv`·`forwardBlockReason` 은 **고치지 않는다** — `cloudRead` 처럼 childEnv 뒤 그 자식에만 직접 대입하는 한정 예외다. 호스트·Orbit 토큰은 허용 목록에 들어갈 수 없다(이름 검사).
- `fieldsFor`: `cli-template` + keys 면 틀의 `env[].field` 목록. 금고 ref 는 기존 `observe/<sourceId>/<field>`, 필드 목록은 기존 `SECRET_FIELDS` 를 쓴다(새 필드가 필요하면 그 목록에 더하고 `validateSecret` 검사 유지).

### 7. 하트비트·진단 — `src/observe/index.ts`, `src/observe/operations.ts`

- `readSource`: `cli-template` 분기 — `enabled` 틀이 없으면 하트비트 대상 아님(`observeTick` 이 건너뜀, probe 도 "켜진 틀 없음" HOLD). 매 읽기 전 `templateHash(spec) === 켜짐 기록 hash === 카드 payload hash` 와 카드 `staleReason` 없음 재확인, 하나라도 어긋나면 HOLD("못 읽음 — 틀이 카드와 다르다"). 커서·시간 창은 CloudWatch 경로처럼 `start/end` 칸으로. 입장은 기존 `observe` 종류(ESTOP·예산) — D-028 "하트비트 고정 읽기는 변화 감지, D-024 격리 카드 대신 ESTOP·예산"을 그대로 따른다.
- `diagnose`: `cli-template` 원천이면 `diagnosisPrompt` 에 칸 스키마만 주고, 두뇌 답은 `{ reads: [{ slots: { start, end, filter } }] }`(≤3) 만 받는다. argv·exe 필드가 오면 거절 run. Orbit 이 `fillSlots` 로 채워 `templateRead` 실행. `proposeAction`(재시작 행동)은 ssh 전용 가드 유지 — 새 종류에는 행동 없음.

### 8. 만들기 대화 — 새 파일 `src/observe/template-drafts.ts`·`template-draft-runs.ts`·`template-draft-format.ts`, `src/org/runs.ts`

- 스킬 만들기를 본뜬다: 대화 행·채팅 기록(`migrate "observe-template-drafts"`), `callBrain` = `admit({ kind:"review", trigger:"human", skillDraft:true, … })`(skillDraft 표지는 사람이 연 만들기 대화 두뇌 호출에도 ESTOP 을 걸려는 기존 뜻 그대로 재사용 — `hooks.ts`·`gates.ts` 수정 없음) + 빈 `mkdtemp` cwd + `permission:"read-only"` + 자료는 `dataBlock`(untrusted_data)로 감쌈 + 출력 검증 실패면 `rejected` run.
- run 종류 분리(R9): `RUN_KINDS` 에 `"observe-template"` 추가. runs 표는 CHECK 를 가진 표라 기존 단계들처럼 **표를 새로 만들어 옮기는 migrate 단계**를 하나 더한다.
- 두뇌 지시문(`template-draft-format.ts`): JSON 한 객체만 — `{ "ask": "사람에게 물을 것" }` 또는 `{ "proposal": TemplateSpec, "notes": "…" }`. 모르면 반드시 `ask`(클라우드·리소스 이름·작업공간 id·Windows 설치 경로 등). 입력은 원천의 cloud·auth 방식·사람 메시지·사람이 붙인 CLI 문서 조각뿐, 자격 값·금고 ref·로그 본문은 주지 않는다. 두뇌는 실행하지 않고, Orbit 도 제안을 실행하지 않는다 — `proposal` 은 `checkTemplate` 결과와 함께 화면에 보여 주기만 하고, 사람이 "카드 발급"을 눌러야 §4 로 간다.
- 두뇌 승인 우회 플래그는 넣지 않는다(기존 brains 프로필 규칙).

### 9. 웹 API — 새 파일 `src/web/api/observe-templates.ts`, `src/web/routes.ts`(import 한 줄)

| 메서드·경로 | 하는 일 | 권한 |
|------|------|------|
| `POST /api/observe/sources/:id/template-drafts` | 대화 시작 | 전체 owner |
| `GET /api/observe/template-drafts/:id` | 대화·제안·정적 검사 | 프로젝트 보기 |
| `POST /api/observe/template-drafts/:id/chat` | 두뇌 한 턴 | 전체 owner |
| `POST /api/observe/template-drafts/:id/propose` | 제안 → 틀 버전 + 카드 | 전체 owner |
| `GET /api/observe/sources/:id/templates` | 버전·상태·시험 결과 | 프로젝트 보기 |
| `POST /api/observe/templates/:id/test` | 시험 읽기(6단계) | `approve()`(기존 probe 와 같음) |
| `POST /api/observe/templates/:id/enable` · `/disable` | 켜기·끄기 | 전체 owner |

변경 요청은 기존 라우터의 세션·CSRF·Origin·Host 검사를 그대로 탄다. 켜기는 서버에서 "적용된 카드 + 같은 해시의 최신 시험 전 단계 ✓"를 다시 확인한다(화면 버튼 상태를 믿지 않음).

### 10. 화면 — `ui/src/pages/observe.tsx`, 새 `ui/src/pages/observe-template.tsx`, `ui/src/App.tsx`, `web/`

- 관측 화면: 원천 추가에 "클라우드 CLI(명령 틀)" 종류 + 클라우드·자격 방식 고르기, 원천 줄에 "명령 틀 만들기/보기" 링크, 켜짐 여부·틀 버전 표시.
- 새 페이지(`skill-draft.tsx` 모양): 왼쪽 대화(AI 질문이 눈에 띄게), 오른쪽 제안 — argv 전문(칸은 자리표), 해시, 정적 검사 ✓/✕("거르기 결과 — 연결 확인은 시험 읽기에서") → "카드 발급" → 카드 링크·상태 → "시험 읽기" → **6단계 목록 ✓/✕/건너뜀 + 이유 한 줄 + 가린 샘플** → "켜기"(전 단계 ✓ 일 때만 활성) / "끄기".
- 읽기 전용 역할 안내 칸(R16): 클라우드별 역할 이름과 "Orbit 은 클라우드 설정을 바꾸지 않아요" 문구. Windows 진입점 안내(az·gcloud).
- 외부 글꼴 금지, 기존 shadcn 소스만. 고친 뒤 깨끗한 사본에서 `npm --prefix ui run build` 로 `web/`·`.build-stamp` 재생성, `verify` 로 재현 확인.

### 11. 문서 — `docs/planning/decisions.md`, `docs/data-boundary/boundary-table.md`, `.claude/docs/reference/observe.md`·`secrets.md`

- D-028: 항목 머리에 "2026-10-28 변경 (사용자 승인 — ORB-143): 보기 — AI 가 제안해도 사람이 적용한 카드로 고정된 읽기 틀은 쓴다. 칸(시간·필터)만 두뇌가 바꾸고 틀 본체는 카드로만 바뀐다." 를 덧붙인다. **원문 문장("AI 가 명령을 고르지 않는다" 포함)은 그대로 남긴다.**
- 경계표: ①절 서버 관측 기록 행(48행)에 "명령 틀(argv·해시·시험 결과)" 보이는 필드 추가, ⑤절에 "클라우드 CLI 틀 관측 원천 — 로그 읽기" 새 행(누가 보나: 그 클라우드 / 보이는 필드: 틀의 읽기 동사·리전·리소스·시간 창 / 저장: Orbit 은 쓰지 않음 / 키 위치: CLI 자체 로그인 또는 금고 키를 그 자식 env 에만 / 근거: "가짜 CLI 로만 확인, AWS 는 실환경 UAT 뒤 갱신"). 회사·고객·장비명·이 PC 실측값은 쓰지 않는다. `test/docs/boundary-table.test.ts` 린트 통과.
- reference: observe.md 에 원천 종류·상태 흐름·NEVER(켜지 않은 틀 실행 금지, 칸만 바꾸기), secrets.md 에 "틀 원천 자식 env 허용 목록 = 한정 예외" 한 줄.

## 작업 항목

레인 4개. 파일 소유는 겹치지 않는다. 경계는 **함수 서명**으로 고정하고 먼저 `engine` 레인이 서명(타입·빈 함수)을 올린 뒤 나머지가 붙는다.

| 레인 | 모델 | 소유 파일 | 구성 요소 |
|------|------|-----------|-----------|
| `engine` | opus | `src/observe/{types,commands,store,transport,secrets,index,operations}.ts`, `src/observe/template.ts`, `template-card.ts`, `template-verify.ts`, `test/observe/fake-cloud-cli.mjs`, `test/observe/template-{check,verify,card}.test.ts` | 원천 종류·분기 점검, TemplateSpec·해시·정적 검사(읽기 동사 표)·칸 채우기·출력 해석, 틀 표, 카드 종류, 시험 읽기 6단계, templateRead·자격 허용 목록, 하트비트·진단 분기 |
| `draft` | opus | `src/observe/template-drafts.ts`, `template-draft-runs.ts`, `template-draft-format.ts`, `src/org/runs.ts`, `src/web/api/observe-templates.ts`, `src/web/routes.ts`, `test/observe/template-draft.test.ts` | 만들기 대화 저장·두뇌 호출(읽기 전용·빈 폴더·ask/proposal), run 종류 + 표 옮기기 migrate, 웹 API 전부 |
| `ui` | sonnet | `ui/src/pages/observe.tsx`, `ui/src/pages/observe-template.tsx`, `ui/src/App.tsx`, `web/**`, `test/observe/template-ui.test.ts` | 원천 추가 종류, 대화·제안·카드·시험 6단계·켜기 화면, 역할 안내, 빌드 |
| `docs` | sonnet | `docs/planning/decisions.md`, `docs/data-boundary/boundary-table.md`, `.claude/docs/reference/observe.md`, `.claude/docs/reference/secrets.md` | D-028 머리줄, 경계표 행, reference 갱신 |

레인 경계(부르는 쪽 → 받는 쪽):

- `draft` → `engine`: `checkTemplate(spec)`, `proposeTemplate(app, sourceId, spec, actor): Approval`, `testTemplate(app, templateId, actor): Promise<TestReport>`, `enableTemplate(app, templateId, actor)`, `disableTemplate(app, sourceId, actor)`, `templatesFor(app, sourceId)`, 타입 `TemplateSpec`·`TestReport`·`Step`. `draft` 는 틀 저장·카드·실행을 직접 하지 않는다.
- `ui` → `draft`: §9 표의 JSON 응답. `TestReport.steps` 를 그대로 그린다(화면이 ✓ 판정을 다시 만들지 않음).
- `engine` → 기존: `invoke`/`injectTool`, `checked`, `safeLog`, `childEnv`, `resolveExecutable`(읽기만, 수정 없음), `errorsInMessages`, `registerApprovalKind`/`approvalViewHash`, `admit`.
- `docs` 는 코드와 독립. 단 경계표 문구는 `engine` 의 실제 저장 필드와 맞춘다(마지막에 대조).

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 |
|----|-----------|-------------|------|------|
| D1 | 타입 검사 통과 | `npm run typecheck && echo TYPECHECK_OK` | `TYPECHECK_OK` | 아니오 |
| D2 | 정적 검사·칸·해석: 읽기 동사 표 밖 동사 거절, `.cmd` 진입 거절, python 진입 `-I` 없으면 거절, 칸 값 `-` 시작·길이 초과·제어 문자 거절, JSON 경로 실패 = 못 읽음 | `npx tsx --test --test-reporter=tap test/observe/template-check.test.ts` | `# pass ≥10`, `# fail 0` | 아니오 |
| D3 | **연결 검증**: 가짜 aws·az·gcloud·ncp·nhn CLI 로 6단계 전부 ✓ 경로 + 단계별 ✕ 경로(실행 파일 없음 / 금고 필드 없음 / CLI 로그인 만료 stderr / 종료 코드≠0 / 잘림 / 시간 초과 / 해석 실패 / 가린 뒤 비밀 남음)마다 그 단계 ✕·뒤 단계 skipped·이유 문구 확인, 자식 env 에 허용 목록 밖 이름·호스트 토큰 없음 | `npx tsx --test --test-reporter=tap test/observe/template-verify.test.ts` | `# pass ≥12`, `# fail 0` | 아니오 |
| D4 | 카드·켜기·하트비트·진단: 카드 payload 에 argv 미리보기·해시·정적 검사 결과가 있고 금고·자격 값은 없음, 적용 뒤 시험 결과가 카드 조회에 붙음, 미적용/낡은 카드로 시험·켜기 거절, 적용 직전 해시 재확인(틀 바꿔치기 → stale), 시험 미통과·다른 해시면 켜기 거절, 켜기 전 하트비트 대상 아님, 켜진 뒤 하트비트가 그 틀만 실행, 진단 두뇌가 argv 를 보내면 거절·칸만 반영, 새 종류가 ssh/CloudWatch 분기로 새지 않음 | `npx tsx --test --test-reporter=tap test/observe/template-card.test.ts` | `# pass ≥10`, `# fail 0` | 아니오 |
| D5 | 만들기 대화: 두뇌가 읽기 전용·빈 임시 폴더·`observe-template` run 으로 불림, `ask` 는 질문으로 기록, `proposal` 은 실행 없이 정적 검사와 함께 저장, 잘못된 JSON 은 rejected run, 두뇌 입력에 비밀 값 없음, 권한 없는 사람의 변경 API 거절 | `npx tsx --test --test-reporter=tap test/observe/template-draft.test.ts` | `# pass ≥6`, `# fail 0` | 아니오 |
| D6 | 위반 주입 — 칸 `-` 검사 줄을 지우면 D2 가 빨개진다 | (사이드카 D6 probe) | `INJECTION_FIRED` | 아니오 |
| D7 | 위반 주입 — 카드 해시 재확인 줄을 지우면 D4 가 빨개진다 | (사이드카 D7 probe) | `INJECTION_FIRED` | 아니오 |
| D8 | 기존 관측 회귀 없음 | `npx tsx --test --test-concurrency=4 --test-reporter=tap "test/observe/*.test.ts"` | `# pass ≥76`, `# fail 0` | 아니오 |
| D9 | 경계표 린트 | `npx tsx --test --test-reporter=tap test/docs/boundary-table.test.ts` | `# pass ≥45`, `# fail 0` | 아니오 |
| D10 | D-028 개정 머리줄 + 원문 유지 | `grep -q "2026-10-28 변경 (사용자 승인 — ORB-143)" docs/planning/decisions.md && grep -q "AI 가 명령을 고르지 않는다" docs/planning/decisions.md && echo D028_OK` | `D028_OK` | 아니오 |
| D11 | 화면 구조(6단계 목록·켜기 버튼 조건·역할 안내 문구) | `npx tsx --test --test-reporter=tap test/observe/template-ui.test.ts` | `# pass ≥3`, `# fail 0` | 아니오 |
| D12 | 화면 빌드 재현(`web/`·`.build-stamp`) | `npm --prefix ui run verify && echo UI_VERIFY_OK` | `UI_VERIFY_OK` | 아니오 |
| D13 | 전량 게이트(gate 단계, 포그라운드) | `npx tsx --test --test-concurrency=4 --test-reporter=tap "test/**/*.test.ts"` | `# pass ≥162`(하한), `# fail 0` | 아니오 |
| D16 | 경계표에 클라우드 CLI 틀 원천 행·관측 기록 행의 명령 틀 필드 | `grep -q "클라우드 CLI 틀" docs/data-boundary/boundary-table.md && grep -q "명령 틀" docs/data-boundary/boundary-table.md && echo BOUNDARY_ROW_OK` | `BOUNDARY_ROW_OK` | 아니오 |
| D14 | **AWS 실환경 UAT**: 사용자가 준비한 AWS 계정(읽기 전용 `CloudWatchLogsReadOnlyAccess`)으로 대화 → 틀 제안 → 카드 적용 → 시험 읽기 6단계 ✓ → 켜기 → 하트비트가 실제 로그 그룹을 읽어 에러 묶음 생성. 일부러 자격을 틀리게 해 ② 또는 ③ 에서 ✕ 와 이유가 분명히 나오는지도 확인 | 없음 | 단계별 스크린샷·결과 기록 | **예** |
| D15 | 경계표 전문을 사람이 읽고 공개 lab 저장소에 새 태그·sha256 으로 고정 | 없음 | 태그 이름·sha256 기록 | **예** |

## 리스크

| 되돌리기 비싼 결정 | 왜 비싼가 | 완화책 |
|----|----|----|
| 틀을 버전 있는 별도 표(`observe_templates`)에 두고 상태 머신(proposed→applied→enabled→retired)을 새로 만든다 | DB 표·상태 의미가 한 번 퍼지면 바꾸기 어렵다 | spec 불변·버전 증가만 허용, 상태 전이는 `template-card.ts` 한 곳에서만, D4 가 전이 전부를 테스트 |
| run 종류 `observe-template` 추가 = runs 표 다시 만들어 옮기기 | 마이그레이션 실패 시 run 기록 전체에 영향 | 기존 단계와 같은 패턴을 그대로 복사, 1단계·2단계만 있는 DB 에서도 옮기기 시험(D5) |
| 카드에 싣는 "시범 읽기" 시점 해석 — 카드 전에는 실행하지 않고, 적용 뒤 시험 결과를 카드 화면에 붙인다 | 사용자 기대(카드 발급 때 이미 샘플이 보이기)와 다를 수 있다 | 미승인 실행 0 이라는 D-028·NEVER 와 맞는 쪽을 골랐다. **plan 승인 때 사용자 확인 질문으로 올린다** |
| Windows 진입점 고정(az·gcloud 를 python.exe `-I` + 모듈/스크립트로) | CLI 업데이트로 설치 경로·진입 모듈이 바뀌면 시험 ① 이 ✕ | 경로는 틀에 고정되고 바뀌면 ① 이 이유와 함께 ✕ → 새 버전 카드. `.cmd` 셸 실행 길은 끝까지 만들지 않음, `resolveExecutable` 수정 0 |
| 자격 한정 예외(그 자식 env 에만 허용 목록 이름 대입) | 허용 목록이 넓어지면 호스트·Orbit 토큰이 샐 수 있다 | `HOST_OR_ORBIT`·`childEnv` 무수정, 허용 목록은 CLI 별 상수 + 정적 검사, D3 가 자식 env 에 목록 밖 이름 없음을 확인. az·gcloud 는 keys 목록이 비어 cli-login 만 — 결정 4("둘 다")와의 차이는 클라우드 CLI 의 제약이며 화면에서 그렇게 안내(사용자 확인 대상) |
| NCP·NHN 읽기 동사·출력 모양을 모름 | 잘못 넣으면 거르기가 뚫리거나 해석이 틀림 | 공식 문서로 확인한 동사만 표에 넣고, 없으면 거절(fail-closed). 가짜 CLI 시험은 해석 경로만 확인함을 문서에 명시. "NCA/NCP/NHN" 이 같은 클라우드인지 표기가 섞여 있어 cloud 값을 `ncp`·`nhn` 둘로 두고 확인 뒤 정리 |
| 공개 경계표 갱신 | 새 태그·sha256 은 되돌릴 수 없다 | 사람이 전문을 읽은 뒤 태그(D15). 회사·고객·실측값 금지, AWS 행은 실환경 UAT 뒤 근거 갱신 |
| 기존 관측 시험의 환경 의존 실패 | 2026-10-28 기준 `test/observe/*.test.ts` 동시 실행에서 76건 중 2건 실패(R2-C 캐시·ACL 자식, R3-2 정규식 250ms 상한 — 부하 의존)가 있었다 | 이번 변경과 무관함을 기준선으로 기록, 게이트에서 실패한 파일만 단독 재실행(약화 금지). 단독으로도 실패하면 별도 이슈 |
| 실환경 UAT 준비 상태 미확인 | 메모리에는 "진짜 AWS" 가 아직 남은 환경 칸 | D14 를 사람 확인으로 두고, 준비 전까지 이슈를 완료로 닫지 않는다 |
