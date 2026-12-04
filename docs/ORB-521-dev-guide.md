# ORB-521 · 522 · 523 · 529 · 530 개발 가이드 - UAT49 2회차 서버 묶음

UAT49 2회차에서 나온 결함 다섯 건. 다섯 건 모두 "Orbit 이 모르는 것 · 사람이 정한 것을 다른 것으로 읽는다"는 같은 뿌리지만, 고칠 자리는 서로 겹치지 않는다. 그래서 이슈마다 레인 하나로 나눈다.

## 가정 (묻지 않고 고른 것)
- G1 (#522, 이슈 본문의 가정 그대로) 사람이 멈춘 이슈는 **사람이 다시 위임할 때까지** 자동으로 집지 않는다. 이슈를 고쳐도(제목 · 본문 · 담당) 자동 집기는 돌아오지 않는다. 다시 위임은 「담당에게 위임」(`POST /api/work/:id/delegate`)이든 착수 카드 적용이든, 그 이슈에 새 위임 run 이 생기면 된다.
- G2 (#522) "사람이 멈춤"의 표지는 run 결과가 아니라 **감사 줄** `delegate.cancel`(actor `person:…`, subject = run id)이다. 근거는 설계 B1. 이슈 본문의 `stopped-by-person` 은 스킬 초안 run 만 쓰는 값이다(`src/skills/draft-runs.ts:106`). 위임 run 은 그 값을 쓰지 않는다.
- G3 (#529) "사람이 결정할 내용"은 이슈 줄 전체에서 판 번호 · 고친 시각만 뺀 것이다. 단 모니터링 이슈(`externalRef` 가 `observe:` 로 시작)의 본문 머리(첫 빈 줄 앞)에 있는 `마지막: …` · `횟수: N` 두 줄만 자리표시로 바꿔 비교한다. 새 소스 이름(`소스:` 줄 · labels)이 붙는 것은 결정 내용이 바뀐 것으로 본다(이슈 본문 "횟수 · 마지막 시각만"보다 좁게, fail-closed).
- G4 (#530) 배포 줄의 「시작한 사람」은 배포 기록의 `actor`(`person:<id>`, 카드를 적용해 배포를 보낸 사람)다. 빌드 번호를 아직 모르면 빌드 칸을 빼고 지어내지 않는다.
- G5 (#523) 일꾼이 왜 죽었는지는 지금 코드로 알 수 없다(아래 "모름"). 이번에는 원인을 고치지 않고, 다음 회차에 가를 수 있게 진단 한 줄을 남긴다. 화면 글은 화면 표에서만 바꾼다.

## 요구
- R1 (#521) 로그 권한 없는 SSH 계정(`systemd-journal` 그룹 아님 · sudo 끔)의 journalctl 소스가 **마법사 3단계(로그 읽기)와 정기 읽기 · 첫 읽기(finish-setup)** 모두에서 「못 읽음」(HOLD, reason `log-permission-denied`, next `settings`)이 된다. 표지는 이미 허용된 서비스 확인 명령(`systemctl --no-pager status -- <unit>`)의 출력에 있는 줄 `Warning: some journal files were not opened due to insufficient permissions.` 이다(종료 0 · 3 둘 다).
- R2 (#521) 소스의 sudo 가 켜져 있으면 이 표지로 막지 않는다(서비스 확인은 sudo 없이 돌고, 실제 읽기는 sudo 로 간다). 권한 있는 계정(root · 그룹 구성원)처럼 Warning 이 없으면 지금과 같다(W-16). 서비스 로그 줄 안에 같은 글이 섞여도(줄 머리에 시각 · 호스트가 붙음) 막지 않는다.
- R3 (#521) 기존 Hint 검사(`checkJournalPermissions`)는 그대로 둔다. 새 원격 명령 · 허용 목록 · 경계표는 바꾸지 않는다.
- R4 (#522) 이슈의 마지막 위임 run 이 사람이 멈춘 것이고 그 뒤 위임 run 이 없으면, 자동 집기 후보(`nextPickup` · `pickupAhead`)에서 빠지고, 이미 접수된 집기 wake 도 시작하지 않고 건너뛴다(`doPickup`). 데몬 종료로 끝난 같은 꼴의 run 은 지금처럼 다시 집는다.
- R5 (#522) 이슈 상세(`pickupStatus.why`)와 하트비트 건너뜀 줄에 "사람이 멈춰서 자동으로 다시 시작하지 않아요"가 보이고, 멈추기 확인 창 두 곳의 글이 "멈추면 이슈는 할 일로 돌아가고, 다시 위임할 때까지 자동으로 시작하지 않아요"로 맞는다. 사람이 다시 위임하면 평소대로 돈다.
- R6 (#523) 일꾼 스레드가 답 없이 끝나면(`error` · `exit`) 데몬 출력(stderr)에 고정 꼴 진단 한 줄을 남긴다: 무슨 일(event) · 종료 코드 또는 오류 이름 · 오류 코드 · 줄(lane) · 일 종류 · 한 번이라도 답했는지 · 맡은 일 수. 메시지 · 스택 · 경로 · 비밀은 싣지 않는다. 일꾼이 `stopConfirmed: false` 로 답한 길도 같은 꼴로 한 줄 남긴다.
- R7 (#523) 화면에서 `WORKER_STOP_UNCONFIRMED` 는 "저장소를 읽는 일꾼이 멈췄어요. 잠시 뒤 다시 읽어 주세요."로 보이고 코드는 작은 표지로만 남는다. 서버 글 · 코드 · HTTP 503 · fail-closed(정리 확인 못 한 일을 성공으로 바꾸지 않음)는 그대로다.
- R8 (#529) 모니터링 재읽기로 **횟수 · 마지막 시각만** 바뀐 이슈의 착수 카드는 만료되지 않고, 새 카드 · 새 알림이 나오지 않는다. 사람이 거절 · 보류한 카드는 횟수만 올라도 다시 조르지 않는다. 적용된 카드는 횟수만 오른 뒤에도 시작한다.
- R9 (#529) 제목 · 본문의 다른 줄 · 담당 · 저장소 · 우선순위 · 종류 · 앞 이슈 · 소스 이름이 바뀌면 지금처럼 만료된다. 결정 내용을 모르는 옛 카드(새 칸이 없는 payload)는 지금처럼 판 번호로 본다. 판정 기본값 HOLD · 접수 ≠ 적용 · 카드 확인값(viewHash)에 든 글은 그대로다.
- R10 (#530) 홈 「지금 · 방금 끝난 일」의 배포 실행 줄이 `배포 · <대상 이름> · 빌드 #N` 과 시작한 사람 이름으로 보인다. 정말 모를 때만 「이름 모름」(fail-closed). 에이전트 실행 줄과 이름 없는 다른 실행 줄은 지금과 같다.

## 범위 밖
- 배포 말고 에이전트가 없는 다른 `manual` 실행(서버 행동 · 되묻기 대화 등)의 홈 줄 이름. 활동 응답에 refs 가 없어 지금도 「사람이 시작」(`ui/src/lib/labels.ts:158`)으로 읽힌다. 같은 뿌리라 후속 이슈로 남긴다.
- 데몬 종료로 멈춘 위임도 run 요약이 "사람이 멈췄어요(…)"(`src/delegate/delegate.ts:432`)이고 하트비트 줄도 "사람이 위임을 멈췄어요"(`src/heartbeat/reconcile.ts:619-620`)인 오표기. 이번에는 판정만 감사 줄로 가르고, 저장된 글은 바꾸지 않는다(후속).
- 사람이 멈춘 run 이 집기 wake 로 시작된 것이면 그 wake 는 `skipped(cancelled)` 로 닫히고 같은 열쇠가 다시 접수되지 않는데(`enqueueWake ON CONFLICT DO NOTHING`), `pickupSpent`(`pickup-scope.ts:95-104`)가 `done` 만 끝난 것으로 봐서 그 이슈가 후보 첫자리에 머물 수 있다. R4 로 후보에서 빠지므로 이번 증상은 사라지지만, 다른 skipped 사유의 같은 꼴은 후속으로 본다.
- #523 의 일꾼 죽음 원인 수정(G5). 브라우저가 503 응답에 스스로 남기는 콘솔 줄(Z-30)은 HTTP 상태를 바꾸지 않는 한 없앨 수 없어 그대로 둔다(#436).
- 문서(`.claude/docs/reference/observe.md` · `web-api.md` · `architecture.md`) 갱신은 메인이 머지 전에 한다.

## 이슈별 설계 (파일:줄 근거)

### A. #521 서비스 확인 출력의 권한 Warning
- 원인 확정: 서비스 확인(`checkSshLogTarget`, `src/observe/transport.ts:202-207`)은 `logTarget: "check-service"` 로 `sshRead` 를 부르고, 그 길은 결과 검사(`checkServiceResult`, `:209-220`) 뒤 바로 `return ""`(`:289-292`)한다. 출력은 아무도 보지 않는다. #506 의 권한 검사(`checkJournalPermissions`, `:232-239`)는 `logTarget === "read"` 길(`:295-298`)에서 journalctl **stderr** 의 Hint 두 문장만 찾는다. EC2 실측(이슈 #521)으로 `-u` 로 거른 읽기는 권한이 없어도 종료 0 · stdout 0줄 · stderr 빈칸이라 그 검사가 한 번도 걸리지 않는다.
- 회귀 시험이 초록이었던 까닭: `test/observe/orb506-journal-permission.test.ts:52-54` 의 가짜 ssh 가 `systemctl` 에 늘 빈 출력을 돌려주고, journalctl stderr 에 실서버가 내지 않는 Hint 를 넣었다.
- 서비스 확인을 부르는 곳은 둘이고 둘 다 실제 읽기 바로 앞이다: 마법사 읽기 단계 `src/observe/probe.ts:163`(UI 3단계 = `observe-wizard.tsx:195` 의 step 3, 실패 줄 `:309`, 고칠 버튼 `:603` 이 sudo 칸으로 감) · 정기 읽기와 첫 읽기(finish-setup) `src/observe/index.ts:210`.
- 고칠 곳: `sshRead` 의 check-service 가지(`transport.ts:289-292`)에서 `checkServiceResult` 가 통과한 뒤(종료 0 · 3), 소스의 sudo 가 꺼져 있고 로그 종류가 journalctl 이면 stdout 과 `withoutSshNotices(stderr)`(`:154`) 둘 다에서 줄 머리에 닻을 내린 정규식 `/^Warning: some journal files were not opened due to insufficient permissions\.?\r?$/m` 을 찾는다. 있으면 `SshLogTargetFailure`(`:189-193`)를 #506 과 **같은 글 · 같은 reason** `log-permission-denied` 로 던진다(`:236-237` 의 글을 상수로 빼서 함께 쓴다, 글자는 바꾸지 않음). 서비스 로그 줄은 `Dec 04 … sshd[1]: …` 꼴이라 닻 때문에 걸리지 않는다.
- 판정 줄은 정확히 이 꼴로 쓴다(위반 주입 토큰): `    if (journalWarned(r, s.connection)) throw new SshLogTargetFailure(JOURNAL_PERMISSION_TEXT, "log-permission-denied"); // GUARD:orb521-warning` - `journalWarned` 안에서 sudo · journalctl 종류 · 두 출력을 본다.
- 이미 있는 것(바꾸지 않음): reason 목록 `src/observe/probe.ts:61` · `src/observe/types.ts:70`, 목록 API 의 `problemReason`(#507), 화면 문구 `ui/src/lib/connect-steps.ts:36` · 마법사 `observe-wizard.tsx:309` · `:489` · `:603` · 목록 `observe.tsx:512`. 그래서 화면 수정은 없다.
- 서비스가 없고(종료 4) 권한도 없는 계정은 지금처럼 `service-not-found` 가 먼저다(`checkServiceResult` 가 먼저 던진다).

### B. #522 사람이 멈춘 위임을 다시 집지 않기
- B1 표지 고르기(코드로 확인): 위임 run 의 중단 신호는 `AbortSignal.any([ctrl.signal, shutdownSignal(app)])`(`src/delegate/delegate.ts:348`)라 **데몬 종료로도** `finish("cancelled", "cancelled", "todo", …)`(`:432`)가 된다. 그래서 `status = 'cancelled' AND outcome = 'cancelled'` 만으로는 사람이 멈춘 것인지 모른다. 사람이 멈추는 길은 `POST /api/runs/:id/cancel`(`src/web/api/delegate.ts:34-38`, `mustApprove` 뒤) → `cancelDelegate`(`delegate.ts:371-384`)뿐이고, 여기서만 `audit(app, actor, "delegate.cancel", runId)`(`:378`)를 남긴 뒤 `ctrl.abort()`(`:379`)한다. 감사 표는 `subject` 색인이 있다(`src/core/audit.ts:10-11`).
- B2 판정: `src/heartbeat/pickup-scope.ts` 에 `stoppedByPerson(app, w)` 를 둔다. 그 이슈의 위임 run 중 가장 늦은 것(`SELECT id, status FROM runs WHERE project_id = ? AND work_item_id = ? AND kind = 'delegate' ORDER BY started_at DESC, rowid DESC LIMIT 1` - `runs_project` 색인을 탄다)이 `status = 'cancelled'` 이고 `audit` 에 `subject = <그 run> AND action = 'delegate.cancel' AND actor LIKE 'person:%'` 줄이 있으면 참. 읽기 전에 `ensureAudit`(`src/core/audit.ts:8`). 읽다 오류가 나면 **멈춘 것으로 본다**(fail-closed - 모르면 자동으로 시작하지 않음, 이유는 이슈 화면에 보임).
- B3 끼우는 곳: `pickupBlocked`(`pickup-scope.ts:70-79`)의 반환 코드에 `"stopped_by_person"` 을 더하고, 기다림 검사 앞에 이 판정을 둔다. 판정 줄은 정확히: `  if (stoppedByPerson(app, w)) return { code: "stopped_by_person", why: PICKUP_STOPPED }; // GUARD:orb522-stopped`. 그러면 한 곳에서 네 자리가 같이 막힌다: `nextPickup`(`:118`) · `pickupAhead`(`:138`) · `pickupStatus`(`:161-162`, why 를 그대로 보임) · `doPickup`(`src/heartbeat/reconcile.ts:422-423` 접수 뒤 확인, `:447-455` 일꾼 뒤 확인). `PICKUP_STOPPED = "사람이 멈춰서 자동으로 다시 시작하지 않아요. 다시 하려면 「담당에게 위임」을 눌러 주세요"`.
- B4 되살리기 목록(`reconcile.ts:169-172` 의 `skip_reason IN (…)`)에는 넣지 않는다 - 사람이 다시 위임하면 새 run 이 생겨 B2 가 거짓이 되고, 새 집기는 새 열쇠로 접수된다. 막힘 횟수(`strikeProject`)로 세지 않는다(skip 이라 `:423` 에서 바로 돈다).
- B5 화면: 하트비트 건너뜀 표(`ui/src/pages/heartbeat.tsx:75-92`)에 `stopped_by_person: "사람이 멈춰서 자동으로 다시 시작하지 않아요"`. 멈추기 확인 창 두 곳 `ui/src/pages/work.tsx:514` · `ui/src/components/live-strip.tsx:119` 의 "멈추면 이슈는 할 일로 돌아가요." → "멈추면 이슈는 할 일로 돌아가고, 다시 위임할 때까지 자동으로 시작하지 않아요." 이슈 상세는 `pickupStatus.why` 를 이미 그린다(`src/web/api/core.ts:293`) - 화면 코드 변경 없음.

### C. #523 일꾼 종료 진단 · 화면 글
- C1 `WORKER_STOP_UNCONFIRMED` 를 만드는 길(코드로 확인, 이슈 본문의 `down()` 하나가 아니다): (a) 일꾼 스레드가 답 없이 `error` · `exit` → `down()` → `finishSlot(…, { confirmed: false })`(`src/web/offload.ts:150-159` · `:93-100`) · (b) 일꾼이 `stopConfirmed: false` 로 답함(`:148`, 일꾼 쪽 `src/web/offload-worker.ts:35-38`) · (c) 일꾼 없이 이 스레드에서 계산(`:177-181` · `:200-204`) · (d) 요청한 앱의 종료 신호로 `stopSlot`(`:188-193` · `:103-127`).
- C2 좁히기: (b)(c)(d) 는 Git 을 **끊었을 때만** 생긴다 - `gitStopConfirmed`(`src/runner/git.ts:104`)는 끊은 트리가 있을 때만 거짓이고, Windows 는 끊으면 늘 모름이다(`:180`, `GUARD:orb176-win-unknown`). 카드 읽기(`cardStateOff`, `src/web/api/core.ts:188-192`, 줄 `read`)는 Git 시간 상한을 쓰지 않으니 끊는 길은 종료 신호(데몬 종료 · 일꾼 `control: stop`)와 출력 256MB 상한뿐이다. UAT 때 데몬은 꺼지지 않았으므로 (a) 일꾼 스레드의 예기치 않은 끝이 가장 맞다(이슈 본문 추정과 같다). **왜 끝났는지는 모름**: 후보는 ① 일꾼 모듈 띄우기 실패(`new Worker` 는 성공했지만 모듈 읽기에서 `error` - 처음 진입에서만 나고 `crashes` 가 3 이 되면 `inline` 으로 바뀌어 다시 읽으면 열린다는 증상과 맞는다) ② 일꾼 안의 잡히지 않은 거절(예: 답 `postMessage` 의 `DataCloneError` - `offload-worker.ts:38` 은 try 밖) ③ 자원 상한(`ERR_WORKER_OUT_OF_MEMORY`) ④ 일꾼 안 코드의 `process.exit`. 진단 줄의 `answered` · `name` · `code` · `exit` 로 넷을 가른다.
- C3 진단 줄(R6): `offload.ts` 에 순수 함수 `offloadDiagnostic(x: { event: "exit" | "error" | "reply"; lane: Lane; job: Job["kind"] | null; exitCode?: number; name?: string; code?: string; answered: boolean; busy: number; crashes: number }): string` 를 두고 `"[orbit offload] " + 고정 key=value` 한 줄을 만든다. `name` 은 `Error.name`, `code` 는 `(e as NodeJS.ErrnoException).code` 가 `/^[A-Z][A-Z0-9_]{1,63}$/` 일 때만, 그 밖은 `-`. 메시지 · 스택 · 홈 경로 · 저장소 경로는 넣지 않는다. 슬롯에 마지막으로 맡긴 일 종류를 기억한다(`Slot` 에 `job: Job["kind"] | null`).
- `spawnSlot` 의 `w.on("error", down)` · `w.on("exit", down)`(`:158-159`)을 사건별 처리로 바꿔, **의도한 정지가 아닐 때(`s.stop === undefined`)** 사건마다 한 줄 쓴 뒤 `down()` 을 부른다(error 다음 exit 이 와도 두 줄, 종료 코드를 잃지 않게). 쓰는 줄은 정확히 이 꼴(위반 주입 토큰): `      process.stderr.write(offloadDiagnostic({ event: "exit", lane: s.lane, job: s.job, exitCode: code, answered: s.answered, busy: s.busy, crashes }) + "\n"); // GUARD:orb523-log`. `:148` 의 `stopConfirmed === false` 답에도 `event: "reply"` 로 한 줄.
- 바꾸지 않는 것: `stopUnknown` 글 · 코드 · detail(`:91`), 503(`UNAVAILABLE`), 모르는 끝을 복구로 바꾸지 않는 규칙(`:155-156`).
- C4 화면(R7): `ui/src/lib/plain.ts` 의 `errorView`(`:150-157`)가 코드 표 `CODE_TEXT` 를 먼저 본다 - `WORKER_STOP_UNCONFIRMED: "저장소를 읽는 일꾼이 멈췄어요. 잠시 뒤 다시 읽어 주세요."`. 표 줄은 정확히 이 꼴(위반 주입 토큰): `  WORKER_STOP_UNCONFIRMED: "저장소를 읽는 일꾼이 멈췄어요. 잠시 뒤 다시 읽어 주세요.", // GUARD:orb523-copy`. `ErrorState`(`ui/src/components/common.tsx:336-343`)는 `v.text` 와 `CodeHint` 를 그리므로 코드는 작은 표지로 남는다. 「변경 보기」의 막힘 화면(`ui/src/pages/repo.tsx:190`)이 이 길이다. 토스트 · 다른 표는 범위 밖.

### D. #529 횟수만 오른 모니터링 이슈의 착수 카드
- D1 원인 확정: 같은 지문 에러가 다시 읽히면 `collect`(`src/observe/group.ts:384-435`)가 본문(`incidentBody`, `:313-315` - `처음` · `마지막` · `횟수` · `소스` 줄)을 다시 쓰며 `version = version + 1`(`:420`)한다. 착수 카드 스냅샷은 `workVersion`(`src/delegate/start-card.ts:27` · `:64`)을 묶고 `startStaleReason` 이 `work.version !== p.workVersion` 이면 "카드를 낸 뒤 이슈가 바뀌었어요"(`:97`)로 낡음을 낸다. 카드 종류는 `expireWhenStale: true`(`:130`)라 목록 · 상세를 읽기만 해도 만료된다.
- 그다음 새 카드 · 새 알림: 판이 바뀌면 집기 판(`pickupVersion`, `src/heartbeat/pickup-scope.ts:53-61`)과 열쇠가 바뀌어 새 집기 → 일꾼(`start-card.ts:236-261`) → `proposeDelegateStart` 가 새 본문(`… · N번째 판`, `:187`)과 새 payload 로 `issueApproval` → 확인값이 달라 앞 카드를 `superseded` 로 닫고 새 카드 + `approval.new` 알림(`src/approvals/approvals.ts:193-220`). 거절한 카드도 같은 확인값일 때만 "다시 조르지 않음"(`start-card.ts:205-208`)이라 횟수만 올라도 다시 조른다(이슈의 "거절 1").
- D2 결정 지문: `start-card.ts` 에 `startDecision(work: WorkItem): string` - `WorkItem` 에서 `version` · `updatedAt` 을 뺀 모든 칸을 키 순서대로 JSON 으로, 본문은 `decisionBody(work)` 로 바꿔 sha256. `decisionBody` 는 `externalRef?.startsWith("observe:")` 일 때만 첫 `\n\n` 앞 머리에서 `/^마지막: .*$/m` → `마지막: -`, `/^횟수: \d+$/m` → `횟수: -` 로 바꾸고 나머지(로그 조각 포함)는 그대로. 모듈 경계: observe 를 import 하지 않고 글 꼴만 안다(같은 파일 `originText` `:155-158` 이 이미 `observe:` 를 안다, 앞선 예 `:213` 의 `stableBody`). 모니터링 본문 꼴이 바뀌면 자리표시가 안 맞아 **만료 쪽**으로 간다(fail-closed).
- D3 스냅샷: `StartSnapshot` 에 `decision?: string` 을 더하고 `snapshotFor`(`:56-66`)가 채운다(새 카드만 - payload 는 확인값 입력이라 옛 카드는 그대로). `isSnap`(`:68-69`)은 바꾸지 않는다.
- D4 낡음(`:97`): 판정 줄은 정확히 `  if (work.version !== p.workVersion && !sameDecision(p, work)) return "카드를 낸 뒤 이슈가 바뀌었어요"; // GUARD:orb529-decision`. `sameDecision` 은 `typeof p.decision === "string" && p.decision === startDecision(work)` - 칸이 없으면 거짓(옛 동작). 글은 그대로(#436).
- D5 다시 내지 않기: `proposeDelegateStart`(`:177-220`)의 덩어리 안, `issueApproval` 전에 같은 카드 id 의 마지막 카드가 `open` · `answered` 이고 `startStaleReason(last.payload, { checkBase: true }) === null` 이면 그 카드를 그대로 돌려준다(`outcome: "proposed"`, 새 카드 · 알림 없음). 판정 줄은 정확히 `    if (live !== undefined && startStaleReason(app, live.payload, { checkBase: true }) === null) return { outcome: "proposed", approval: live }; // GUARD:orb529-reuse`. 거절 · 보류(`:207-208`)는 확인값이 같거나, `last.payload.decision` 이 지금 결정 지문과 같고 담당 · 모델 · 모델 지문 · 저장소 · base 가 지금 스냅샷과 같으면 `declined`.
- D6 적용된 카드의 시작: `startQueued` 의 `beginDelegate(…, seenVersion: p.workVersion, …)`(`:465`)는 판만 비교해(`src/delegate/delegate.ts:299`) 횟수만 올라도 거절한다. 결정 지문이 있는 카드는 `seenVersion` 을 넘기지 않고, 이미 덩어리 안에서 도는 `beforeStart` 의 `startStaleReason`(`start-card.ts:466-469`, 호출은 `delegate.ts:319`)에 맡긴다. 덩어리 안 판 재확인(`delegate.ts:325-326`)은 덩어리 밖에서 읽은 `w0` 와의 경쟁 막기라 그대로 둔다.
- 결과: 집기 쪽은 새 판으로 새 집기가 와도 D5 로 같은 카드를 돌려주고(`done`, 막힘 아님), 거절 뒤에는 `declined` → `pickupSpent`(`pickup-scope.ts:95-104`)가 끝난 것으로 본다. 카드 본문의 "N번째 판"은 카드를 낸 때의 판으로 남는다(확인값 글은 그대로).

### E. #530 홈 배포 실행 줄
- E1 원인 확정: 배포 run 은 `kind: "manual"`, 에이전트 없음, `refs.deploy = true` · `deploymentId`(`src/deploy/operations.ts:172`). 활동 응답(`src/web/api/activity.ts:30-69`, 타입 `src/core/activity-types.ts:11-25`)에는 refs 가 없다. 그래서 화면 `RunLine`(`ui/src/components/run-line.tsx:52-54`)이 `run.agent?.name ?? "이름 모름"` 과 `runKindLabel(run)` 을 쓰는데, refs 가 없어 `ui/src/lib/run-text.ts:29-35` 의 배포 가지를 못 타고 `RUN_KIND.manual = "사람이 시작"`(`ui/src/lib/labels.ts:158`)이 된다. "사람이 시작"은 시작한 사람이 아니라 run 종류 이름이다.
- E2 서버: `ActivityRun` 에 `deploy: { target: string | null; build: number | null; by: string | null } | null` 을 더한다(배포 run 만, 그 밖은 null). `activity.ts` 가 `refs.deploy === true` 인 줄만 `deployment(app, refs.deploymentId)`(`src/deploy/store.ts:248`) → `getTarget(app, d.targetId).name`(`:118`, 타입 `src/deploy/types.ts:4`) · `d.buildNumber` · `d.actor`(`types.ts:52-54`) 가 `person:` 이면 `getPerson` 이름. 이름 둘은 기존 `display()`(가림, `activity.ts:43`)를 거친다. 하나라도 못 읽으면 그 칸만 null. 웹이 배포 store 를 읽는 앞선 예: `src/web/api/core.ts:21`.
- E3 화면: `ui/src/lib/activity.ts:11-25` 타입에 같은 칸. `ui/src/lib/activity-view.ts` 에 `activityWho(run)` · `activityWhat(run)` 를 둔다 - 배포면 누구 = `deploy.by ?? "이름 모름"`, 무엇 = `배포` + (` · ${target}` 있으면) + (` · 빌드 #${build}` 있으면). 그 밖은 지금과 같다. `RunLine` 의 이름 · 이슈 자리(`run-line.tsx:52-54`)와 화면 읽기 알림 `activityAnnouncement`(`activity-view.ts:187-191`)이 이 함수를 쓴다. 누구 줄은 정확히 이 꼴(위반 주입 토큰): `  if (run.deploy) return run.deploy.by ?? UNKNOWN_NAME; // GUARD:orb530-deploy-who`.

## 작업 항목
- W1 (#521) `transport.ts` - 권한 글 상수 · `journalWarned` · check-service 가지의 판정 줄
- W2 (#521) 새 시험 `test/observe/orb521-service-warning.test.ts` - 가짜 ssh 는 실측 꼴(Warning 은 systemctl **stdout**, Hint 없음, 종료 0 · 3, journalctl 은 종료 0 · 빈 출력)
- W3 (#522) `pickup-scope.ts` - `stoppedByPerson` · `PICKUP_STOPPED` · `pickupBlocked` 새 코드
- W4 (#522) 화면 글 세 곳(heartbeat SKIP 표 · 확인 창 두 곳) + 새 시험 `test/heartbeat/orb522-stopped-pickup.test.ts`
- W5 (#523) `offload.ts` - `offloadDiagnostic` · 슬롯 일 종류 · 사건별 진단 줄 + 새 시험 `test/web/orb523-worker-down-log.test.ts`
- W6 (#523) `plain.ts` 코드 표 + 새 시험 `test/web/orb523-worker-stop-copy.test.ts`
- W7 (#529) `start-card.ts` - `startDecision` · 스냅샷 칸 · 낡음 · 다시 내지 않기 · 거절 재조름 막기 · `seenVersion` + 새 시험 `test/delegate/orb529-start-counter.test.ts`
- W8 (#530) 서버 `activity-types.ts` · `activity.ts`, 화면 `activity.ts` · `activity-view.ts` · `run-line.tsx` + 새 시험 둘
- W9 (메인) 합친 뒤 타입 검사 · `web/` 다시 빌드 · 말 규칙 시험 · 회귀 묶음 · 사람 실측

## 레인 나눔 (파일이 겹치지 않는다)
| 레인 | 이슈 | 파일 |
|------|------|------|
| orb-521 | #521 | `src/observe/transport.ts` · `test/observe/orb521-service-warning.test.ts` |
| orb-522 | #522 | `src/heartbeat/pickup-scope.ts` · `ui/src/pages/heartbeat.tsx` · `ui/src/pages/work.tsx` · `ui/src/components/live-strip.tsx` · `test/heartbeat/orb522-stopped-pickup.test.ts` |
| orb-523 | #523 | `src/web/offload.ts` · `ui/src/lib/plain.ts` · `test/web/orb523-worker-down-log.test.ts` · `test/web/orb523-worker-stop-copy.test.ts` |
| orb-529 | #529 | `src/delegate/start-card.ts` · `test/delegate/orb529-start-counter.test.ts` |
| orb-530 | #530 | `src/core/activity-types.ts` · `src/web/api/activity.ts` · `ui/src/lib/activity.ts` · `ui/src/lib/activity-view.ts` · `ui/src/components/run-line.tsx` · `test/web/orb530-activity-deploy.test.ts` · `test/web/orb530-live-deploy-render.test.ts` |
- `src/heartbeat/reconcile.ts` · `src/observe/probe.ts` · `src/observe/index.ts` · `src/delegate/delegate.ts` 는 읽기만 한다(고칠 필요 없음). 고쳐야 하면 레인이 멈추고 메인에 묻는다.
- `web/` 다시 빌드는 레인이 하지 않는다(메인, D19).

## DoD
| ID | 무엇 | 시험 파일 · 프로브 | 위반 주입 | min_tests |
|----|------|------|------|------|
| D1 | (R1, R2) 마법사 읽기 단계 · 정기 읽기 · 첫 읽기 모두: Warning(stdout, 종료 0) → HOLD `log-permission-denied`, 종료 3 + Warning → 같음, stderr 의 Warning → 같음, sudo 켬 + Warning → 막지 않음(읽기가 `sudo -n` 으로 감), Warning 없음 → 읽힘, 서비스 로그 줄 속 같은 글 → 막지 않음, 저장된 소스 `problemReason` = `log-permission-denied` · 이슈 0건 | `test/observe/orb521-service-warning.test.ts` | D2 | 8 |
| D2 | (R1) 판정 줄을 끄면 D1 빨강 | sed `if (journalWarned(r, s.connection))` → `if (false)` | 토큰 `GUARD:orb521-warning` | - |
| D3 | (R3) #506 · #507 회귀 | `orb506-journal-permission`(10) · `orb507-list-reason`(1) | - | 11 |
| D4 | (R4, R5) 사람 멈춤(실제 `cancelDelegate`, 감사 줄) → 틱에 집기 wake 없음 · 일꾼 안 부름 · `pickupStatus.why` 새 글 · `pickupAhead` 가 안 셈 · 뒤 이슈는 집힘 / 데몬 종료 꼴(cancelled · 감사 줄 없음) → 지금처럼 집음 / 멈춘 뒤 사람이 다시 위임(새 run) → 다음 틱부터 평소대로 / 멈추기 전에 접수된 wake → `doPickup` 이 `stopped_by_person` 으로 건너뜀 · 막힘으로 안 셈 / 화면 글 세 곳(소스 글자) | `test/heartbeat/orb522-stopped-pickup.test.ts` | D5 | 6 |
| D5 | (R4) 판정 줄을 끄면 D4 빨강 | sed `if (stoppedByPerson(app, w))` → `if (false)` | 토큰 `GUARD:orb522-stopped` | - |
| D6 | (R4) 집기 회귀 | `pickup`(11) · `orb319-pickup-starve`(4) · `orb329-pickup-ahead`(1) · `orb469-pickup-watch`(5) · `orb300-direct-pickup`(5) | - | 26 |
| D7 | (R6) 가짜 `Worker`(`offload-cancel-r1.test.ts:55-60` 꼴 preload)로 일꾼이 답 전에 `process.exit(7)` → 거절은 여전히 `WORKER_STOP_UNCONFIRMED` · stderr 에 `[orbit offload]` 한 줄(`event=exit` · `exit=7` · `lane` · `job=card` · `answered=false`), 홈 경로 · 메시지 없음 / 잡히지 않은 오류 → `event=error` 줄에 오류 이름 · 코드만 / 서버 글 원문(`offload.ts:91`) 그대로 | `test/web/orb523-worker-down-log.test.ts` | D9 | 3 |
| D8 | (R7) `errorView` 가 이 코드에 쉬운 글 · 제목 「읽지 못했어요」 · 코드 표지는 그대로 / 다른 코드 · 코드 없는 글은 그대로 / `ErrorState` 렌더에 글과 코드 표지 | `test/web/orb523-worker-stop-copy.test.ts` | D9b | 3 |
| D9 | (R6) 진단 줄을 지우면 D7 빨강 | sed 로 `GUARD:orb523-log` 줄의 `process.stderr.write(` → `void (` | 토큰 `GUARD:orb523-log` | - |
| D9b | (R7) 코드 표 줄을 지우면 D8 빨강 | sed 로 `GUARD:orb523-copy` 줄 삭제 | 토큰 `GUARD:orb523-copy` | - |
| D10 | (R6, R7) 일꾼 · 오류 화면 회귀 | `offload`(4) · `offload-crash`(1) · `offload-cancel-r1` · `orb292-next-steps`(15) | - | 20 |
| D11 | (R8, R9) 실제 `collect` 로 같은 에러 재읽기(횟수만) → 열린 카드 유지 · 목록 · 상세 읽어도 만료 안 됨 · 다시 집어도 같은 카드 · `approval.new` 알림 수 그대로 / 제목 · 담당 · 본문 다른 줄 · 새 소스 이름 → 지금처럼 만료 / 거절 뒤 횟수만 → `declined` · 새 카드 없음 / 적용 뒤 횟수만 → `startQueued` 가 시작 / `decision` 칸 없는 옛 카드 + 판 오름 → 만료(옛 동작) / 모니터링 아닌 이슈 본문 고침 → 만료 | `test/delegate/orb529-start-counter.test.ts` | D12 · D13 | 8 |
| D12 | (R8) 결정 비교를 끄면 D11 빨강 | sed `!sameDecision(p, work)` → `true` | 토큰 `GUARD:orb529-decision` | - |
| D13 | (R8) 다시 내지 않기를 끄면 D11 빨강 | sed `if (live !== undefined && ` → `if (false && live !== undefined && ` | 토큰 `GUARD:orb529-reuse` | - |
| D14 | (R9) 착수 카드 회귀 | `start-card`(12) · `start-card-unattended`(7) | - | 19 |
| D15 | (R10) `GET /api/activity` 배포 줄에 `deploy.target` · `build` · `by`, 빌드 전 `build: null`, 지운 대상 `target: null`, 배포 아닌 줄 `deploy: null`, 이름에 든 Orbit 로그인 값은 가려짐 | `test/web/orb530-activity-deploy.test.ts` | - | 4 |
| D16 | (R10) `RunLine` 배포 줄 「배포 · 운영 API · 빌드 #12」 + 사람 이름, 「이름 모름」 · 「사람이 시작」 없음 / `by` 없음 → 「이름 모름」 / 에이전트 줄 그대로 / 이름 없는 다른 manual 줄 「이름 모름」 그대로 / 알림 문장도 사람 이름 | `test/web/orb530-live-deploy-render.test.ts` | D17 | 4 |
| D17 | (R10) 누구 판정 줄을 끄면 D16 빨강 | sed 로 `GUARD:orb530-deploy-who` 줄 삭제 | 토큰 `GUARD:orb530-deploy-who` | - |
| D17b | (R10) 활동 회귀 | `activity`(6) · `orb429-activity-render`(5) · `orb429-activity-view`(6) | - | 17 |
| D18 | 합친 트리 타입 검사 | `npm run typecheck` | - | - |
| D19 | 합친 뒤 `web/` 다시 빌드 · 빌드 재현 시험 | `test/web/ui-bundle.test.ts` | - | 1 |
| D20 | 합친 뒤 말 규칙(용어 · 말투 · 긴 줄표) | `orb340-terms` · `orb432-voice` · `orb432-long-dash` · `orb260-tone` | - | 4 |
| D21 | (R1, R2) **사람 · 머지 전 실측(메인)**: lab 홈 + 실제 EC2 `orbit-nolog` 계정으로 마법사 3단계가 「못 읽음 · systemd-journal 또는 sudo 안내」가 된다. 같은 EC2 에서 `systemd-journal` 그룹 계정(sudo 끔)과 sudo 켠 계정은 「읽었어요」(W-16) | - | - | 사람 |
| D22 | (R4, R5) 사람 · live: 위임 「멈추기」 뒤 하트비트 틱이 두 번 지나도 다시 돌지 않고 이슈 상세에 새 문구 / 「담당에게 위임」을 다시 누르면 돈다 | - | - | 사람 |
| D23 | (R8) 사람 · live: 표식 에러를 다시 읽혀 횟수가 올라도 착수 카드 1장 그대로 · 새 알림 없음 | - | - | 사람 |
| D24 | (R10) 사람 · live: 배포 뒤 홈 줄이 `배포 · <대상> · 빌드 #N` + 적용한 사람 이름 | - | - | 사람 |
| D25 | (R6) 사람 · 3회차: 일꾼이 다시 멈추면 데몬 출력의 `[orbit offload]` 줄로 C2 후보 ①~④ 중 무엇인지 적는다 | - | - | 사람 |

## 리스크
- K1 (#521, 모름) `systemd-journal` · `adm` 그룹 계정에서 `systemctl status` 가 이 Warning 을 내지 않는지는 실측이 없다. 다른 사용자의 사용자 저널 파일만 못 여는 경우에도 Warning 이 나는 systemd 판이 있으면 정상 계정이 HOLD 된다(fail-closed 쪽 오류). D21 에서 그룹 계정을 꼭 잰다. 옛 systemd(219 등)가 다른 문장을 내면 이 검사는 안 걸리고 #506 Hint 검사만 남는다(모름).
- K2 (#522) 판정이 감사 줄에 기댄다. 감사 쓰기가 실패하면(`cancelDelegate` 가 감사 뒤 abort 하므로 감사 실패 시 abort 자체가 안 됨) 어긋남은 없다. 감사 표가 없거나 읽기 오류면 멈춘 것으로 봐 자동 집기가 멈춘다 - 이유가 이슈 화면에 보이니 사람이 다시 위임하면 풀린다.
- K3 (#522) 후보마다 run 한 줄 + 감사 한 줄을 읽는다(`nextPickup` 이 todo 끝까지 넘김, `pickup-scope.ts:112`). `runs_project` · `audit_subject` 색인을 타서 이슈 수백 건까지는 괜찮다고 보지만 측정은 없다.
- K4 (#529) 결정 지문이 모니터링 본문 꼴(`group.ts:313-315`)의 글자를 안다. 꼴이 바뀌면 만료 쪽(옛 증상)으로 돌아간다 - 위험은 아니지만 D11 이 실제 `collect` 로 재서 바로 드러나게 한다. 카드 본문의 "N번째 판"이 지금 판보다 작게 보일 수 있다(확인값 글이라 그대로 둔다, 화면 보정은 범위 밖).
- K5 (#529) 결정 지문에 `respondedAt` · SLA 칸까지 들어간다(뺀 것은 판 번호 · 고친 시각뿐). 그런 칸이 바뀌면 만료된다 - fail-closed 쪽이라 받아들인다.
- K6 (#523) 원인을 고치지 않아 3회차에도 같은 막힘이 날 수 있다. 화면 글이 나아질 뿐이다. 진단 줄이 일꾼마다 최대 두 줄(error + exit)이라 데몬 출력이 넘칠 일은 없다(`MAX_CRASHES` 3 뒤 일꾼을 끈다).
- K7 (머지 순서) 다른 작업트리의 ORB-518 · 519 계획(아직 구현 전, `D:/orbit/.claude/worktrees/ORB-518-519/docs/ORB-518-dev-guide.plan.json`)이 `src/delegate/start-card.ts`(proposeDelegateStart 의 `issueApproval` 부르는 줄) · `ui/src/pages/work.tsx` 를 고친다. 이 묶음의 orb-529 · orb-522 레인과 같은 파일이다. 나중에 머지하는 쪽이 rebase 하고 D11 · D14 · D4 를 다시 돈다.

## 반증 반영 (plan-check 1차 BLOCK 3건 · 2026-12-04)
- K1 (#530 화면 타입이 다른 레인 · 시험을 깸) → 화면 타입 `ActivityRun` 의 새 칸은 **빠질 수 있게** `deploy?: { target; build; by } | null` 로 둔다(서버 응답은 늘 싣고, 화면은 없거나 null 이면 지금처럼). 그러면 `ui/src/pages/work.tsx:827` · `test/web/orb429-*` · `bm-w-fix1` · `orb430-*` 글자 그대로 만든 값이 그대로 타입 검사를 지난다. 이 파일들은 고치지 않는다. `test/web/activity.test.ts` 의 deepEqual 이 서버 응답 모양을 단언하면 orb-530 레인이 새 칸까지 넣어 고친다(더 강하게).
- K2 (#522 하트비트 줄이 실제로 안 나옴) → 실제 흐름에서 멈춘 이슈는 `nextPickup` 이 말없이 건너뛰어 wake · 건너뜀 줄이 생기지 않는다. 그래서 하트비트 쪽 표시는 **건너뜀 줄이 아니라 하트비트 화면의 집기 상태**로 낸다: `pickupStatus`(또는 하트비트 개요 응답)에 그 담당이 사람이 멈춰서 자동으로 집지 않는 할 일 이슈 수와 첫 이슈(id · 제목)를 싣고, `ui/src/pages/heartbeat.tsx` 가 "사람이 멈춘 이슈 N건은 자동으로 다시 시작하지 않아요 - 다시 위임하면 시작해요"를 보인다(orb-522 레인 몫, 파일이 이미 그 레인 files). **D4 는 손으로 만든 wake 가 아니라 실제 흐름**(위임 → 사람 멈춤(cancelDelegate) → 하트비트 틱 2번 → 새 위임 run 0 · 하트비트 상태 응답에 멈춘 이슈 1건 → 사람이 다시 위임하면 run 생김)으로 잰다. 화면 렌더 시험에 하트비트 줄을 더한다.
- K3 (#523 reply 길 DoD 없음) → D7 에 `stopConfirmed: false` 답(offload.ts:148) 길도 `event=reply` 진단 줄 하나를 남기는지 단언을 더한다. reply 길 줄에도 `// GUARD:orb523-log-reply` 표지를 달고, D9 위반 주입은 두 GUARD 를 각각 끄는 두 번으로 한다(둘 다 빨강이어야 `INJECTION_FIRED`).
- 메모(레인 참고): #522 사람 멈춤 신호가 검사 · 리뷰 단계 중에 들어와 run 이 cancelled 가 아닌 상태로 끝나는 길이 있는지 orb-522 레인이 확인하고, 있으면 그 길도 덮거나 보고서에 적는다. `src/brains/CLAUDE.md:46` 의 기다림 코드 목록에 `stopped_by_person` 은 메인이 문서 갱신 때 더한다.
