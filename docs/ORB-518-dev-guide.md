# ORB-518 · ORB-519 개발 가이드 (계획 초안)

> 묶음 branch `feat/ORB-518-519`. 두 이슈 모두 ORB-508 묶음에서 "범위 줄임"으로 넘어온 것이다(`docs/ORB-508-dev-guide.md` 175~179줄).
> 설계 원칙 하나: **화면은 서버 사실을 짐작하지 않는다.** 리뷰 d1~d4(`D:/orbit-uat49/work/fix/review-508-d1.md`~`d4.md`)가 깬 화면 짐작안을 서버 판정으로 바꾼다.
> 이 문서의 줄 번호는 main `eb9f408` 기준이다. 모르는 것은 "모름"이라고 적었다.

## 요구

ORB-518 (홈 막힘의 풀린 연결 확인 실패)
- R1 연결 확인(probe) 실패 뒤 **지금 연결 세대**에서 그 실패보다 늦게 끝까지(읽기 단계까지) 성공한 연결 확인이 있으면, 그 실패 run 경보가 홈 「막힘·확인 필요」와 사이드바 「홈」 수에서 함께 빠진다.
- R2 연결 세대가 바뀌면 그 전 세대의 확인 성공은 근거가 아니다. 세대가 바뀌는 길: SSH 대상(주소 · 포트 · 별칭 · 사용자 · 인증 방식 · 키 파일 경로) · sudo · ssh 실행 파일 · 로그 대상 변경, 금고 비밀(비밀번호 · 키 본문 · 암호 문구 등) 넣기 · 지우기, 서버 지문 확정(`trustHost`). 바뀐 뒤에는 새 세대의 확인 성공 전까지 실패가 남는다.
- R3 fail-closed: 정기 읽기 · 사람이 누른 지금 읽기 · 첫 읽기(finish-setup) 성공, 읽기 단계를 건너뛴 연결 시험(`read: false`) 성공만으로는 빠지지 않는다.
- R4 모르면 남긴다: 소스가 지워졌거나 못 읽음, SSH 소스가 아님, 저장 지문 없음, 받아 둔 다른 지문(`pendingHost`)이 있음, 세대를 남기지 않은 옛 run.
- R5 세대 · 지문 대기가 바뀌면 열린 홈 · 사이드바가 `/api/attention` 을 다시 읽는다. 정기 읽기마다 다시 읽지는 않는다(#433 그대로).

ORB-519 (시작 카드 제목의 자리표 원문)
- R6 서버가 시작(위임) 카드에 **표시용 이슈 제목 구간**(카드 제목 안의 시작 위치 + 그 글자)을 따로 싣는다. viewHash 입력과 제목 원문은 바꾸지 않는다(열린 카드가 밀려나지 않고, 거절한 카드를 다시 조르지 않는다).
- R7 화면은 그 값이 있고 받은 제목의 그 구간이 실린 글자와 **글자까지 같을 때만** 그 구간 안의 연속 자리표를 접는다. 승인 목록 · 승인 상세 · 홈 · 이슈 상세 · 대화 결과(+ ⌘K 카드 목록)가 같은 함수를 지난다.
- R8 프로젝트 · 에이전트 이름 안의 글자는 바뀌지 않는다. 조사 붙임(「모델에게」)은 지금처럼 한다(d4 MINOR).
- R9 값이 없는 옛 카드와 구간이 맞지 않는 제목은 원문 그대로(지금 `cardTitleText`). 접어 보인 카드는 「카드 원문 보기」에 원문을 둔다.

공통
- R10 화면 소스를 고친 커밋에 다시 빌드한 `web/` 을 같이 넣는다(루트 CLAUDE.md Git Conventions).

## 범위 밖
- 홈 「확인이 필요한 알림」 칸의 `observe.unreadable` 알림. 「연결 확인」 버튼 길(`POST …/connect`, `ui/src/pages/observe.tsx:634-639`)이 실패하면 `unreadable()` 이 이 알림도 낸다(`src/observe/index.ts:60`). 이 알림은 사이드바 「홈」 수에 들지 않고(`ui/src/lib/empty.ts:120-121` 가 `notificationId` 줄을 뺀다) 읽음으로 닫는 지금 규칙(`src/web/attention.ts:236-259`)을 따른다. 알림 하나가 어느 run 에서 났는지 알림에 남지 않아(dedupeKey 는 소스 · 글 해시 · `lastReadAt`) 서버가 같은 근거로 판정할 수 없다. **갈림길**: 이것까지 빼려면 알림에 run id 를 싣는 별도 이슈가 필요하다(권장: 이번엔 범위 밖).
- 정기 읽기 실패(`operation: "read"`)를 연결 확인 성공으로 빼는 것. 이슈 글이 "연결 확인 실패"만 말한다.
- CloudWatch · CLI 틀 소스. 세대를 정할 연결 편집 길이 다르다(SSH 만 `configureSsh`).
- 같은 경로의 키 파일 본문을 디스크에서 바꾸거나, 금고 값을 Orbit 밖에서 바꾸는 것 - Orbit 이 알 수 없다(모름, 아래 리스크).
- 승인 알림 제목(`approval.new` 의 `승인 카드: <제목>`, `ui/src/lib/labels.ts:203`) 접기 - 알림에 구간 값이 없다.
- `start-card.ts:207-208` 의 거절 비교가 다듬기 전 제목으로 해시를 만드는 기존 차이(잘린 끝 공백일 때만). 이번 변경이 그 입력을 바꾸지 않는다.
- 24시간 창, run 기록 자체, 판정 기본값 HOLD.

## "소스 다시 붙이기" - 모름
- 코드에 이 이름의 길이 없다(`src/observe`·`src/web/api/observe.ts` grep). 두 가지로 읽고 둘 다 막는다.
  - 소스를 지우고 다시 만들기: 새 id 가 된다. 옛 실패 run 의 `sourceId` 는 없는 소스라 `getSource` 가 던지고(`store.ts:47-50`) 판정은 "남김"이다(R4).
  - 연결 마법사로 다시 시작(`setupPending` 소스의 설정 고치기): `configureSsh` 의 연결 변경이라 저장 때 세대가 오른다(아래 B2).
- 서비스(저장소) 붙이기 `setSourceService`(`store.ts:330-354`)는 연결이 아니라 세대를 올리지 않는다.

## 설계 - ORB-518

### 왜 화면이 아니라 서버인가 (d1~d3)
- 화면이 소스 칸(`status` · `lastReadAt` · `lastProbeAt`)으로 "풀렸다"를 짐작하면 칸을 지우는 길을 하나씩 빠뜨린다: 대상 변경(d1), 키 교체(d2), 지문 확정 `trustHost` 가 옛 `lastProbeAt` 을 남김(d3). 비밀 넣기 · 지우기(`store.ts:254-287`)는 소스 data 를 아예 바꾸지 않는다.
- 그래서 "칸을 지운다" 대신 **세대 번호를 올리고, 근거 run 에 세대를 찍어 지금 세대와 비교**한다. 세대는 부르는 길이 올리는 것이 아니라 **`saveSource` 가 저장할 때 스스로** 올린다(B2). 연결 · 지문을 바꾸는 새 길이 생겨도 `saveSource` 를 지나면 올라간다. 손으로 올리는 곳은 소스 data 밖을 바꾸는 금고 쓰기 둘뿐이다(B1).

### A. 판정 규칙 (한 줄)
실패 run F 를 뺀다 ⇔ F 가 SSH 연결 확인 실패이고, 그 소스가 지금 있고 SSH 이며 `hostKey` 있음 · `pendingHost` 없음이고, **같은 소스 · `probeRead: true` · `connGen` = 소스의 지금 `connGen`** 인 성공 run S 가 있고 `S.startedAt > F.endedAt` 이다. F 의 세대는 묻지 않는다(키를 고친 뒤 확인 성공이 옛 실패를 푸는 것이 이 이슈의 본 흐름이다).
- F 의 모양: `status === "failed"`, `refs.observe === true`, `refs.operation === "probe"`, `refs.sourceId` 문자열, `refs.connection === "ssh"`. 이 refs 는 지금 `index.ts:163` 이 찍는다.
- 시각 비교는 ISO 문자열 `>`(같으면 아니다 - fail-closed). 소스마다 `busy_run` 잠금(`index.ts:156-157`)이 읽기를 줄 세우므로 실제로 같은 시각은 시험의 멈춘 시계뿐이다. 시험은 시계를 옮긴다.

### B. 연결 세대 `connGen`
- B1 `Source.connGen?: number`(`src/observe/types.ts:29-60` data JSON 칸, DB 이관 없음 · 없으면 0). `addSource` 의 INSERT(`store.ts:167-172`)는 0. 손으로 올리는 곳은 금고 쓰기 둘뿐이다:
  - `setSourceSecret` · `clearSourceSecret`: 금고에 쓰기 **전에** 최신 소스를 읽어 +1 하고 `saveSource` 한다(`store.ts:267` · `281` 앞). 금고는 소스 data 밖이라 `saveSource` 가 알 수 없다. 쓰기가 실패하면 세대만 오른다(근거를 더 지우는 쪽).
- B2 `saveSource`(`store.ts:56-59`)가 저장 전 그 줄의 `connGen` · `connection` · `hostKey.key` · `pendingHost.fingerprint` 를 읽고:
  - 저장된 `connection`(JSON 그대로) 또는 `hostKey.key` 가 들어온 값과 다르면 `connGen = max(들어온, 저장된) + 1`. 이것으로 `configureSsh` 의 연결 변경(대상 · 사용자 · 인증 · 키 경로 · sudo · sshPath · log 가 다 connection 안, `store.ts:372,384,432`)과 `trustHost`(`transport.ts:437-443`, 다른 열쇠를 믿을 때만 - 같은 열쇠를 다시 확정하면 신원이 그대로라 안 오른다)가 저절로 올라간다. 수치 설정 · 서비스 칸만 바꾸면 안 오른다.
  - 그렇지 않은데 들어온 `connGen` 이 저장된 것보다 작으면(앞서 잡은 사본이 덮어쓰는 경우) `저장된 값 + 1`. 되돌아간 다른 칸이 옛 근거를 살리지 못한다.
  - `connGen` · `hostKey.key` · `pendingHost.fingerprint` 가운데 하나라도 바뀌면 `observe` 에 더해 새 주제 `observe.connection` 을 낸다(R5, 아래 D). `pendingHost` 만 바뀌면 세대는 그대로(A 의 `pendingHost` 없음 조건이 막는다).
- B2 의 올림 표(`src` 전체 grep: `secretRef(` · `vault.set(` · `vault.delete(` · `saveSource(` · `UPDATE observe_sources` · `INSERT INTO observe_sources`):

| 자리 | 바꾸는 것 | 세대 |
|---|---|---|
| `store.ts:57` `saveSource` | data 전체 | 저절로(B2) |
| `store.ts:172` `addSource` INSERT | 새 소스 | 0 |
| `store.ts:267` · `281` 금고 넣기 · 지우기 | data 밖 비밀(비밀번호 · 키 본문 · 암호 문구 · AWS 키) | 손으로 +1(B1) |
| `store.ts:301` 소스 지울 때 금고 지우기 | 소스가 사라짐 | 해당 없음 - 소스 없음은 남김(R4) |
| `store.ts:269` · `283` `password_ref` | 비밀번호 있음 표지 | 안 올림 - 같은 함수가 B1 로 이미 올림 |
| `index.ts:165` · `424`, `template-verify.ts:28` · `78` `busy_run` | 읽는 중 표지 | 안 올림 - 연결 아님 |
| `index.ts:462` `tick_error` | 틱 오류 표지 | 안 올림 - 연결 아님 |
| `saveSource` 를 부르는 `store.ts:432`(configureSsh) · `transport.ts:433` · `449`(trustHost) · `probe.ts:140` 경유 confirmHost | connection · hostKey | 저절로 +1 |
| `saveSource` 를 부르는 `index.ts:59,185,334,363,416,448` · `probe.ts:129,133,138,143` · `transport.ts:435` · `store.ts:340` · `template-verify.ts:75` | 상태 · 커서 · 수치 · 서비스 · pendingHost · CLI 근거 | 안 올림(connection · hostKey 가 같음). pendingHost 가 바뀌면 주제만 |
| `src/deploy/credentials.ts` · `src/tracker/secrets.ts` 의 `secretRef` | 다른 모듈 자기 금고 | 관계없음 |
| `src/cli/observe.ts:27-29,78-79` | 같은 store · transport 함수를 부름 | 위와 같음 |
| `src/web/api/core.ts:269` · `exec.ts:51` · `observe-templates.ts:34-43` · `budget/ledger.ts:153-155` | 읽기만 | 해당 없음 |
- B3 run 이 갖는 세대(리뷰 지적: 시작에 찍으면 probe 안 `confirmHost` 에서 어긋나고, 끝에 찍으면 읽는 중 비밀 교체가 새 세대로 둔갑한다 - `withSourceSecrets` 는 소스별 비밀 줄일 뿐 `readSource` 와 줄을 서지 않는다, `secrets.ts:36-42`):
  - 시작: `readSource` 의 run 시작(`index.ts:163`) refs 에 `connGen: s.connGen ?? 0` 을 찍고, 이 probe 가 기대하는 세대 `expectedGen` 으로 쥔다.
  - probe 자신이 지문을 확정하면(`probe.ts:140`, B2 가 저절로 +1) `SshProbe` 에 둔 `expectedGen` 을 `confirmHost` 가 돌려준 소스의 `connGen` 으로 바꾼다. 남이 바꾼 세대는 받아들이지 않는다.
  - 끝: 성공으로 끝낼 때 최신 소스의 `connGen === expectedGen` 일 때만 `endRun` refs 에 `{ connGen: expectedGen, probeRead: true }` 를 싣는다(`endRun` 은 refs 를 합친다, `runs.ts:204`). 다르면 `probeRead` 를 싣지 않는다 - 그 성공은 근거가 아니다.
  - 근거가 되는 성공은 지금 `lastProbeAt` 을 찍는 성공과 같다: 단계 probe 는 `sshProbe.read && !terminal`(`index.ts:183-188`), 단계 없는 probe 는 `probe === true` 인 끝까지 읽은 성공(`index.ts:312-315,368`). `read: false` 단계 probe 는 읽기 단계를 건너뛰어도(`probe.ts:158`) run 이 succeeded 로 끝나므로 반드시 뺀다(R3).

### C. 서버 판정 자리
- 새 파일 `src/observe/probe-evidence.ts`:
  - 순수 함수 `probeFailureCleared(failure, source, success)` - 위 A 를 그대로. 세대 비교 줄에 `// GUARD:orb518-gen`, 읽기 확인 줄에 `// GUARD:orb518-read` 표지(DoD 위반 주입용).
  - 세대 · 읽기 확인은 이 순수 함수에서만 한다(쿼리가 미리 거르면 위반 주입이 걸리지 않는다). 두 표지 줄은 글자 그대로 이 꼴로 쓴다(plan.json D3 · D4 가 이 글자를 찾는다):
    ```ts
    const proves = (s: Run): boolean =>
      s.refs.probeRead === true && // GUARD:orb518-read
      s.refs.connGen === gen && // GUARD:orb518-gen
      s.startedAt > failedAt;
    ```
  - DB 감싸개 `probeFailureResolver(app)` - 소스 id 마다 `getSource`(던지면 null) 와 그 소스의 성공 probe run 들을 한 번만 읽어 기억한다(attention 한 번 조립 동안만). 쿼리는 색인 `runs_project(project_id, started_at)`(`runs.ts:57`)을 타게 `project_id = ? AND started_at > ? AND kind = 'manual' AND status = 'succeeded'` 에 `json_extract(refs, …)` 로 `operation = 'probe'` · `sourceId` 만 거른다(실패 시각 뒤 24시간 안의 사람 probe 몇 개뿐). probeRead · connGen 은 위 `proves` 가 본다.
- `src/web/attention.ts:344-356` run 경보 고리에서 `if (cleared(r)) continue;` 로 그 실패만 넣지 않는다. 다른 실패 · 보류 run, 예산 보류 줄, 알림 줄은 그대로.
- import 방향: `web/attention.ts` → `observe/probe-evidence.ts`. web 은 뼈대라 기능 모듈 사이 import 금지(architecture.md 135줄)에 걸리지 않는다. 선례 `src/web/changes.ts:4`(observe/transport 를 부름).

### D. 열린 화면 다시 읽기 (d3 MAJOR 둘째)
- 지금 `ATTENTION_QUIET_TOPICS` 에 `observe` 가 있어(`ui/src/lib/store.ts:110-112`) 연결 설정 · 지문 · 비밀 변경이 내는 `observe` 만으로는 홈 · 사이드바가 다시 읽지 않는다. `observe` 를 그냥 빼면 정기 읽기마다(`saveSource` 가 늘 `observe` 를 냄) attention 을 다시 계산해 #433 이 되돌아간다.
- 그래서 B2 가 세대 · 저장 지문 · 받아 둔 지문이 바뀔 때만 `observe.connection` 을 더 낸다(`core/bus.ts` TOPIC 모양 `^[a-z][a-z0-9._-]{0,39}$` 에 맞음). 조용한 목록에 없는 주제는 읽는다(`ui/src/lib/store.ts:103-108` 규칙). 화면 코드 변경은 없고, 주석의 "attention 이 읽는 것" 목록에 `관측 연결 세대 → observe.connection` 한 줄을 더한다.
- 확인 성공은 `endRun` 이 `run` 을 내므로(`runs.ts:209`) 이미 다시 읽는다.
- 배포 대상 목록도 이 주제에 다시 읽는다(`DEPLOY_QUIET_TOPICS` 에 없음). 배포는 SSH 터널의 서버 정체를 observe 에서 쓰므로 맞는 동작이다(`ui/src/lib/store.ts:85-91` 주석).

## 설계 - ORB-519

### 지시서와 다른 점 (갈림길, 근거)
- 지시서는 "표시용 이슈 제목을 **payload** 에 따로 싣고 viewHash 는 그대로"라고 했다. 지금 코드에서는 둘이 함께 될 수 없다. `approvalViewHash` 가 payload 를 통째로 넣는다(`approvals.ts:149-151,193`).
  - payload 에 칸을 더하면 같은 이슈의 다음 발급이 다른 viewHash 가 되어 열린 카드를 `superseded`(`view-changed`)로 밀어낸다(`approvals.ts:200-203`).
  - 거절 · 보류한 카드 비교 `last.view_hash === approvalViewHash(input)`(`start-card.ts:207-208`)가 어긋나 다시 조른다.
  - 진단 뒤 알림 dedupeKey 입력(`start-card.ts:215`)도 바뀐다.
- **권장안 A**: approvals 표에 해시 밖 칸 `display` 를 덧붙인다(마이그레이션은 덧붙이기만, `src/CLAUDE.md` 66줄). `issueApproval` 이 받되 viewHash 입력에 넣지 않는다.
- 대안 B: payload 안에 두고 `approvalViewHash` 가 그 열쇠만 빼고 해시. 옛 카드 해시는 같지만, 모든 카드 종류가 쓰는 해시 함수를 고치고 "효과 입력"에 화면 값이 섞인다. 권장하지 않는다.

### E. 서버 (권장안 A)
- E1 `src/approvals/approvals.ts`
  - 마이그레이션 목록(`approvals.ts:105-115`) 끝에 `ALTER TABLE approvals ADD COLUMN display TEXT` 한 단계를 덧붙인다.
  - `Approval.display: { issue: { start: number; text: string } } | null`. `toApproval`(`:119-145`)은 모양이 다르면 null.
  - `IssueInput.display?`. `issueApproval` 은 다듬은 `title`(`:187`, `text()` 는 앞뒤를 다듬는다 `errors.ts:32`)에서 `title.slice(start, start + text.length) === text` 이고 `text.length > 0` 일 때만 저장, 아니면 null(fail-closed). viewHash 계산(`:193`)은 손대지 않는다. INSERT(`:211-213`)에 칸 하나.
  - 같은 viewHash 의 열린 카드는 지금처럼 그대로 돌려준다(`:200-201`) - 옛 카드는 `display` 가 비어 원문(R9).
- E2 `src/delegate/start-card.ts:183-185` 제목을 만든 뒤:
  - `head = clean(\`${project.name}: '\`, 200)` - 제목 앞부분을 같은 `clean` 으로 만든다(d3 의 「고객  서울」 두 칸이 한 칸이 되는 것까지 같다, `delegate.ts:53-58`).
  - `shown = title.trimEnd()` - 저장될 글(`text()` 다듬기, d2 MINOR 의 잘린 끝 공백).
  - `shown.startsWith(head)` 이고 `seg = shown.slice(head.length, head.length + workTitle.length)` 가 비지 않고 `workTitle.startsWith(seg)` 이면 `display = { issue: { start: head.length, text: seg } }`, 아니면 없음. 200자에서 이슈 안이 잘려도 앞부분 구간이 맞으면 싣는다.
  - `issueApproval(app, { ...input, display, quiet })` - `input`(viewHash · 거절 비교 · 진단 알림 해시 입력)에는 넣지 않는다.
- E3 `src/web/attention.ts:332-333` 승인 카드 줄(열림 · 답함)에 `titleIssue` 를 싣는다. `AttentionItem` 에 칸 하나. 제목을 복사한 글이라 **제목과 같은 `mask` 를 `text` 에도 건다**: `a.display ? { start: a.display.issue.start, text: mask(a.display.issue.text) } : undefined`(이슈 제목 · 승인 제목은 가림 없이 내보내지 않는다, `src/CLAUDE.md` 54줄 #413). 열린 카드는 `openCard` 가 `title` · `why` 만 가리므로(`:271-272`) `titleIssue` 도 거기서 가린다. 가림이 구간 글자를 바꾸면 화면 대조가 실패해 원문이 된다(안전한 쪽). `attention-times.ts:30-35` 는 줄을 제자리에서 `at` 만 고쳐 새 칸을 떨구지 않는다.
- 다른 응답의 가림: `/api/approvals` · `/api/approvals/:id` · `startCards` 는 읽을 때 제목을 다시 가리지 않는다(서버 공통 가림 없음, `server.ts:27-30` 은 진단 글만). 시작 카드 제목은 발급 때 `maskOrbitAuth` 를 지난 이슈 제목으로 만들고(`start-card.ts:183-185`) `display.issue.text` 도 그 글에서 잘라 내므로 제목과 같은 가림을 이미 지났다. 이 응답들에 읽을 때 가림을 새로 더하지는 않는다(제목과 같은 대우).
- API 는 `Approval` 을 펼쳐 보낸다(`/api/approvals` `core.ts:437`, `/api/approvals/:id` `core.ts:440-441`, 이슈 상세 · 대화 결과 `startCards` `delegate.ts:57`) - 새 길 없음.

### F. 화면
- F1 `ui/src/lib/card-text.ts` 에 순수 함수 `startCardTitleText(title, issue)`:
  - `issue` 가 없거나 `title.slice(issue.start, issue.start + issue.text.length) !== issue.text` 면 `cardTitleText(title)`(`labels.ts:193-199`, 지금 원문 표시). 이 줄은 글자 그대로 이 꼴로 쓴다(plan.json D8 이 찾는다):
    ```ts
    if (!issue || title.slice(issue.start, issue.start + issue.text.length) !== issue.text) return cardTitleText(title); // GUARD:orb519-verify
    ```
  - 맞으면 그 구간만 `collapseWorkTitle(issue.text)`(`work-title.ts:4-6`, `모니터링:`·`관측:` 로 시작하는 이슈만 접음)로 바꾸고 앞뒤 글은 글자 그대로 붙인 뒤 `cardTitleText` 로 조사만 붙인다(R8, d4 MINOR).
  - 편의 `cardTitleView(a: { title; display? })`.
- F2 `rewrittenTitle`(`card-text.ts:199-201`)이 카드를 받아 `cardTitleView(a) !== a.title` 이면 원문을 돌려준다 - 「카드 원문 보기」(`components/card-body.tsx:27`).
- F3 부르는 자리(지금 모두 `cardTitleText(…title)`):
  - 승인 목록 · 상세 `pages/approvals.tsx:65,95,156`
  - 홈 `pages/home.tsx:87`(`i.titleIssue`)
  - 이슈 상세 `pages/work.tsx:628`(타입 `:313` 에 `display` 칸)
  - 대화 결과 `components/work-chat.tsx:128`
  - ⌘K `components/command-palette.tsx:137`(이슈 다섯 자리 밖이지만 같은 카드 목록이라 같은 표시로 맞춤)
  - 알림 제목 `labels.ts:203` 은 범위 밖(값 없음).
- F4 화면 타입(`ui/src/lib/types.ts` 의 Approval · AttentionItem 사본)에 칸을 더한다. 위치는 레인이 grep 으로 확인(모름).

## 작업 항목
| # | 이슈 | 파일 | 할 일 |
|---|---|---|---|
| W1 | 518 | `src/observe/types.ts` | `connGen?: number` |
| W2 | 518 | `src/observe/store.ts` | B1 비밀 넣기/지우기 세대 올림, B2 saveSource 저절로 올림(connection · hostKey.key) · 되돌림 감시 · `observe.connection`, addSource 0 |
| W3 | 518 | `src/observe/transport.ts` | 변경 없음 예상 - `trustHost` 는 B2 가 저절로 올린다. D1 로 확인만 |
| W4 | 518 | `src/observe/probe.ts` · `src/observe/index.ts` | B3 시작 세대 · probe 자신의 확정 · 끝 세대 확인 · `probeRead` |
| W5 | 518 | `src/observe/probe-evidence.ts`(새) | C 순수 판정 + DB 감싸개 |
| W6 | 518 | `src/web/attention.ts` | C run 경보 고리 + E3 `titleIssue`(파일을 한 레인이 가진다) |
| W7 | 518 | `ui/src/lib/store.ts` | 주석 한 줄(코드 변경 없음) |
| W8 | 518 | `test/observe/orb518-probe-evidence.test.ts`(새) · `test/web/orb518-attention-probe.test.ts`(새) · `test/web/orb433-attention-quiet.test.ts` | DoD D1~D5. orb433 은 LOUD 에 `observe.connection` 을 더하고 `src/observe/store.ts` 가 그 주제를 내는지 단언(강하게만) |
| W9 | 519 | `src/approvals/approvals.ts` | E1 |
| W10 | 519 | `src/delegate/start-card.ts` | E2 |
| W11 | 519 | `ui/src/lib/card-text.ts` · `ui/src/lib/types.ts`(모름: 타입 위치) | F1 · F2 · F4 |
| W12 | 519 | `pages/approvals.tsx` · `pages/home.tsx` · `pages/work.tsx` · `components/work-chat.tsx` · `components/command-palette.tsx` · `components/card-body.tsx` | F3 |
| W13 | 519 | `test/delegate/orb519-start-title.test.ts`(새) · `test/web/orb519-card-title.test.ts`(새) · `test/web/orb509-title.test.ts` | DoD D6~D9. orb509-title 의 「R9 범위」 시험(26~35줄, `cardTitleText(c.title)` 소스 모양)은 새 함수를 쓰는 자리 단언 + 같은 `named` 예의 **정확한 기대 글**로 바꾼다(더 강하게) |
| W14 | 공통 | `web/` | 합친 뒤 `npm --prefix ui run build` |

- `test/web/orb509-raw-words.test.ts` 「R5 범위」(13~23줄)는 그대로 둔다. "화면은 소스 칸으로 짐작하지 않는다"는 이번 설계에서도 참이고, 판정은 서버로 간다.

## DoD
| ID | 무엇 (요구) | 프로브 | 기대 | 사람 |
|---|---|---|---|---|
| D1 | (R2, R3, R5) 세대 올림 · 되돌림 감시 · 주제 · probe 세대 찍기 | `npx tsx --test --test-reporter=tap --test-concurrency=1 test/observe/orb518-probe-evidence.test.ts` | `# fail 0`, min_tests 10 | 아니오 |
| D2 | (R1, R3, R4) attention 판정 | `… test/web/orb518-attention-probe.test.ts` | `# fail 0`, min_tests 10 | 아니오 |
| D3 | (R2) 위반 주입 - `GUARD:orb518-gen` 비교를 `true` 로 바꾸면 D2 빨강 | 아래 plan.json | `INJECTION_FIRED` | 아니오 |
| D4 | (R3) 위반 주입 - `GUARD:orb518-read` 를 `true` 로 바꾸면 D2 빨강 | 아래 plan.json | `INJECTION_FIRED` | 아니오 |
| D5 | (R5) 다시 읽기 신호 + #433 회귀 - 지금 시험은 5개라 main 에서도 초록이다. 새 시험 「#518 observe.connection 은 조용하지 않고 src/observe/store.ts 가 낸다」(LOUD 에 `observe.connection`, store.ts 의 `emit("observe.connection"` 단언, 훅 하네스에서 그 묶음에 attention 을 다시 읽음)을 더해 6개 | `… test/web/orb433-attention-quiet.test.ts` | `# fail 0`, min_tests 6 | 아니오 |
| D6 | (R6, R8, R9) 서버 표시 구간 · viewHash 그대로 · 열린 카드 안 밀림 · 거절 안 조름 | `… test/delegate/orb519-start-title.test.ts` | `# fail 0`, min_tests 8 | 아니오 |
| D7 | (R7, R8, R9) 화면 접기 함수 · 여섯 자리 · 원문 보기 | `… test/web/orb519-card-title.test.ts test/web/orb509-title.test.ts` | `# fail 0`, min_tests 9 | 아니오 |
| D8 | (R7) 위반 주입 - `GUARD:orb519-verify` 대조를 `false` 로 바꾸면 D7 빨강 | 아래 plan.json | `INJECTION_FIRED` | 아니오 |
| D9 | 타입 검사 | `npm run typecheck` | `TYPECHECK_OK` | 아니오 |
| D10 | (R10) web 다시 빌드 재현 | `… test/web/ui-bundle.test.ts` | `# fail 0`, min_tests 1 | 아니오 |
| D11 | 말 규칙(긴 줄표 · 말투 · 용어) | `… test/web/orb340-terms.test.ts test/web/orb432-voice.test.ts test/web/orb432-long-dash.test.ts` | `# fail 0`, min_tests 3 | 아니오 |
| D12 | (R1, R2, R5) 실제 데몬: 실패 → 같은 연결로 확인 성공 → 열린 홈 · 사이드바에서 빠짐 / 키 바꾸기 · 지문 확정 뒤 열린 화면에 다시 나타남 / 정기 읽기 성공으로는 안 빠짐 | 사람이 화면에서 | 각 단계 캡처 | 예 |
| D13 | (R7, R9) 모니터링 이슈 시작 카드 다섯 자리 + ⌘K 접힘, 옛 카드 원문, 「카드 원문 보기」 원문 | 사람이 화면에서 | 캡처 | 예 |

D1 이 단언할 것(정확한 값으로):
- `configureSsh` 로 주소 · 사용자 · 키 경로 · sudo · 로그를 각각 바꾸면 `connGen` +1, 수치만 바꾸면 그대로.
- 다른 열쇠를 `confirmHost` · 붙여 넣은 지문 일치 `scanHost` 로 믿으면 +1, 같은 열쇠를 다시 확정하면 그대로. 붙여 넣은 지문 없는 `scanHost`(`pendingHost` 만)는 세대 그대로지만 `observe.connection` 을 낸다.
- 옛 connection 사본(대상만 다른 것)을 `saveSource` 하면 +1(부르는 길이 올리지 않아도).
- `setSourceSecret` · `clearSourceSecret` 은 +1(금고 쓰기 실패여도 +1).
- 낮은 `connGen` 사본을 `saveSource` 하면 `저장값 + 1`.
- 정기 읽기 저장은 `observe` 만 내고 `observe.connection` 은 안 낸다.
- 단계 probe `read: true` 성공 run refs `{ connGen, probeRead: true }`, `read: false` 성공은 `probeRead` 없음.
- probe 안 지문 확정 성공은 확정 뒤 세대로 찍힘.
- 읽는 중 `setSourceSecret` 이 끼면 `probeRead` 없음.

D2 가 단언할 것(`attention(app, owner)` 의 run 경보 수가 정확히 0 또는 1):
- 같은 세대 F → S: 0
- S 가 F 보다 이름: 1
- F → S → `configureSsh` 대상 변경: 1
- F → S → `setSourceSecret("key")`: 1
- F → S → 새 지문 `confirmHost`: 1
- F → S → `scanHost` 로 `pendingHost`: 1
- F → `read: false` 성공: 1
- F → 정기 읽기 성공: 1
- F → 지금 읽기 성공: 1
- F → 소스 지움: 1
- 정기 읽기 실패 → probe 성공: 1(범위 밖이 바뀌지 않음)
- F → 키 바꾸기 → 새 세대 S: 0
- 세대 없는 옛 성공 run: 1

D6 이 단언할 것:
- 모니터링 이슈 카드 `display.issue.text === workTitle` · `start` 위치 정확.
- 저장 `title` 과 `view_hash` 가 이번 변경 전 공식(`approvalViewHash(input)`)과 바이트까지 같음.
- `display` 없이 이미 열린 같은 카드는 다시 발급해도 같은 id · `superseded` 없음 · `display` null.
- 거절 적용된 같은 스냅샷은 `declined`.
- 프로젝트 이름 `고객  서울`(두 칸), `고객: '서울`, `고객: '서울: '모니터링: … …` + 이슈 `일반 이슈`, 80자 이름 + 110자 이슈 + `A\u00a0\u00a0\u00a0B` 담당(d1~d3 입력)에서 구간이 저장 제목과 맞음.
- `issueApproval` 에 어긋난 `display` 를 주면 null.

D7 이 단언할 것:
- 위 입력마다 `startCardTitleText` 의 **정확한 기대 글**(프로젝트 이름의 `… …` 는 그대로, 이슈 구간만 `…`, `ops에게`).
- `display` 없음 · 구간 어긋남 · 다른 카드 종류는 `cardTitleText(title)` 와 같음.
- 여섯 자리 소스가 새 함수를 지남.
- `rewrittenTitle` 이 접었을 때만 원문.

## 레인
- orb-518 (opus): W1~W8. `src/web/attention.ts` 를 이 레인이 가진다 - E3 두 줄(`titleIssue`)도 이 레인이 한다(같은 파일을 두 레인이 동시에 고치지 않게).
- orb-519 (opus): W9~W13. 화면 함수는 `issue` 칸만 받으므로 E3 가 늦어도 단위 시험은 돈다.
- 메인: 합친 뒤 D9~D11, W14 빌드, 리뷰. D12 · D13 은 UAT 측정이 끝난 뒤 사람이(지금 같은 PC 에서 UAT 측정 중).

## 리스크
- 세대를 올리지 않는 새 연결 편집 길이 나중에 생김 → data 안의 connection · hostKey 를 바꾸는 길은 `saveSource` 를 지나므로 B2 가 저절로 올린다. 남는 틈은 data 밖(금고처럼)을 바꾸는 새 길뿐이다. D1 이 지금 길을 표로 고정하고, `observe.md` "변경 시 주의사항"에 "연결 · 인증 · 지문을 바꾸는 길은 `connGen` 을 올린다" NEVER 한 줄을 더한다(문서 갱신은 메인).
- 키 파일 본문을 같은 경로에서 바꾸거나 금고 밖에서 비밀을 바꿈 → 모름. 다음 정기 읽기 · 확인이 실패하면 그 실패(F 보다 늦음)가 새로 보이므로 오래 숨지 않는다. 숨는 것은 이미 풀렸다고 본 옛 실패뿐이다.
- `observe.connection` 이 배포 대상 목록을 다시 읽게 함 → 사람 손으로 바꿀 때만 나므로 드물다. 정기 읽기는 이 주제를 내지 않는다(D1). `test/web/fu2c-deploy-signal.test.ts:45-48` 는 서버 주제를 손으로 적은 표라 새 주제에 깨지지 않는다(그래서 touched 에 넣지 않음).
- `saveSource` 가 저장 전 SELECT 를 하나 더 함 → 소스 하나 · 색인(PK) 읽기라 가볍다. 정기 읽기 수는 그대로.
- approvals 표 칸 추가 → 덧붙이는 마이그레이션 한 단계. 옛 줄은 NULL = 원문.
- 홈 제목의 `mask()` 가 구간을 바꿈 → 화면 대조 실패로 원문(접지 않음). 틀리게 접는 일은 없다.
- `orb509-title` 시험을 고침 → 범위를 풀면서 기대를 정확한 글로 바꾸는 것이라 약하게 하는 것이 아니다. 리뷰에 이 대조표를 같이 넘긴다.
- 같은 PC UAT 측정 중 → 이 레인은 빌드 · 시험을 돌리지 않았다. 프로브는 적기만 했다.

## d1~d4 반증 대조표 - "이 지적을 이 설계가 어떻게 막나"
| 리뷰 | 지적 | 이번 설계에서 |
|---|---|---|
| d1 MAJOR | 대상 변경 뒤 옛 서버의 확인 기록으로 홈 경고 숨김(`configureSsh` 가 `lastProbeAt` 유지) | 화면은 소스 칸을 보지 않는다. 대상 변경은 저장 때 `connGen` +1(B2), 옛 성공 run 의 세대 ≠ 지금 → 남김. 새 서버는 `hostKey` null 이라 R4 로도 남김. D2 「F → S → 대상 변경: 1」 |
| d1 MINOR | 진단 뒤 알림 dedupeKey 옛 형식 | 이번 변경 밖. E2 는 `start-card.ts:215` 의 해시 입력을 바꾸지 않는다(`display` 는 `input` 밖) |
| d1 MINOR | 시작 카드 제목 파서가 무인 실행 카드의 프로젝트 이름 `운영: '모니터링: 오류 … …` 를 바꿈 | 파서 없음. `display` 는 시작 카드만 서버가 싣고, 없으면 `cardTitleText` 원문(F1). D7 「다른 카드 종류」 |
| d1 MINOR | 프로젝트 이름 `고객: '서울` 에서 첫 경계를 잘못 골라 자리표 남김 | 경계는 서버가 만든 위치(E2 `head.length`). 화면은 찾지 않고 그 위치를 대조만 한다. D6 · D7 같은 입력 |
| d1 MINOR | 스킬 거절 기호 두 개 | 이번 범위 밖(ORB-510, 이미 머지된 묶음) |
| d2 MAJOR | 키 교체 뒤 옛 키의 읽기 기록(`lastReadAt` · `status: ok`)으로 숨김 | 정기 · 지금 읽기 성공은 근거가 아니다(R3, `probeRead` 는 probe 만). 키 경로 변경은 connection 이 바뀌어 B2 가 +1, 키 본문은 금고 쓰기라 B1 이 +1. D2 「F → 정기 읽기 성공: 1」「F → S → setSourceSecret: 1」 |
| d2 MAJOR | 정규식이 프로젝트명 · 소스명을 이슈 제목으로 오인(`고객: '서울: '모니터링: … …` + `일반 이슈`, 199자 observe-action) | 위치를 서버가 주므로 오인할 곳이 없다. 이슈 구간 `일반 이슈` 는 `모니터링:` 로 시작하지 않아 접지 않고, 프로젝트 이름은 손대지 않는다. observe-action 은 `display` 없음 |
| d2 MINOR | 200자 자른 뒤 저장 `trim()` 으로 197자가 되면 자리표 남음 | E2 가 저장될 글(`title.trimEnd()`)에서 구간을 재고, E1 이 다듬은 제목에 다시 대조한다. D6 「80자 + 110자 + NBSP 담당」 |
| d2 MINOR | 거절 기호 시험이 실제 행을 못 봄 | 이번 범위 밖(ORB-510) |
| d3 MAJOR | 새 지문 B 만 확정하자 probe 없이 숨김(`trustHost` 가 A 의 `lastProbeAt` 유지) | 다른 열쇠를 믿으면 `hostKey.key` 가 바뀌어 B2 가 `connGen` +1 → A 의 성공은 근거 아님. `pendingHost` 가 있는 동안도 남김(R4). D2 「F → S → confirmHost: 1」「F → S → scanHost: 1」 |
| d3 MAJOR | 연결 설정을 바꿔도 열린 홈 · 사이드바가 다시 읽지 않음(`observe` 가 조용한 주제) | 세대 · 지문이 바뀔 때만 `observe.connection`(B2 · D). 조용한 목록에 없는 주제라 다시 읽는다. D5 · D12 |
| d3 MAJOR | 이슈 상세 · 대화 결과가 `heads` 없이 불러 자리표 다시 보임 | 접기는 카드마다 실린 `display` 로만 한다(부르는 자리마다 다른 인자가 없다). 여섯 자리가 같은 `cardTitleView(a)`. D7 소스 단언 |
| d3 MAJOR | 지금 프로젝트 이름으로 저장 제목의 경계를 짐작(두 칸 이름, 이름을 바꾼 뒤 옛 카드) | 경계는 발급 때 그 카드에 저장된다. 이름을 바꿔도 옛 카드의 구간은 그대로, 두 칸은 `clean` 한 `head` 로 잰다. D6 「고객  서울」 |
| d4 MAJOR | R9 시험이 `null` 과 `named` 를 둘 다 허용해 판별력 없음 | D7 은 입력마다 **정확한 기대 글** 하나를 단언하고, D8 위반 주입으로 대조를 지우면 빨강임을 확인한다 |
| d4 MINOR | 대화 결과 · 이슈 상세에서 조사 띄어쓰기가 승인 화면과 다름 | F1 이 늘 마지막에 `cardTitleText` 를 지나 「ops에게」로 붙인다. D7 |
| d4 MINOR | 범위를 줄인 뒤 본문에 옛 인수 기준이 남음 | 이 가이드는 R · 범위 밖 · DoD 를 한 번에 맞췄다. 알림 칸(`observe.unreadable`)과 정기 읽기 실패는 범위 밖에 이유와 함께 적었다 |

## 반증 반영 (plan-check 1차 BLOCK 3건 · 2026-12-04)
- K1 (E3 자동 DoD 없음) → **D2 에 더한다**: 시작 카드(열림 · 답함) attention 줄이 `titleIssue = { start, text }` 를 싣고, 이슈 제목에 가림 대상 글(Orbit 로그인 값 꼴)이 있으면 `title` 과 `titleIssue.text` 가 **같이** 가려진다(`openCard` 길 포함). `display` 없는 옛 카드는 `titleIssue` 없음. 이 단언은 orb-518 레인이 `test/web/orb518-attention-probe.test.ts` 에 넣는다.
- K2 (프로젝트 화면 「열린 승인 카드」 누락) → F3 부르는 자리에 `ui/src/pages/projects.tsx:425`(otherApprovals ListRow)를 더한다. D7 소스 단언도 일곱 자리. orb-519 레인 몫. `sism.tsx:1009` 는 보고서 행이라 `display` 가 없어 범위 밖(원문 그대로).
- K3 (지우고 다시 만들기 길에서 다시 읽기 없음) → `addSource`(store.ts:174) · `removeSource`(store.ts:311)도 `observe` 에 더해 `observe.connection` 을 낸다. D1 · D5 에 단언 추가(소스 추가 · 지우기가 그 주제를 냄). orb-518 레인 몫.
- 메모: D8 판별력 - orb519-card-title 시험에 "구간이 어긋났는데 잘못 짚은 구간 안에 `모니터링: … …` 자리표가 있는" 사례를 넣는다(대조를 끄면 접혀서 빨강이 되게). E1 · F1 대조는 `start` 가 0 이상의 정수일 때만(음수 slice 방지). 리스크에 SSH 별칭 대상의 `~/.ssh/config` 을 Orbit 밖에서 바꾸는 일도 세대를 못 올린다(모름)고 더한다.
