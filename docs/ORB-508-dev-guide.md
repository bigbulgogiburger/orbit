# ORB-508 · 509 · 510 · 511 · 512 · 513 · 514 - UAT49 결함(Major 하나 + Minor 여섯)

- ORB-508 (Major): 사람 검토를 먼저 남기면 「승인하고 main 에 merge」가 꺼짐
- ORB-509: 서버 원문 코드 · 같은 말 되풀이 · 지난 막힘
- ORB-510: 상태 기호 · 낱말 · 버튼 · 고르기 · 빈 상태 · 시각 일관성
- ORB-511: 좁은 폭 잘림 · 배포 진행 막대
- ORB-512: 진단 · 위임 흐름
- ORB-513: 배포 · push 결과와 안내
- ORB-514: 실패 · 권한 안내 중복 · 어긋남

## 요구
- R1 사람 검토 기록을 먼저 남겨도 「승인하고 main 에 merge」 한 번으로 승인 · 적용 · merge 까지 끝난다(ORB-508 인수조건).
- R2 `resolvesHold` 의 `reasons.length > 0` 요구를 바꾼다. reasons 는 모두 이 버튼이 풀 수 있는 것(비어도 됨), blockers 가 있으면 모두 `NO_APPLIED_APPROVAL`, 둘 중 하나는 비어 있지 않을 때만 풀 수 있는 HOLD 다(ORB-508 수정안).
- R3 다른 막힘(`NO_APPLIED_APPROVAL` 이 아닌 blocker, 버튼이 못 푸는 reason)이 있으면 버튼은 지금처럼 꺼지고 이유를 보인다(ORB-508).
- R4 회귀 시험과 위반 주입 시험으로 판정 기본값 HOLD · 다른 막힘이 유지됨을 확인한다(ORB-508, CLAUDE.md HOLD 규칙).
- R5 홈 「막힘·확인 필요」에서 이미 풀린 연결 확인 실패가 빠지고, 프로젝트 최근 실행 줄과 메모리 '직접 실패 원인' 에 원문 `host-unconfirmed` 가 보이지 않는다(ORB-509-1).
- R6 하트비트 최근 깨움 · 결과 칸의 `diagnosed` · `PASS`, 메모리의 `JENKINS_SUCCESS_APP_PENDING` · 「커밋:」 · 「tree:」 가 사람이 읽는 글로 보이고 코드는 작은 표지로만 남는다(ORB-509-2, lib/plain.ts 규칙).
- R7 홈 「지금 · 방금 끝난 일」 실행 줄에 '단계를 확인 못 했어요' 가 한 번만 나오고, '마지막 활동 모름 · 걸린 시간 모름' 과 '12초 전 움직임' 같은 어긋난 말이 한 줄에 같이 붙지 않는다(ORB-509-3).
- R8 「배포 카드 받기」 원격 커밋 안내에 백틱 원문 `` `git fetch origin` `` 이 화면 글로 그대로 나오지 않는다(ORB-509-4, #436 화면 표에서만).
- R9 모니터링 이슈 제목의 지문 자리표 '… …' 원문이 홈 · 목록 · 상세 · 시작 카드 고르기에 보이지 않는다(ORB-509-5). 시작 카드 제목 안은 범위에서 뺌(#519, 아래 "범위 줄임").
- R10 같은 상태는 같은 기호 · 색 · 글, 한 기호는 한 뜻만 갖는다('쉬는 중', ◇, ✕, 끝남 · 완료 · 성공)(ORB-510-1).
- R11 낱말을 지금 기준(위임 · 시작 · 담당 · 가져오기)으로 맞추고 '맡기고' · '착수' · '집은 리드 · 일할 담당' · '이슈 집기 · 할 일 집기' 를 정리하며, worktree · tree 는 처음 나올 때 괄호 풀이를 붙이고 orb340-terms 시험에 더한다(ORB-510-2).
- R12 하트비트 「점검 추가」가 다른 목록 주 버튼과 같은 꼴(보라 채움 · 32px)이다(ORB-510-3).
- R13 배포 칸 고르기 상자가 꺾쇠 아이콘 NativeSelect 이고, 「배포 대상 추가」 「취소」 자리가 「소스 추가」 「나중에 하기」 와 같은 꼴이다(ORB-510-4).
- R14 목표 · 트래커 · 알림 채널 빈 상태에 owner 가 할 수 있는 일의 버튼이 있고, 목표만 쓰던 테두리 상자 꼴이 없다(ORB-510-5, ui-copy.md 81 · 145줄).
- R15 이슈 '한 일' 의 '18:56:11 부터' 와 배포 카드 '접수 · 적용' 시각이 같은 지난 시각 꼴(날짜를 알 수 있는 풍선 포함)이다(ORB-510-6).
- R16 이슈 목록 긴 제목 줄의 둘째 줄(프로젝트 · 종류 · 담당)이 1024 · 1280 에서 너비 0 으로 사라지지 않고, 말줄임이면 전체 글 title 이 있다(ORB-511-1).
- R17 하트비트 「프로젝트별 담당」 둘째 줄이 768 에서 「…」 없이 잘리지 않고 title 이 있다(ORB-511-2).
- R18 사람 · 기록 감사 줄 제목이 360 에서 「…」 없이 잘리지 않고 title 이 있다(ORB-511-3).
- R19 끝난 배포(6/6)의 진행 막대가 끝까지 차고 테마 색을 쓴다(ORB-511-4).
- R20 1920 · 1280 · 1024 · 768 · 360 에서 잘리는 글은 「…」 + 전체 글 title 이거나 줄바꿈이다(ORB-511 인수조건).
- R21 결정 대기 착수 카드가 있는 모니터링 이슈에서 「진단」이 그 카드를 말없이 만료시키지 않는다 - 만료되면 이유와 함께 한 번, 새 카드도 한 번만 나온다(ORB-512-1, 카드 효력 규칙 · 접수 ≠ 적용 그대로).
- R22 진단 동안 위임 안내가 실제 상태(진단 중)와 맞게 보인다(ORB-512-1).
- R23 행동 틀이 0개인 이슈에는 「승인하고 지금 한 번 실행」 · 「승인만 해 두기」 안내가 없다(ORB-512-2).
- R24 방금 끝난 위임 결과와 다음 할 일(결정 카드로 가기)이 접히지 않은 자리에 보인다(ORB-512-3).
- R25 「위임」 시작 몇 초 안에 「실행 중」 줄과 「멈추기」 가 보인다(ORB-512-4).
- R26 「원격으로 push」 가 끝나면 그 자리에 결과(올렸어요 · 원격 main = 커밋)가 남는다(ORB-513-1, D-029).
- R27 push 미리 보기를 읽는 동안 무엇을 기다리는지와 push 버튼이 꺼진 이유가 보인다(ORB-513-2).
- R28 배포 확인 창이 고정 커밋 · job · 응답이 사라지면 다시 보내지 않음을 짧게 말한다(ORB-513-3, D-012).
- R29 배포가 queued · running 일 때 목록 다시 읽기만으로 Jenkins 사용자 이름 · API 토큰 칸이 잠기지 않고, 진짜 잠김 조건은 그대로다(ORB-513-4, D-003 · D-012).
- R30 없는 에이전트 주소는 '찾지 못했어요' 한 꼴만 보이고 '확인 못 함 - 에이전트 상태를 읽지 못했어요' 띠가 같이 나오지 않는다(ORB-514-1).
- R31 홈 「모두 읽음」 결과 문장(성공 · 보류 · 연결 실패)이 버튼 아래 글과 토스트에 두 번 나오지 않는다(ORB-514-2, ui-copy.md 145줄).
- R32 승인 카드 답이 연결 실패로 기록되지 않았을 때 연결 문제라고 말한다(fail-closed 그대로)(ORB-514-3).
- R33 viewer 의 저장소 화면에 꺼진 push 버튼을 누르라는 안내가 없고 권한 안내는 한 번이다(ORB-514-4).
- R34 viewer 에게 에이전트 상태 띠가 '대화로 위임할 수 있어요' 라고 하지 않는다(ORB-514-5).
- R35 화면 소스를 고친 커밋에 다시 빌드한 `web/` 이 같이 들어간다(공통 인수조건, CLAUDE.md Git Conventions).

## 범위 밖
- 카드 viewHash · merge gateHash · push viewHash 에 든 서버 글, 오류 코드(`COMMIT_NOT_ON_REMOTE:` 등) · 판정에 묶인 서버 글을 서버에서 바꾸는 것(#436). 그래서 `src/deploy/card.ts` 와 `src/observe/group.ts`(GUARD:orb367-title) 는 고치지 않는다.
- 판정 기본값 HOLD, 접수 ≠ 적용, 카드 효력 규칙(`startStaleReason` 의 만료 조건, 진단의 `checkoutWork` 점유) 자체를 바꾸는 것.
- worktree · tree 풀이는 처음 나오는 자리의 괄호 풀이와 orb340-terms 시험 항목 추가까지만.
- 이슈 본문에 없는 새 기능. 넓은 폭의 디자인 변경.

## 설계
공통 원칙
- 재현 먼저(헤드리스 Edge, 폭 1920 · 1280 · 1024 · 768 · 360) → 원인 → 고침 → 시험. 원인이 '추정' 으로 적힌 항목(R16 · R18 · R25 · R29)은 재현으로 확인한 쪽만 고친다.
- 서버 코드 → 사람 글은 화면 표(`ui/src/lib/plain.ts` · `run-text.ts` · `deploy-text.ts` · `card-text.ts` · `labels.ts`)에서만 바꾼다(기존 패턴 그대로). 코드는 작은 표지로만.
- 말투는 해요체, 긴 줄표 금지. 통용어는 그대로 쓴다(branch · 모니터링 · 메모리 · 버튼 · 모델). 억지 한글화하지 않는다.
- 시험은 기존 꼴(ui/src 순수 함수 import · 소스 글자 읽기 · esbuild + node:vm 렌더)로 `test/web/orb5NN-*.test.ts` 에 둔다. 기존 시험이 옛 문구를 글자로 단언하면 새 문구로 고치되 약하게 만들지 않는다.

ORB-508 (`ui/src/pages/repo.tsx`, `ui/src/lib/merge-gate.ts`)
- `repo.tsx` 363~368줄 안쪽 계산을 `ui/src/lib/merge-gate.ts` 의 순수 함수 `resolvableHold(gate, { refusal, staleResolvable, requiresHumanReview })` 로 옮기고 repo.tsx 는 그 함수를 부른다(기존 lib 순수 함수 패턴).
- 조건: verdict `HOLD` · refusal 없음 · evidence 있음 · reasons 가 모두 지금 목록(`NO_APPROVAL` · `AI_NOT_APPROVAL` · 조건부 `STALE` · 조건부 `NO_REVIEW` · `AI_REVIEW_FAILED`) 안 · blockers 가 모두 `NO_APPLIED_APPROVAL` · reasons 와 blockers 합이 1개 이상. blockers 줄은 글자 그대로 `&& gate.blockers.every((b) => b.code === "NO_APPLIED_APPROVAL") // GUARD:orb508-hold` 로 쓴다(위반 주입 표지).
- 서버(`src/merge/gate.ts`)는 읽기만 한다. 한 번 누름 흐름(`repoAction` 의 받기 → 적용 → `withMergeRequest`)이 적용 뒤 게이트를 다시 읽어 PASS 가 아니면 merge 하지 않는 것을 확인한다(바꾸지 않음).
- 시험 `test/web/orb508-hold.test.ts`: 통과 2건(reasons 빔 + blockers NO_APPLIED_APPROVAL, reasons NO_APPROVAL + blockers 빔) · 거부 6건(둘 다 빔, 다른 blocker, 못 푸는 reason, evidence 없음, verdict PASS, refusal 있음) · repo.tsx 가 함수를 부르는지 소스 확인.

ORB-509
- R5(범위 줄임 - #518, 아래 참고): 홈 막힘 칸이 연결 확인 실패를 넣는 조건에 '그 소스의 지금 연결 상태가 정상이면 뺀다' 를 더한다(`ui/src/pages/home.tsx`). 원문 `host-unconfirmed` 는 `connect-steps.ts` 표를 거치게 `run-text.ts`(프로젝트 최근 실행) · `memory.tsx`(직접 실패 원인)에서 고친다.
- R6: `diagnosed` · `PASS` · `JENKINS_SUCCESS_APP_PENDING` 를 `plain.ts`(또는 `run-text.ts` 결과 표)에 사람 글로 더하고, 「커밋:」 「tree:」 는 짧은 해시 표지로 보인다(`heartbeat.tsx` · `memory.tsx`). 최종 문구는 레인이 해요체로 정하고 보고서에 적는다.
- R7: `ui/src/lib/activity-view.ts` 의 `unknownStage` 와 `components/activity-stream.tsx` 111줄이 같은 줄에 두 번 붙는 경로를 하나로, '모름' 과 '12초 전 움직임' 이 함께면 아는 쪽 하나만 보인다.
- R8: `deploy-text.ts` 219줄 `COMMIT_NOT_ON_REMOTE` 처리에서 서버 글을 그대로 붙이지 않고 화면 문장을 쓴다(명령은 `<code>` 작은 표지). 서버 `card.ts` 는 그대로(#436).
- R9: 자리표는 서버 `group.ts:321` 이 저장 제목에 넣는다. 화면 표시 함수(`ui/src/lib/work-title.ts`)에서 연속 자리표를 접어 보이고, 홈 · 목록 · 상세 · 시작 카드 고르기가 이 함수를 거치게 한다. 거치지 않는 자리가 다른 레인 파일이면 레인 보고서에 적고 메인이 합친 뒤 잇는다.

ORB-510
- R10: Phase 0 에서 상태 하나 = 기호 · 색 · 글 하나 표를 `ui/src/lib/labels.ts` · `ui/src/components/status-icon.tsx` 에 만든다. 각 레인은 자기 파일의 손 글자 기호(◆ · ○ · ◇ · ✕)를 이 표로 바꾼다. '거절했어요' 는 ✕ 를 쓰지 않는다. 끝난 일은 한 낱말로.
- R11: 이슈 화면 부제 '맡기고' → 위임, 화면 글의 '착수' → 시작(카드 viewHash 에 든 서버 글은 그대로, 화면 표에서만), '집은 리드 · 일할 담당'(`pickup.ts`) · '이슈 집기 · 할 일 집기'(`heartbeat.tsx`) → 가져오기 · 담당. worktree 는 처음 나오는 자리에 '작업 폴더(worktree)' 꼴 풀이(`card-text.ts`), orb340-terms 에 규칙을 더한다.
- R11 예외: 서버 글과 글자까지 맞춰야 하는 문자열(`work.tsx` 305 · 307줄 고정 문구, `card-text.ts` 96~107줄 표의 키, `run-text.ts` 158 · 171줄 표의 키)은 '착수' 가 있어도 건드리지 않는다. 낱말 시험(D9 등)도 이 자리를 예외로 둔다. 바꾸는 것은 화면에 보이는 값 쪽뿐이다.
- R12: `heartbeat.tsx` 438줄 「점검 추가」를 다른 목록 주 버튼과 같은 Button 기본 꼴로(빈 상태 안 버튼 501줄은 ui-copy 규칙 그대로).
- R13: `deploy.tsx` 의 맨 `<select className={SELECT_CLASS}>` 를 공용 NativeSelect 로, 「배포 대상 추가」 「취소」 자리를 「소스 추가」 「나중에 하기」 꼴로.
- R14: `goals.tsx` · `trackers.tsx` · `channels.tsx` 빈 상태에 owner 용 action 버튼(하트비트 빈 상태와 같은 꼴), 목표 테두리 상자 제거. 빈 상태 글은 `ui/src/lib/empty.ts` 표.
- R15: 지난 시각은 기존 `When`(`common.tsx` 75줄, 상대 시각)으로 맞춘다. Phase 0 에서 `When` 이 날짜 포함 풍선(title)을 주는지 확인하고 없으면 더한다. 이슈 '한 일'(`work.tsx`)과 배포 카드 접수 · 적용(`approval-decision.tsx` `DecisionTimes`)이 이것을 쓴다.

ORB-511
- R16 · R18 · R20: `ListRow`(`common.tsx` 925~960줄)의 truncate 상자가 flex 안에서 너비 0 이 되거나 inline-flex 자식 때문에 말줄임이 안 먹는 원인을 재현으로 확인하고, 상자를 block + `min-w-0` 로, 글이 문자열이 아니면 받을 `metaText`(또는 기존 `titleText` 꼴) 로 title 을 준다. bm-fix22 · orb488 소스 모양 시험을 깨지 않는다. 감사 줄(`settings.tsx`)도 같은 길.
- R17: 하트비트 「프로젝트별 담당」 줄이 ListRow 를 쓰면 위 수정으로, 아니면 `heartbeat.tsx` 에서 같은 꼴로.
- R19: `deploy.tsx` `DeployProgress` 의 `value` 가 끝난 배포에서 6이 되게(끝 상태 판단은 view 의 끝 여부로) 하고, 막대 색은 테마 변수(`accent-primary` 가 먹지 않는 브라우저 기본 초록 대신 `[&::-webkit-progress-value]` · `[&::-moz-progress-bar]` 테마 색).

ORB-512 (가정: 카드 효력 규칙 불변)
- 확정 결정이 없어 기본 갈래는 '규칙을 바꾸지 않는다' 다. 진단의 `checkoutWork` 점유와 `startStaleReason` 만료 조건은 그대로 두고, 만료가 일어나면 (1) 만료 이유가 '진단하는 동안 이슈가 진행 중이 되어 이 카드를 닫았어요. 진단이 끝나면 다시 물어요' 꼴로 한 번 보이고 (2) 진단 뒤 다시 내는 카드의 알림은 같은 이슈 · 같은 내용이면 한 번만(알림 dedupeKey) 나오게 한다. 만료 이유 문자열은 GUARD:orb315-status-word 에 묶여 있으니 서버 글을 바꿀지, 화면 표에서 바꿀지는 viewHash · 오류 코드에 묶였는지 확인한 뒤 정한다(묶였으면 화면 표). 다른 갈래(진단이 카드를 만료시키지 않음)는 승인 때 사람이 고르면 바꾼다.
- 손댈 곳: `src/delegate/start-card.ts`, `src/observe/operations.ts`(진단 · 알림), 시험 `test/observe/orb512-diagnose-card.test.ts`(만료 알림 한 번 · 새 카드 한 번 · 적용된 답만 효력).
- R22: 진단 중이면 위임 버튼 이유를 '진단 중이에요. 끝나면 위임할 수 있어요' 꼴로(`work.tsx`).
- R23: `observe.tsx` 800줄 `OBSERVE_DECISION_TEXT` 를 행동 틀이 1개 이상일 때만.
- R24: `work.tsx` 641줄 접힌 「지난 위임 기록」 위에 가장 최근에 끝난 위임 한 건과 다음 할 일 링크를 펼친 채로.
- R25: `beginDelegate` 는 모델 종료를 기다리지 않으므로 화면 쪽(POST 뒤 위임 기록 다시 읽기 · 응답의 runId 로 실행 중 줄을 바로 그리기)이 유력하다. 재현으로 원인을 확인하고, 응답 `{ runId, status }` 로 실행 중 줄과 「멈추기」 를 바로 그린다. 서버 원인이면 `src/web/api/delegate.ts` 만 고친다.

ORB-513 (`ui/src/components/merge-gate.tsx`, `ui/src/components/deploy.tsx`)
- R26: push 성공 응답의 원격 branch · 새 커밋으로 그 자리에 '올렸어요 · 원격 main = <짧은 커밋>' 줄을 남긴다(다음 미리 보기를 읽을 때까지). 자동 재시도 · 자동 push 없음(D-029).
- R27: 미리 보기를 읽는 동안 '원격(<remote>)의 <branch> 를 읽고 있어요' 와 push 버튼 꺼짐 이유를 `Why` 한 줄로(orb265 패턴).
- R28: 배포 확인 창 본문을 '카드에 고정된 커밋 <짧은 커밋> 을 job <이름> 으로 한 번 요청해요. 응답이 사라지면 다시 보내지 않고 조회로 맞춰요.' 꼴 짧은 줄로(D-012 그대로).
- R29: 토큰 칸 `fieldset disabled` 조건에서 목록 다시 읽기(`q.refreshing`)만 뺀다. 진짜 잠김(대상 쓰기 진행 중 · 목록 못 읽음 · 비밀 갱신 대기)은 그대로.

ORB-514
- R30: `org.tsx` 에서 대상이 없음으로 확인되면 읽기 실패 띠를 그리지 않고 '찾지 못했어요' 하나만.
- R31: `home.tsx` 「모두 읽음」 결과는 토스트 하나로(버튼 아래 글은 지움) - ActionButton ok 한 번 패턴.
- R32: `one-act.tsx` 66줄 `NOT_RECORDED_COPY` 를 오류가 `NETWORK_ERROR_TEXT`(api.ts) 꼴 연결 실패면 '연결이 끊겨 기록되지 않았어요. 다시 연결되면 한 번 더 눌러 주세요.' 꼴로. 실패는 실패 그대로(fail-closed).
- R33: `repo.tsx` 307줄 `WHY_VIEWER` 하나만 남기고, viewer 에게 push 버튼을 누르라는 다음 안내(merge-gate.tsx 453줄 꼴)는 숨긴다.
- R34: viewer 에게 상태 띠의 '대화로 위임할 수 있어요' 를 보이지 않는다(`org.tsx`).

R35: 레인은 `web/` 을 빌드하지 않는다(동시에 빌드하면 서로 덮어씀). 메인이 합친 뒤 `npm --prefix ui run build` 한 번, 시험 순번이 orbit 일 때.

## 작업 항목
레인 ↔ 이슈(같은 파일을 여러 이슈가 고쳐 파일 묶음으로 나눴다. 레인 하나가 파일을 혼자 가진다)
- `orb-508` ↔ ORB-508 · ORB-513 · ORB-514-3 · 4 · ORB-509-4 · ORB-510-4 · 6(배포 카드 시각) · ORB-511-4 - 저장소 · merge · push · 배포 파일(repo.tsx · merge-gate · deploy.tsx · one-act · approval-decision)을 이 이슈들이 함께 고친다.
- `orb-512` ↔ ORB-512 · ORB-509-5 · ORB-510-2(이슈 화면 낱말 · worktree 풀이) · ORB-510-6(이슈 '한 일' 시각) - work.tsx · observe.tsx · card-text.ts · work-title.ts 와 서버 진단 · 착수 카드를 함께 고친다.
- `orb-509` ↔ ORB-509-1 · 2 · 3 · ORB-514-2 · ORB-510-1 · 2 · 3(하트비트) · ORB-511-2 - 홈 · 실행 글 · 하트비트 · 메모리 파일(home.tsx · plain.ts · run-text.ts · heartbeat.tsx · pickup.ts)이 겹친다.
- `orb-511` ↔ ORB-511-1 · 3 · ORB-510-1(공용 표 적용) · 5 · ORB-514-1 · 5 - 공용 틀(common.tsx · labels.ts · status-icon.tsx)과 org.tsx · 빈 상태 화면을 함께 고친다.

Phase 0 - 메인이 먼저 구현하고 커밋
- P0-1 상태 표: `ui/src/lib/labels.ts` · `ui/src/components/status-icon.tsx` 에 상태 하나 = 기호 · 색 · 글 하나 표와 헬퍼(R10 바탕). 레인들은 이것을 쓰기만 하고 표 자체는 `orb-511` 만 고친다.
- P0-2 지난 시각: `ui/src/components/common.tsx` `When` 이 날짜 포함 풍선(title)을 주는지 확인하고 없으면 더한다(R15 바탕).

레인별 구성 요소
- `orb-508`: `resolvableHold` 순수 함수 + repo.tsx 호출(R1~R4) · push 결과 줄 · 미리 보기 기다림 이유(R26 · R27) · 배포 확인 창 글 · 토큰 칸 잠김 조건(R28 · R29) · 연결 실패 글 · viewer 안내 한 번(R32 · R33) · 원격 커밋 안내 · NativeSelect · 취소 자리 · 카드 시각 · 진행 막대(R8 · R13 · R15 · R19).
- `orb-512`: 서버 진단 · 착수 카드 만료 이유 · 알림 한 번(R21) · 진단 중 안내 · 행동 틀 0개 안내 숨김 · 방금 끝난 위임 펼침 · 실행 중 줄 바로 그리기(R22~R25) · 제목 자리표 접기(R9) · 이슈 화면 낱말 · worktree 풀이 · '한 일' 시각(R11 · R15).
- `orb-509`: 홈 막힘 칸 · 원문 코드 표(R5 · R6) · 실행 줄 한 번(R7) · 「모두 읽음」 한 번(R31) · 하트비트 상태 기호 · 낱말 · 「점검 추가」 · 담당 줄 잘림(R10 · R11 · R12 · R17).
- `orb-511`: ListRow 말줄임 · title(R16 · R18 · R20) · 상태 표 적용 · 빈 상태 버튼(R10 · R14) · 없는 에이전트 · viewer 띠(R30 · R34).

레인 경계(부르는 쪽 → 받는 쪽)
- `orb-509` · `orb-512` · `orb-508` → `orb-511` 소유의 `ListRow` · `When` · 상태 표(Phase 0 에서 계약 고정, 레인 중에는 모양을 바꾸지 않음).
- `orb-509` 의 `home.tsx` → `orb-512` 의 `work-title.ts` 제목 표시 함수(R9). 함수 이름 · 인자는 `orb-512` 가 처음 정한 뒤 바꾸지 않는다.
- `orb-512` 의 `work.tsx` 위임 버튼 → 서버 `POST /api/work/:id/delegate` 응답 `{ runId, status, hold }`(모양 그대로).
- 레인 밖 기존 시험이 문구 변경으로 깨지면 메인이 합친 뒤 고친다(약하게 하지 않음). `web/` 다시 빌드도 메인이 합친 뒤 한 번.

## DoD
| id | 확인할 것 | 사람 확인 |
|----|----------|----------|
| D1 | (R1, R2, R3, R4) 풀 수 있는 HOLD 순수 함수 - 통과 2건 · 거부 6건 · repo.tsx 가 그 함수를 씀 | 아니오 |
| D2 | (R3, R4) 위반 주입 - blockers 검사를 지우면 D1 이 빨강 | 아니오 |
| D3 | (R26, R27, R28, R29) push 결과 줄 · 미리 보기 기다림 이유 · 배포 확인 창 글 · 토큰 칸 잠김 조건 | 아니오 |
| D4 | (R32, R33) 연결 실패 글 · viewer 권한 안내 한 번 | 아니오 |
| D5 | (R8, R13, R15, R19) 원격 커밋 안내 백틱 없음 · NativeSelect · 취소 자리 · 배포 카드 시각 꼴 · 끝난 배포 막대 | 아니오 |
| D6 | (R21) 진단이 착수 카드를 만료시켜도 이유 한 번 · 새 카드 알림 한 번 · 적용된 답만 효력 | 아니오 |
| D7 | (R22, R23, R24, R25) 진단 중 안내 · 행동 틀 0개 안내 없음 · 방금 끝난 위임 펼침 · 실행 중 줄 바로 | 아니오 |
| D8 | (R9) 제목 자리표 접기 순수 함수 - 자리표 없는 제목은 그대로 · 이슈 목록 · 상세가 함수를 거침 | 아니오 |
| D9 | (R11, R15) 이슈 화면 낱말 · '한 일' 시각 꼴 | 아니오 |
| D10 | (R6) 원문 코드가 사람 글로 - R5 의 풀린 연결 실패 빠짐은 범위에서 뺌(#518, 아래 "범위 줄임") | 아니오 |
| D11 | (R7, R31) 실행 줄 같은 말 한 번 · 「모두 읽음」 결과 한 번 | 아니오 |
| D12 | (R10, R11, R12, R17) 하트비트 상태 기호 · 낱말 · 「점검 추가」 꼴 · 담당 줄 title | 아니오 |
| D13 | (R16, R18, R20) ListRow 말줄임 · 문자열 아닌 글의 title | 아니오 |
| D14 | (R10, R14) 상태 표 한 상태 한 꼴 · 한 기호 한 뜻 · 빈 상태 버튼 · 테두리 상자 없음 | 아니오 |
| D15 | (R30, R34) 없는 에이전트 한 꼴 · viewer 위임 띠 없음 | 아니오 |
| D16 | (R2, R21, R25) 합친 트리 타입 검사 | 아니오 |
| D17 | (R35) 합친 뒤 web 다시 빌드 · 빌드 재현 시험 | 아니오 |
| D18 | (R5, R6, R7, R11) 합친 뒤 말 규칙 시험(용어 · 말투 · 긴 줄표 · 원문 낱말) | 아니오 |
| D19 | (R1, R21, R22, R24, R25, R26, R27) 실제 데몬에서 흐름: 사람 검토 먼저 → 한 번에 merge, 진단 · 위임 · 멈추기, push 결과 | 예 |
| D20 | (R10, R12, R13, R14, R16, R17, R18, R19, R20) 1920 · 1280 · 1024 · 768 · 360 × 밝게 · 어둡게 화면 | 예 |
| D21 | (R9, R15, R28, R29, R30, R31, R32, R33, R34) viewer 계정 · 연결 끊김 · 배포 진행 중 화면 | 예 |

## 리스크
- `resolvableHold` 를 넓혀 HOLD 가 풀리는 길이 생김 → reasons · blockers 둘 다 빈 경우와 다른 blocker 를 거부 시험(D1)과 위반 주입(D2)으로 막고, 서버 게이트가 적용 뒤 다시 판정하는 것은 그대로 둔다. 되돌리기는 함수 한 곳.
- ORB-512 갈래를 사람 결정 없이 '규칙 불변' 으로 정함 → 승인 때 다른 갈래를 고르면 서버 레인만 다시 한다. 카드 효력 · 만료 조건은 손대지 않아 되돌릴 것이 적다.
- 공용 `ListRow` · `When` · 상태 표를 고쳐 다른 화면 배치 · 글이 바뀜 → Phase 0 로 계약을 먼저 고정하고, D20 에서 이웃 화면(저장소 · 승인 · 실행)도 본다. bm-fix22 · orb488 소스 모양 시험을 지킨다.
- 서버 글 변경이 viewHash · 오류 코드에 닿음 → 서버 글은 진단 만료 이유 하나만 후보이고, 묶였으면 화면 표로 돌린다(#436).
- 화면 낱말 변경으로 옛 문구를 단언하는 시험 다수가 깨짐 → 레인 밖 시험은 메인이 합친 뒤 고치고, 약하게 고치지 않는다. 게이트 s4 첫 실패 shard 에서 멈춘다.
- 다른 branch(ORB-506-507)가 `observe.tsx` · `connect-steps.ts` 를 고치고 있어 merge 충돌 가능 → 먼저 머지된 쪽에 맞춰 rebase 하고, 이 레인들은 두 파일에서 필요한 줄만 건드린다.
- 레인 넷이 한 작업트리에서 동시에 돌아 시험이 남의 반쯤 고친 파일을 봄 → 레인은 자기 DoD 만 돌리고, D16~D18 은 합친 뒤 메인이 돈다.

## 반증 메모 (plan-check PASS, 레인이 먼저 볼 것)
- R2(#508): 카드 거절이 적용된 뒤 같은 사람의 더 늦은 사람 검토가 그것을 뒤집어도 서버는 reasons [] + blockers [NO_APPLIED_APPROVAL] 를 낸다. 버튼은 켜지지만 receive 단계 `cardStatusOf(...).kind !== 'open'` 에서 changed 로 끝나 fail-closed 다. D1 에 이 거부 사례(최신 카드가 적용된 거절)를 하나 더한다.
- R5(#509): 홈 막힘 줄은 서버 `src/web/attention.ts`(최근 24시간 failed · held run)에서 온다. 화면이 그 소스의 지금 연결 상태를 받지 못하면 걸러 낼 근거가 없다 - 확인하지 못하면 걸러 내지 말고(지우면 모름이 통과처럼 보임) 이유 글만 사람 말로 바꾸고 보고한다.
- R21(#512): 새 카드 알림은 `issueApproval` 의 dedupeKey 로 나간다. `quiet` 옵션으로 내고 start-card.ts 에서 한 번만 알린다. 만료 문구를 바꾸면 `test/web/orb315-plain-words.test.ts:43` 이 깨진다(레인 밖 - 메인이 합친 뒤 고친다, 약하게 하지 않음).
- R25(#512): `src/web/api/delegate.ts` POST 가 모델 종료까지 기다리는지 먼저 재현으로 확인한다. 기다린다면 시작 기록 뒤 바로 응답하는 쪽으로.
- R11(#510): '맡기 · 집기' 가 남은 create-dialogs.tsx · live-band.tsx · work-draft-card.tsx · budget-view.ts · clarify.ts · setup.ts 는 이번 레인 밖이다. 이슈가 집은 문구만 고친다(범위 밖에 적음).

## 범위 줄임 (2026-12-04, 리뷰 d1~d3 뒤)

- R5 홈 막힘 칸 거르기는 빼요. 화면이 소스 칸(status · lastReadAt · lastProbeAt)만 보고 "풀렸다"고 짐작하면, 지문을 확정하거나 연결을 바꾼 뒤에도 아직 살아 있는 실패를 숨겨요(리뷰 d2 · d3). 열린 화면이 다시 읽지도 않아요. 그래서 연결 확인 실패는 지금처럼 서버 대기열 규칙(최근 24시간)대로 남겨요. 서버가 연결 세대(대상 · 키 · 지문)를 보고 풀림을 판정하는 일은 후속 이슈 #518 로 넘겨요. R5 에서 남는 것은 원문 `host-unconfirmed` 를 사람 말로 바꾸는 것(R6)뿐이에요.
- R9 시작 카드 제목 안의 자리표 접기도 빼요. 카드 payload 에 이슈 제목이 따로 없어서, 화면은 제목 글자만 보고 경계를 짐작해야 해요. 그러면 프로젝트 이름을 바꾸거나, 이름을 고친 뒤 옛 카드를 잘못 접거나, 자리표를 남겨요(리뷰 d1~d3). 그래서 카드 제목은 main 과 같은 원문 표시(`cardTitleText`)로 둬요. 서버가 이슈 제목을 따로 싣는 일은 후속 이슈 #519 로 넘겨요. 이슈 목록 · 상세 · 홈 모니터링 이슈 · 시작 카드 본문의 「이슈」 줄은 그대로 접어요.
- 시험: `orb509-raw-words`(R5 범위) · `orb509-title`(R9 범위)가 줄인 범위를 고정해요.
