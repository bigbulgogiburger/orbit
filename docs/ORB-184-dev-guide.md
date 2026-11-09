# ORB-184 · ORB-185 개발 가이드

UAT41 에서 나온 "화면으로 못 가는 길"(ORB-184)과 "틀린 안내"(ORB-185)를 한 브랜치 `feat/ORB-184-185` 에서 고친다.

근거 표기: `184(1)` 은 이슈 ORB-184 본문의 (1)번 항목, `결정N` 은 상태 파일 `.claude/runtime/issues/feat-ORB-184-185.json` 의 `decisions` N번째(1~7)다. 코드를 읽어 확인한 사실은 파일·줄을 함께 적는다.

## 요구

| id | 검증 가능한 문장 | 근거 |
|----|------------------|------|
| R1 | 에이전트 만들기 대화와 에이전트 상세에서 AI 리뷰 두뇌를 고를 수 있고, 그렇게 고른 에이전트의 위임 run 에 `refs.reviewIds` 가 남으며 머지 게이트 이유에 `NO_REVIEW` 가 없다. | 184(1), F-04·F-05, 결정1 |
| R2 | 안 고르면 화면이 "AI 리뷰 없이 돈다" 고 알리고, 게이트는 지금처럼 `NO_REVIEW` 로 막는다(자동 기본값 없음). | 결정1 |
| R3 | 에이전트 상세에서 관리 권한이 있는 사람이 두뇌와 AI 리뷰 두뇌를 바꿀 수 있다. 권한 없는 사람에게는 입력이 보이지 않는다. | 184(2), Z-02, 결정1 |
| R4 | 프로젝트 화면의 구성원 칸에서 추가·역할 변경·빼기를 할 수 있다. 전체 owner·프로젝트 owner 만 바꾸고 다른 사람은 읽기만 한다. | 184(3), I-06·Z-01, 결정2 |
| R5 | 화면으로 approver 로 넣은 사람은 그 프로젝트 결정에 답할 수 있고, 넣기 전·뺀 뒤에는 403 이다. | 184(3) 인수조건 |
| R6 | `kind` 가 incident 인 `todo` 일감만 사람이 `done` 으로 옮길 수 있다. 다른 종류의 전이는 그대로다. | 184(4), Z-01, 결정3 |
| R7 | 사람이 끝낸 관측 일감에 같은 지문이 다시 오면 같은 일감이 `todo` 로 다시 열린다. | 184(4) 인수조건, 결정3, `src/observe/group.ts:238-240`(이미 있는 동작 — 시험으로 고정) |
| R8 | 깨진·빈 ESTOP 파일을 전체 owner 가 깨진 상태를 본 뒤(`seenBroken`) '다시 돌리기' 로 풀 수 있다. 푸는 순간까지 멈춤 판단은 그대로 fail-closed 다. | 185(1), E-19, 결정4 |
| R9 | ESTOP 의 파서·OS 오류 원문이 화면·API 응답에 나오지 않는다. | 185(1)(4), 결정4 |
| R10 | 카드 답이 '계속 멈춤' 으로 적용된 뒤에는 예산 화면·위임 거절 문구가 카드로 가라고 하지 않고 창이 끝나는 시각을 보인다. | 185(2), E-28, 결정5 |
| R11 | Jenkins 연결 실패·권한 부족·금고 비어 있음이 서로 다른 문구로 나오고, 연결 실패 문구에 권한 이야기가 없다. 내부 코드(`CREDENTIALS_UNAVAILABLE` 등)는 화면에 나오지 않는다. | 185(3), H-09, 결정6 |
| R12 | 무인 실행 카드 문구가 실행 장소 화면과 같다(docker 만 격리, ssh 는 격리 아님). | 185(4), 결정7 |
| R13 | docker 엔진이 안 되거나 확인 전이면 '격리 장소에서 무인 실행' 배지를 띄우지 않는다. | 185(4), 결정7 |
| R14 | `budget-raise` 카드의 적용 전 확인 문구가 지표별로 맞다(`usd` 만 가격, `tokens` 만 사용량 모름, 그 밖에는 둘 다 없음). | 185(4), 결정7 |

## 범위 밖

- 프로젝트 구성원·일감 끝내기의 CLI — 인수조건이 화면 기준이고 결정2·3 도 화면만 말한다. `orbit work move` 로는 incident 를 `done` 으로 옮길 수 없다(`cli:` 행위자).
- 실행 장소 동작 변경 — ssh 를 격리로 바꾸지 않는다. `unattendedOf`·입장 검사의 판정도 그대로이고, 배지 표시만 바꾼다.
- Jenkins 권한 설정·금고 저장 방식·트래커 인증 저장 방식.
- `docs/planning/decisions.md` 수정.
- '계속 멈춤' 뒤 창이 끝나기 전에 재개하는 길 — 결정5 는 안내만 바꾼다.
- 에이전트의 두뇌 외 설정(지침·간격 등) 편집 화면.

## 설계

### 1. 리뷰 두뇌·두뇌 고르기 (R1·R2·R3)

서버는 이미 준비돼 있다. `createAgent`·`updateAgent` 가 `reviewBrain` 을 받아 `assertKnownReviewBrain` 으로 검증한다(`src/org/agents.ts:138,175`). 빠진 것은 고를 이름 목록과 입력칸이다.

- **이름 목록** — `/api/brains` 는 두뇌 프로필만 주고 리뷰 프로필(`loadAgents(home).byName`, ORB-13)은 다른 이름 공간이다. `src/web/api/core.ts` 의 `GET /api/brains` 응답에 `reviewProfiles: string[]` 를 **더한다**(이름만, argv·env 는 주지 않음). `agents.json` 을 못 읽으면 `reviewProfiles: []` + `reviewProfilesError: true` 로 답하고 원문은 내지 않는다. 기존 패턴(응답 필드 덧붙이기)을 따른다.
- **만들기** — `ui/src/components/create-dialogs.tsx` 의 agent 칸에 `{ name: "reviewBrain", type: "select" }` 를 더한다. 첫 선택지는 `["", "안 씀"]`, `hint` 로 "안 고르면 AI 리뷰 없이 돌아요 — 머지는 사람 검토 기록이 있어야 열려요" 를 보인다. `specOf` 입력에 `reviewProfiles` 를 더한다. `""` 는 `createAgent` 가 이미 null 로 받는다.
- **상세** — `ui/src/pages/org.tsx` 설정 칸 아래에 `AgentBrainEditor` 를 둔다. `q.data.canManageLook` 이 true 이고 `a.status !== "retired"` 일 때만 보인다(`canManageLook` 은 `PATCH` 의 `asAgentManager` 와 같은 판정이다). `ActionButton` + `api("PATCH", ..., { version: a.version, brain, reviewBrain: reviewBrain || null })`. 저장된 이름이 목록에 없으면 그 이름을 "(찾지 못함)" 으로 선택지에 남긴다(ORB-154 동작 유지). `reviewProfilesError` 면 고르기를 막고 안내한다.
- **타입** — `ui/src/lib/types.ts` 의 `ProjectDetail` 등은 아래 응답에 맞춰 덧붙인다.

### 2. 프로젝트 구성원 (R4·R5)

- `src/org/projects.ts` 에 `listMembers(app, projectId): { personId, name, role }[]` 와 `removeMember(app, projectId, personId, actor)` 를 더한다. `removeMember` 는 없으면 `NOT_FOUND`, 있으면 지우고 `audit "project.member.remove"`·`bus "project"` 를 낸다. `setMember` 와 같은 모양이다.
- `src/web/api/core.ts`:
  - `GET /api/projects/:id` 응답에 `members`·`canManageMembers`(=`canManageProject`)를 더한다. 구성원 이름은 `/api/people` 로 이미 로그인한 사람에게 열려 있어 새 노출이 아니다.
  - `DELETE /api/projects/:id/members/:personId` 를 더한다. 권한 줄은 `PUT` 과 글자까지 같게 하고 `// GUARD:orb184-member-remove` 를 붙인다.
- `ui/src/pages/projects.tsx` `ProjectPage` 에 `MembersSection` 을 둔다. 역할 이름은 `labels.ts` 의 `PERSON_ROLE`, 사람 목록은 `useDir().people`. 변경은 `api("PUT", ...)`·`del(...)` + `ActionButton` 패턴이고, 빼기는 `confirm` 을 건다. `canManageMembers` 가 false 면 입력 없이 목록만 보인다.

### 3. 관측 일감 끝내기 (R6·R7)

`TRANSITIONS` 표는 **바꾸지 않는다**. `src/org/work.ts` 의 `transitionWork` 에 한 줄 예외를 둔다.

```ts
const humanCloseIncident = cur.status === "todo" && next === "done" && cur.kind === "incident" && actor.startsWith("person:"); // GUARD:orb184-incident-done
if (!humanCloseIncident && !TRANSITIONS[cur.status].includes(next)) throw new OrbitError("CONFLICT", ...);
```

- 일감 종류별 예외는 처음 들어가는 것이다(표 하나로만 제어하던 패턴에서 **의도적으로 벗어난다**). 표를 바꾸면 모든 종류와 화면 `WORK_NEXT` 가 같이 열리고, `test/org/work.test.ts` 의 표 전수 시험이 다른 뜻이 되기 때문이다.
- `person:` 조건은 "사람이" 를 코드로 지킨다. `observe`·`agent:`·`cli:` 행위자는 못 쓴다.
- 화면: `ui/src/lib/labels.ts` 에 `workNextOf({ status, kind })` 를 더하고 `ui/src/pages/work.tsx` 가 이것을 쓴다. incident·todo 일 때 `done` 을 앞에 넣고 "다시 나면 같은 일감이 열려요" 안내를 붙인다.
- 재오픈은 `src/observe/group.ts:238-240` 에 이미 있다. 코드는 그대로 두고 시험만 더한다.
- `docs/planning/spec-v0.6.md` §5.3 전이 문장(228행)에 예외 한 줄을 덧붙인다(결정3).

### 4. 깨진 ESTOP (R8·R9)

- `src/web/api/heartbeat.ts`: `seenBroken` 은 있으면 boolean(아니면 `BAD_INPUT`). 비교는 이렇게 바꾼다.

```ts
if (now.on) {
  if (now.broken && body.seenBroken !== true) throw new OrbitError("CONFLICT", "..."); // GUARD:orb185-estop-seen
  if (!now.broken && (body.seenBroken === true || now.at !== body.seenAt)) throw new OrbitError("CONFLICT", "...");
}
```

  전체 owner 검사와 `seenAt` 모양 검사는 그대로 앞에 있다.
- `src/heartbeat/estop.ts`: `problem` 의 두 분기를 고정 문구로 바꾼다("ESTOP 파일을 읽지 못해 멈춘 것으로 봐요. owner 가 '다시 돌리기' 로 지우면 풀려요"). `rmSync` 실패 메시지에서도 OS 원문을 뺀다(폴더면 지우지 않고 409, "직접 지워 주세요"). 끌 때 깨져 있었으면 감사에 `{ broken: true }` 를 남긴다. `estopState` 의 `on: true, broken: true` 판정은 건드리지 않는다.
- `ui/src/pages/heartbeat.tsx` `EstopPanel`: `freeze` 가 `{ at, broken }` 을 얼리고 `changed` 가 둘 다 비교한다. 깨진 상태면 본문에 `seenBroken: true` 를 싣고 확인창 문구를 "깨진 ESTOP 파일을 지우면…" 으로 바꾼다.

### 5. '계속 멈춤' 뒤 안내 (R10·R14)

- `src/budget/budget.ts` 에 `keptStopped(app, inc): "reject" | "hold" | null` 을 둔다. 그 사건의 `budget-raise` 카드 최신 판이 `status = 'applied'` 이고 `answer !== 'approve'` 일 때 답을 돌려준다. **접수만 된 답은 치지 않는다**(효력은 적용된 답만). `보류` 를 적용해도 `ensureRaiseCard` 가 새 카드를 내지 않으므로 같은 뿌리로 함께 처리한다.
- 입장 거절(535행)은 `stuck ?? kept ?? "승인 카드로…"` 순서로 고른다. `kept` 문구는 "계속 멈춤으로 정했다 — `stuckTail(b, u, false)`".
- 정책 보기의 `openIncident` 에 `keptStoppedNote: string | null` 을 더한다(`stuckTail(b, u, true)` 를 쓴 공손체 한 문장). `ui/src/pages/budget.tsx` 는 이 값이 있으면 그 문장만 보이고 "카드로 가기" 링크를 뺀다. 카드 기록은 아래 사건 표에 그대로 남는다.
- 405행 알림은 **고치지 않는다**. 이 알림은 사건이 처음 열릴 때(`created`)만 나가서, 답이 적용된 뒤에 다시 나가지 않는다. 시험으로 그 사실을 고정한다.
- `raiseCardText`: 확인 목록의 끝 항목을 지표별로 만든다(`usd` → 가격 모르는 사용량, `tokens` → 사용량을 모르는 run, 그 밖 → 없음). `raiseStaleReason`(600·601행)의 실제 조건과 같게 맞춘 것이다.

### 6. 배포 안내 (R11)

- `src/deploy/jenkins.ts` `config()` catch: `TRANSPORT_IDENTITY_CHANGED`·인증·권한·`RESERVED_PARAMETER` 재던짐은 유지한다. 그다음 `e` 가 `OrbitError` 가 아니거나 메시지가 `TRANSPORT_` 로 시작하면 `fail("JENKINS_UNREACHABLE")`(`// GUARD:orb185-unreachable`), 나머지는 `fail("JOB_CONFIG_UNVERIFIED")` 로 권한 문구 없이 던진다. 리다이렉트가 `JOB_CONFIG_UNVERIFIED` 라는 기존 단언(`test/deploy/transport.test.ts:42`)은 그대로 통과한다.
- `src/deploy/credentials.ts`: `catch` 가 자기 `try` 안의 `CREDENTIALS_MISSING` 까지 삼켜 금고가 비어도 늘 `CREDENTIALS_UNAVAILABLE` 이 된다(31행 — 코드로 확인한 원인). `CREDENTIALS_MISSING` 은 그대로 다시 던진다.
- `src/deploy/card.ts:88` 문구에서 ExtendedRead 를 빼고 "대상 확인을 먼저 해 주세요" 로 바꾼다. 권한이 원인이라는 근거가 없는 자리다. `ui/src/components/deploy.tsx:87` 의 설정 안내는 실제 필요 권한 설명이므로 그대로 둔다.
- 코드 문자열은 서버에 그대로 둔다(`safeReason` 이 `^[A-Z_]{3,60}$` 로 기록·판정에 쓴다, `src/deploy/operations.ts:14`). **화면에서 번역**한다: `ui/src/lib/deploy-text.ts` 에 코드표 + `deployErrorText(message)`(`CODE` 는 표 문장, `CODE: 설명` 은 설명만, 표에 없으면 원문 그대로). 표는 `JENKINS_UNREACHABLE`·`JOB_CONFIG_UNVERIFIED`·`AUTH_REJECTED`·`PERMISSION_DENIED_OR_TOKEN_REVOKED`·`CREDENTIALS_MISSING`·`CREDENTIALS_UNAVAILABLE`·`VAULT_UNAVAILABLE`·`RESERVED_PARAMETER_UNDECLARED`·`TRANSPORT_OUTCOME_UNKNOWN`. 권한을 말하는 문장은 `PERMISSION_DENIED_OR_TOKEN_REVOKED` 뿐이다.
- 번역 지점은 `ui/src/lib/api.ts` `ApiError` 생성자 하나다. 토스트·`ErrorState`·승인 카드 적용 오류가 모두 여기를 지난다. 기록 필드인 `d.reason` 만 `ui/src/components/deploy.tsx:67` 에서 같은 함수로 바꾼다.

### 7. 무인 카드·엔진 배지 (R12·R13)

- `src/approvals/kinds.ts:51`: "격리 실행 장소(docker)를 붙이면 이 허용 없이도 무인 실행이 됩니다. ssh 는 두뇌만 원격이고 검사는 이 PC 라 격리가 아니에요." `test/approvals/provider-notice.test.ts:27` 은 **옛 카드 본문을 일부러 고정한** 자료라 고치지 않는다.
- `src/heartbeat/overview.ts`: 모듈끼리 import 안 하는 규칙에 맞춰 `gates.ts` 처럼 표를 직접 읽는다. `exec_doctor` 의 docker 줄을 읽어 `dockerEngine: boolean | null` 을 각 프로젝트 줄에 더한다(표·줄 없음·오류는 null).
- `ui/src/pages/heartbeat.tsx` `unattendedTone`: `isolated` 이고 `dockerEngine === true` 만 기존 배지. false 면 warn "docker 엔진이 안 돼요 — 격리 장소에서 못 돌아요", null 이면 muted "격리 장소 · docker 엔진 확인 전". 모름을 통과처럼 보이지 않는다.

## 작업 항목

### 레인 `server` (opus)

1. `work.ts` 예외 + 시험 / `spec-v0.6.md` 한 줄 / `observe` 재오픈 시험
2. `projects.ts` 의 `listMembers`·`removeMember`, `core.ts` 라우트와 `GET` 응답·`/api/brains` 응답 필드
3. `estop.ts`·`heartbeat.ts`, `overview.ts` 의 `dockerEngine`
4. `budget.ts`, `kinds.ts`, `jenkins.ts`·`credentials.ts`·`card.ts`
5. 시험: `test/org/work.test.ts`·`test/org/projects.test.ts`·`test/observe/observe.test.ts`·`test/heartbeat/api.test.ts`·`test/budget/budget.test.ts`·`test/deploy/transport.test.ts`·`test/deploy/secrets.test.ts`·`test/approvals/kinds.test.ts` + 새 파일 `test/web/orb184-185-api.test.ts`·`test/delegate/orb184-review-brain.test.ts`. 시험 이름은 `ORB-184 …`·`ORB-185 …`, 거부 시험은 `ORB-184 reject: …`·`ORB-185 reject: …` 로 시작한다(DoD 필터). task 일감 거부 시험은 `person:` 행위자로 부른다 — 그래야 D13 위반 주입이 종류 조건만 잰다.

### 레인 `ui` (sonnet)

1. `create-dialogs.tsx` 리뷰 두뇌 칸, `org.tsx` `AgentBrainEditor`
2. `projects.tsx` `MembersSection`, `types.ts`
3. `labels.ts` `workNextOf`, `work.tsx`
4. `heartbeat.tsx`(`EstopPanel`·`unattendedTone`), `budget.tsx`
5. `deploy-text.ts`, `api.ts`, `deploy.tsx:67`
6. 시험 `test/web/orb184-185-ui.test.ts`(`uat40-minor-ui.test.ts` 의 esbuild + 렌더 방식), `npm --prefix ui run build` 로 `web/` 재빌드

### 레인 경계 — 서버가 내주고 화면이 받는 지점

| 지점 | 서버(`server`) | 화면(`ui`) |
|------|----------------|------------|
| `GET /api/brains` | `reviewProfiles: string[]`, 실패 시 `reviewProfilesError: true` | 만들기·상세 선택지 |
| `PATCH /api/agents/:id` | 기존 그대로 | `{ version, brain, reviewBrain }` 전송 |
| `GET /api/projects/:id` | `members: { personId, name, role }[]`, `canManageMembers: boolean` | `MembersSection` |
| `PUT`·`DELETE /api/projects/:id/members/:personId` | 권한 검사 + 동작 | 추가·역할·빼기 |
| `POST /api/work/:id/transition` | incident·todo→done 허용 | `workNextOf` 가 `done` 표시 |
| `POST /api/heartbeat/estop` | `seenBroken` 받음 | 깨진 상태면 `seenBroken: true` |
| `GET /api/heartbeat` | `projects[].dockerEngine: boolean \| null` | `unattendedTone` |
| 예산 정책 보기 | `openIncident.keptStoppedNote: string \| null` | 안내 대체·링크 숨김 |
| 배포 오류 | 코드 문자열 유지 + `JENKINS_UNREACHABLE` 추가 | `deployErrorText` 표에 등록 |

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 여부 |
|----|-----------|-------------|------|----------------|
| D1 | 서버·시험 타입 검사 통과 | `npm run typecheck && echo TYPECHECK_OK` | `TYPECHECK_OK` | 아니오 |
| D2 | ORB-184 서버 시험(incident 끝내기·재오픈·구성원·approver 답하기·리뷰 두뇌 위임·리뷰 프로필 목록) 통과 | `npx tsx --test --test-reporter=tap --test-name-pattern="ORB-184" test/org/work.test.ts test/org/projects.test.ts test/observe/observe.test.ts test/web/orb184-185-api.test.ts test/delegate/orb184-review-brain.test.ts \| awk '/^# pass /{p=$3} /^# fail /{f=$3} END{print "Tests " (p+0) " passed, " (f+0) " failed"; exit !((p+0)>0 && (f+0)==0)}'` | `Tests [1-9][0-9]* passed, 0 failed` · 14건 이상 | 아니오 |
| D3 | ORB-185 서버 시험(깨진 ESTOP·계속 멈춤 안내·지표별 문구·Jenkins 연결/권한/금고 구분·무인 카드·docker 엔진 값) 통과 | `npx tsx --test --test-reporter=tap --test-name-pattern="ORB-185" test/heartbeat/api.test.ts test/budget/budget.test.ts test/deploy/transport.test.ts test/deploy/secrets.test.ts test/approvals/kinds.test.ts test/web/orb184-185-api.test.ts \| awk '/^# pass /{p=$3} /^# fail /{f=$3} END{print "Tests " (p+0) " passed, " (f+0) " failed"; exit !((p+0)>0 && (f+0)==0)}'` | `Tests [1-9][0-9]* passed, 0 failed` · 13건 이상 | 아니오 |
| D4 | (거부) 틀린 입력·권한이 거절된다 — task 일감 todo→done, 사람 아닌 행위자, viewer 전이, 구성원 권한 없는 PUT·DELETE, 구성원 아닌 approver 답하기, seenBroken 없는 깨진 ESTOP, owner 아닌 풀기, 유효한 ESTOP 에 seenBroken, ESTOP 폴더, 접수만 된 계속 멈춤 | `npx tsx --test --test-reporter=tap --test-name-pattern="ORB-18[45] reject" test/org/work.test.ts test/org/projects.test.ts test/observe/observe.test.ts test/web/orb184-185-api.test.ts test/delegate/orb184-review-brain.test.ts test/heartbeat/api.test.ts test/budget/budget.test.ts test/deploy/transport.test.ts test/deploy/secrets.test.ts test/approvals/kinds.test.ts test/web/orb184-185-api.test.ts \| awk '/^# pass /{p=$3} /^# fail /{f=$3} END{print "Tests " (p+0) " passed, " (f+0) " failed"; exit !((p+0)>0 && (f+0)==0)}'` | `Tests [1-9][0-9]* passed, 0 failed` · 10건 이상 | 아니오 |
| D5 | 화면 시험(리뷰 두뇌 칸·상세 편집 권한·구성원 칸·incident 끝내기 버튼·ESTOP seenBroken·엔진 배지·예산 안내·배포 문구 번역) 통과 | `npx tsx --test --test-reporter=tap --test-name-pattern="ORB-18[45]" test/web/orb184-185-ui.test.ts \| awk '/^# pass /{p=$3} /^# fail /{f=$3} END{print "Tests " (p+0) " passed, " (f+0) " failed"; exit !((p+0)>0 && (f+0)==0)}'` | `Tests [1-9][0-9]* passed, 0 failed` · 9건 이상 | 아니오 |
| D6 | 화면 타입 검사 통과 | `npm --prefix ui run typecheck && echo UI_TYPECHECK_OK` | `UI_TYPECHECK_OK` | 아니오 |
| D7 | web/ 번들이 화면 소스에서 재현된다 | `npm --prefix ui run verify && echo UI_VERIFY_OK` | `UI_VERIFY_OK` | 아니오 |
| D8 | 화면 번들 도장 시험 통과 | `npx tsx --test --test-reporter=tap test/web/ui-bundle.test.ts \| awk '/^# pass /{p=$3} /^# fail /{f=$3} END{print "Tests " (p+0) " passed, " (f+0) " failed"; exit !((p+0)>0 && (f+0)==0)}'` | `Tests [1-9][0-9]* passed, 0 failed` · 1건 이상 | 아니오 |
| D9 | 영향 받는 기존 시험 회귀 없음(org·budget·deploy·approvals·observe·heartbeat api·delegate·authz·리뷰 프로필 입력·uat40 화면·배포 API) | `npx tsx --test --test-reporter=tap test/org/*.test.ts test/budget/*.test.ts test/deploy/*.test.ts test/approvals/*.test.ts test/observe/observe.test.ts test/heartbeat/api.test.ts test/delegate/delegate.test.ts test/delegate/api.test.ts test/web/authz.test.ts test/web/review-profile-input.test.ts test/web/uat40-minor-ui.test.ts test/web/deploy.test.ts test/web/deploy-r2.test.ts \| awk '/^# pass /{p=$3} /^# fail /{f=$3} END{print "Tests " (p+0) " passed, " (f+0) " failed"; exit !((p+0)>0 && (f+0)==0)}'` | `Tests [1-9][0-9]* passed, 0 failed` · 320건 이상 | 아니오 |
| D10 | 연결 실패 문구가 소스·번역표에서 권한을 말하지 않는다 | `node -e "const f=require('fs');const j=f.readFileSync('src/deploy/jenkins.ts','utf8'),c=f.readFileSync('src/deploy/card.ts','utf8'),t=f.readFileSync('ui/src/lib/deploy-text.ts','utf8');const m=t.match(/JENKINS_UNREACHABLE[^\n]*/);if(!m\|\|/권한\|ExtendedRead/.test(m[0])\|\|/ExtendedRead/.test(j)\|\|/ExtendedRead/.test(c)){process.exit(1)}console.log('NO_PERMISSION_WORDING')"` | `NO_PERMISSION_WORDING` | 아니오 |
| D11 | 무인 카드가 ssh 를 격리로 말하지 않는다 | `node -e "const s=require('fs').readFileSync('src/approvals/kinds.ts','utf8');if(/Docker·SSH/.test(s)\|\|!/격리 실행 장소\(docker\)/.test(s)\|\|!/ssh 는[^\n]*격리가 아니/.test(s)){process.exit(1)}console.log('CARD_MATCHES_EXEC_SCREEN')"` | `CARD_MATCHES_EXEC_SCREEN` | 아니오 |
| D12 | 전체 시험 통과 | `npx tsx --test --test-reporter=tap --test-concurrency=4 "test/**/*.test.ts" \| awk '/^# pass /{p=$3} /^# fail /{f=$3} END{print "Tests " (p+0) " passed, " (f+0) " failed"; exit !((p+0)>0 && (f+0)==0)}'` | `Tests [1-9][0-9]* passed, 0 failed` · 2200건 이상 | 아니오 |
| D13 | (위반 주입) incident 조건을 빼면 task 일감 거부 시험이 실패한다 | `grep -q 'GUARD:orb184-incident-done' src/org/work.ts \|\| { echo NO_TOKEN; exit 2; }; cp src/org/work.ts /tmp/orb184-D13.bak && sed -i '/GUARD:orb184-incident-done/s/cur\.kind === "incident"/true/' src/org/work.ts && { cmp -s src/org/work.ts /tmp/orb184-D13.bak && { mv /tmp/orb184-D13.bak src/org/work.ts; echo NO_CHANGE; exit 2; }; npx tsx --test --test-name-pattern="ORB-184 reject" test/org/work.test.ts >/dev/null 2>&1; rc=$?; mv /tmp/orb184-D13.bak src/org/work.ts; [ $rc -ne 0 ] && echo INJECTION_FIRED; }` | `INJECTION_FIRED` | 아니오 |
| D14 | (위반 주입) 깨진 ESTOP 의 seenBroken 검사를 빼면 거부 시험이 실패한다 | `grep -q 'GUARD:orb185-estop-seen' src/web/api/heartbeat.ts \|\| { echo NO_TOKEN; exit 2; }; cp src/web/api/heartbeat.ts /tmp/orb184-D14.bak && sed -i '/GUARD:orb185-estop-seen/s/body\.seenBroken !== true/false/' src/web/api/heartbeat.ts && { cmp -s src/web/api/heartbeat.ts /tmp/orb184-D14.bak && { mv /tmp/orb184-D14.bak src/web/api/heartbeat.ts; echo NO_CHANGE; exit 2; }; npx tsx --test --test-name-pattern="ORB-185 reject" test/heartbeat/api.test.ts >/dev/null 2>&1; rc=$?; mv /tmp/orb184-D14.bak src/web/api/heartbeat.ts; [ $rc -ne 0 ] && echo INJECTION_FIRED; }` | `INJECTION_FIRED` | 아니오 |
| D15 | (위반 주입) 구성원 빼기의 권한 검사를 빼면 거부 시험이 실패한다 | `grep -q 'GUARD:orb184-member-remove' src/web/api/core.ts \|\| { echo NO_TOKEN; exit 2; }; cp src/web/api/core.ts /tmp/orb184-D15.bak && sed -i '/GUARD:orb184-member-remove/s/!canManageProject(app, person\.id, params\.id as string)/false/' src/web/api/core.ts && { cmp -s src/web/api/core.ts /tmp/orb184-D15.bak && { mv /tmp/orb184-D15.bak src/web/api/core.ts; echo NO_CHANGE; exit 2; }; npx tsx --test --test-name-pattern="ORB-184 reject" test/web/orb184-185-api.test.ts >/dev/null 2>&1; rc=$?; mv /tmp/orb184-D15.bak src/web/api/core.ts; [ $rc -ne 0 ] && echo INJECTION_FIRED; }` | `INJECTION_FIRED` | 아니오 |
| D16 | 실제 빌드 화면만으로 재측정: 리뷰 두뇌를 고른 에이전트 위임에 리뷰 id 가 남고 게이트가 NO_REVIEW 로 막지 않음(F-04·F-05), 두뇌 변경(Z-02), approver 를 구성원으로 넣어 프로젝트 결정에 답함(I-06·Z-01), 행동 succeeded 뒤 관측 일감을 끝으로 옮기고 재발 시 같은 일감이 열림(Z-01) | — | 사람이 화면에서 확인 | 예 |
| D17 | 실제 빌드 화면으로 재측정: 깨진·빈 ESTOP 을 다시 돌리기로 풀고 파서 원문이 없음(E-19), 계속 멈춤 적용 뒤 정책 카드·위임 기록의 안내(E-28), Jenkins 연결 실패·금고 빈 상태의 문구(H-09), 무인 카드·실행 장소 화면 문구 일치 | — | 사람이 화면에서 확인 | 예 |

## 리스크

| 되돌리기 비싼 결정 | 왜 비싼가 | 완화 |
|--------------------|-----------|------|
| 상태 머신에 종류별 예외(`todo→done`) | 일감 상태는 위임·SLA·목표 진척이 읽는다. 전이가 넓어지면 "검토 없이 끝남" 이 생긴다 | `incident`·`todo`·`person:` 세 조건을 다 만족할 때만, `TRANSITIONS` 표는 그대로. 위반 주입 D13 |
| 깨진 ESTOP 풀기 | 안전 정지를 푸는 길이 늘어난다 | 전체 owner + `seenBroken` 필수, 유효한 ESTOP 에는 `seenBroken` 을 거절, 풀기 전까지 판정은 fail-closed, 폴더는 안 지움, 감사에 `broken` 기록. 위반 주입 D14 |
| 구성원 삭제 API 신설 | 권한 경계가 넓어진다 | `PUT` 과 같은 `canManageProject` 검사, 거부 시험, 위반 주입 D15 |
| `ApiError` 에서 일괄 번역 | 모든 화면의 오류 문구를 지나는 길이다 | 표에 있는 코드만 바꾸고 나머지는 원문 그대로. `code` 필드는 안 건드린다 |
| `reject`/`hold` 를 같은 "카드 끝남" 으로 처리 | 결정5 는 '계속 멈춤' 만 말한다 | 적용된 답일 때만 동작하고 문구는 답별로 나눈다. 뜻이 달라지면 조건 한 줄로 되돌린다 |
| `/api/brains` 에 리뷰 프로필 이름 추가 | 응답에 새 정보가 나간다 | 이름만 주고 argv·env·경로는 주지 않는다. 시험으로 고정 |
| `web/` 번들 재빌드 | 도장이 무시된 잡파일까지 해시해 다른 PC 에서 어긋날 수 있다 | `npm --prefix ui run verify` 로 재현 확인(D7), 빌드 전 `git status --ignored ui` 로 잡파일 확인 |
| 두 이슈·넓은 범위를 한 브랜치에 | 리뷰가 넓어지고 부분 되돌리기가 어렵다 | 레인을 파일 소유로 가르고, 커밋을 항목별로 나눈다 |
| 결정 1~7 이 모두 `(unattended)` 표시 | 사람이 직접 답하지 않은 자동 확정이다 | 뒤집지 않고 그대로 따른다. 계획 승인 때 사용자가 볼 수 있게 이 줄을 남긴다 |

- `docs/planning/decisions.md` 는 건드리지 않는다. `spec-v0.6.md` 한 줄은 결정3 이 지시한 것이다.
- 비밀 규칙: 새 문구·응답에 토큰·금고 값·OS 경로를 넣지 않는다. `credentials()` 는 코드만 던지고 값은 싣지 않는다.

## 시험 이름 규칙(레인 공통)

모든 레인의 시험 이름은 `ORB-184` 또는 `ORB-185` 로 시작하고, 거부 시험은 그 뒤에 `reject:` 를 붙인다(`test/web/orb184-185-ui.test.ts` 포함 — D2·D3·D4·D5 프로브가 이 이름으로 고른다).
