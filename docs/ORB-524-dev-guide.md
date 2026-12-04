# ORB-524 · 525 · 526 · 527 · 528 - UAT49 2회차 화면 Minor 묶음

- ORB-524: 모니터링 이슈 제목 '… …' 자리표가 카드 제목 밖 여러 자리에서 안 접힘
- ORB-525: 일관성 남은 것 - 결정 대기 색 · 끝난 실행 낱말 · 고르기 상자 꼴 · 배포 대상 추가 마법사
- ORB-526: 에이전트 설정 - 모델 고르기 반쪽 · ops 에이전트에 늘 '소스를 추가해 주세요'
- ORB-527: 옛 낱말 남음 - 착수 · 리드 · 집기 · handoff
- ORB-528: 같은 안내가 두 번 보이는 곳 넷

1회차 가이드 `docs/ORB-508-dev-guide.md` 의 #509-5(R9) · #510 · #514 남은 부분이다. 공용 상태 표(`ui/src/lib/labels.ts:6` `SHARED_STATUS`) · `NativeSelect`(`ui/src/components/ui/native-select.tsx`) · 말투 시험(`test/web/orb340-terms.test.ts`)은 이미 있다.

## 가정
- A1 (#524 이슈 본문) 프로젝트 상세 「이슈」 줄(`ui/src/pages/projects.tsx:427`)도 접는 대상이다. UAT 보고서도 "사람이 가를 일"로 남겼다(`D:/orbit-uat49/runs/2026-12-04-uat2/out/design-1-report.md:45`). 이 가정이 틀리면 projects.tsx:427 한 줄만 되돌린다.
- A2 (#524) "이슈 제목을 그리는 모든 자리"는 이슈 본문의 여섯 자리 + 같은 꼴로 이슈 제목을 그대로 그리는 자리(아래 표 B)까지다. 홈 피드 줄(`home.tsx:346` · `:425`)은 이슈 제목이 아니라 알림 · 결정 줄 제목이고, 카드 제목 안은 #519 범위라 뺀다.
- A3 (#527) 메모리 종류 이름표 'handoff' 는 「handoff 문서」로 바꾼다. 화면 구역 제목(`memory.tsx:239` 「handoff 문서」) · CLI 도움말(`test/cli/fixtures/help-all.txt:38`)과 같은 이름이고, 구역 설명 "다음 사람·모델에게 이어받을 일을 남겨요"가 풀이다. '인계 문서'는 옛 용어 목록에 있어 쓰지 않는다(`test/web/orb340-terms.test.ts:171` `OLD`). 다른 갈래('이어받기 문서(handoff)')는 승인 때 사람이 고르면 바꾼다.
- A4 (#527 낱말 표) 리드 → 그 자리의 실제 뜻으로 쓴다. 카드 본문 줄 '집은 리드: X · 일할 담당: Y'(`src/delegate/start-card.ts:254`)는 이슈 화면이 이미 쓰는 「가져온 에이전트」(`test/web/orb288-pickup.test.ts:72`)와 맞춰 '가져온 에이전트: X · 담당: Y' 로 보인다. '가져온 담당: X · 담당: Y' 는 같은 낱말이 두 뜻이 되어 쓰지 않는다.
- A5 (#525-2) 끝난 실행의 낱말은 '성공' 하나다. 실행 표(`labels.ts:53` `STATE.succeeded` = ✓ 성공)가 실행 기록 · 홈 · 에이전트에서 이미 쓰는 말이고, '완료'(`SHARED_STATUS.done`)는 이슈의 끝난 상태로 남긴다(`labels.ts:18`, `orb510-status-table.test.ts:20`).

## 요구
- R1 모니터링 이슈 제목의 연속 자리표 '… …' 가 아래 자리에서 「…」 하나로 접혀 보인다: 프로젝트 상세 「이슈」 줄 · 하트비트 「최근 깨움」 · 감사 기록 줄 · 모니터링 소스 칸의 이슈 링크 · 이슈 상세 「먼저 끝나야 할 이슈」 고른 목록과 고르기 상자 · ⌘K 「이슈」 묶음(ORB-524).
- R2 같은 꼴 자리(먼저: 기다림 표지 · 하위 이슈 고르기 · 목표 화면 이슈 줄 · 메모리 handoff 대상 고르기 · 저장소 화면 머리 이슈 링크 · 가져갈 앞 이슈 링크)도 같은 함수를 거친다(ORB-524 수정 방향 "모든 자리").
- R3 서버 저장 제목 · 검색 값(`cmdk value`)은 그대로 두고 화면 표시만 접는다(ORB-524, #436).
- R4 하트비트 깨움 줄이 '이슈 가져오기 · 이슈 집기: 모니터링: … …' 처럼 일 이름을 두 번 붙이지 않는다(ORB-524 · 527 겹침).
- R5 '◆ 결정 대기' 표지가 홈 대기열 · 프로젝트 「기다리는 결정」 · 승인 카드 목록 · 에이전트 · 프로젝트 띠에서 같은 색 · 테두리다(ORB-525-1).
- R6 끝난 실행은 하트비트에서도 '✓ 성공' 이다(ORB-525-2, A5).
- R7 화면 소스(`ui/src`)에 맨 `<select>` 가 0곳이다(`components/ui/native-select.tsx` 안쪽만). 모두 꺾쇠 `NativeSelect` 다(ORB-525-3 · 4).
- R8 「배포 대상 추가」 1단계의 「나중에 하기」가 「소스 추가」 · 「실행 환경 추가」처럼 아래 버튼 줄 왼쪽에 있다(ORB-525-3).
- R9 에이전트 「설정」의 모델 · AI 리뷰 모델 칸이 위쪽과 같은 두 칸 격자(lg 부터 두 칸, 768 · 360 한 칸)로 넓은 폭을 채운다(ORB-526-1).
- R10 ops 에이전트의 '서버를 연결하려면 …소스를 추가해 주세요' 안내는 그 에이전트가 맡은 소스가 0개로 확인됐을 때만 보인다. 못 읽음 · 읽는 중 · 손상 행이 있으면 보이지 않는다(ORB-526-2).
- R11 화면 글에서 '착수' · '집기 · 집을 · 집어' · '리드' 가 낱말 표(착수 → 시작, 리드 → 담당 · 가져온 에이전트, 집기 → 가져오기)대로 바뀌고, 다시 들어오면 시험이 빨개진다(ORB-527).
- R12 서버 글 `src/delegate/start-card.ts:141` · `src/heartbeat/reconcile.ts:60`(과 짝인 `:62`)은 viewHash · 판정 · 저장 비교에 묶이지 않았음을 확인했으므로 서버에서 바꾸고, 옛 행은 화면에서 같은 말로 보인다(ORB-527, 근거는 아래 "서버 글 묶임 확인").
- R13 이슈 「담당에게 위임」 보류 결과가 토스트 하나로만 보인다(ORB-528-1).
- R14 만료 · 대체된 카드의 이유가 띠에 한 번만 보이고, 꺼진 버튼은 그 띠 글을 이유로 가리킨다(ORB-528-2, 접근성 유지).
- R15 결정 대기 카드의 「추천」 이유가 「누르면 이렇게 돼요」 단계 글과 같으면 한 번만 보인다(ORB-528-3).
- R16 모니터링 소스 못 읽음 띠의 서버 이유가 이미 '연결 설정에서 … 고쳐 주세요' 라고 하면 둘째 문장 '연결 설정을 고쳐 주세요.' 를 붙이지 않는다. 「연결 설정 열기」는 그대로다(ORB-528-4).
- R17 화면 소스를 고친 커밋에 다시 빌드한 `web/` 이 같이 들어간다(CLAUDE.md Git Conventions). 빌드는 메인이 게이트 전에 한 번 한다.

## 범위 밖
- 카드 제목 안의 자리표(#519, 작업트리 ORB-518-519). 홈 피드 결정 줄 제목 · 「카드 원문 보기」.
- viewHash 에 든 서버 글: 착수 카드 선택지 `START_OPTIONS`(`start-card.ts:31`, `orb340-terms.test.ts:194` 예외) · 카드 본문 '집은 리드 …'(`start-card.ts:254`, `issueApproval` 의 `approvalViewHash` 입력 `src/approvals/approvals.ts:193`). 화면 표에서만 바꾼다.
- 서버의 다른 옛 낱말(24곳, 아래 grep): `start-card.ts:84 · 127 · 251 · 346 · 419 · 465`, `reconcile.ts:231 · 411 · 697`, `pickup-scope.ts:165`, `observe/group.ts:253 · 257`, `brain-permission.ts:111` 등. 이슈가 짚은 두 줄만 바꾼다. 남은 것은 후속 이슈 후보로 보고서에 적는다. 서버 쪽 낱말 시험(`orb340-terms` 서버 검사)에 '착수 · 집기 · 리드' 를 더하지 않는다(더하면 범위 밖 24곳이 한꺼번에 빨개진다).
- 승인 카드 상세가 만료 카드에서 답 칸 전체를 숨기는 것(버튼 · 계획 표시 변경). 이번에는 이유 글 겹침만 없앤다.
- 위임 보류 뒤 상태 띠의 '지난 위임이 보류됐어요 - 이유'(`work.tsx:856`) - 상태 글이라 결과 토스트와 다른 자리다. 사람 확인(D20)에서 겹쳐 보이면 후속.
- 메모리 구역 제목 「handoff 문서」 · 서버 메모리 종류 이름표(`test/memory/memory.test.ts:44`).

## 설계
공통 원칙
- 서버 글 · 오류 코드 · viewHash 글은 말투 때문에 서버에서 바꾸지 않는다. 화면 표에서만(#436, `ui/.claude/docs/reference/ui-copy.md:26`).
- 해요체, 긴 줄표(U+2014) 금지, 통용어(branch · 모니터링 · 메모리 · 모델 · 버튼) 그대로.
- 접기는 기존 `collapseWorkTitle`(`ui/src/lib/work-title.ts:4`) 하나만 쓴다. 이 함수는 '모니터링: ' · '관측: ' 으로 시작하는 제목의 연속 자리표만 접고 다른 제목은 그대로 돌려주므로(`work-title.ts:5`, `test/web/orb509-title.test.ts:10`), 출처(`externalRef`)를 몰라도 모든 이슈 제목에 걸어도 안전하다.
- 시험은 `test/web/orb52N-*.test.ts`. 옛 꼴을 단언하는 기존 시험은 새 꼴로 고치되 약하게 하지 않는다(아래 "기존 시험 영향").

### ORB-524 제목 접기
표 A - 이슈 본문 여섯 자리(지금 원문을 그대로 그림)

| 자리 | 파일:줄 | 지금 | 바꿈 |
|------|--------|------|------|
| 프로젝트 상세 「이슈」 줄 | `ui/src/pages/projects.tsx:427` | `title={w.title}` | `title={collapseWorkTitle(w.title)}` |
| 하트비트 「최근 깨움」 | `ui/src/pages/heartbeat.tsx:258-260` | `reason = hideCodes(w.reason)` 를 그대로, `who.work` 와 접두가 다르면 `${who.work} · ${reason}` | `lib/pickup.ts` 새 순수 함수 `wakeTitle(workName, work, reason)` (아래) |
| 감사 기록 줄 | `ui/src/pages/settings.tsx:48` | `dir.work.find(...)?.title` | `collapseWorkTitle(...)` 로 감싼다(찾았을 때만) |
| 모니터링 소스 칸 이슈 링크 | `ui/src/pages/observe.tsx:428-430` | `title={latest.title}` · `{latest.title}` | 둘 다 `collapseWorkTitle(latest.title)` |
| 「먼저 끝나야 할 이슈」 | `ui/src/pages/work.tsx:1053`(고른 목록 이름) · `:1066`(고르기 상자 선택지) | `x?.title` · `{x.title}` | `collapseWorkTitle` |
| ⌘K 「이슈」 묶음 | `ui/src/components/command-palette.tsx:184` | `title={w.title}>{w.title}` | 보이는 글 · title 둘 다 `collapseWorkTitle(w.title)`. `:182` 검색 값(`value`)은 원문 그대로(R3) |

표 B - 같은 꼴 자리(R2)

| 자리 | 파일:줄 | 바꿈 |
|------|--------|------|
| 기다림 표지 글 '먼저: <제목> 외 N개' | `ui/src/lib/work-links.ts:60` `waitTitle` | `return collapseWorkTitle(title) + waitSuffix(remaining); // GUARD:orb524-fold` - 목록 · 상세 · 진행 표가 모두 이 함수다(`work-links.ts:48`, `work.tsx:1228`) |
| 기다림 표지 칩 | `ui/src/components/work-wait.tsx:22` · `:20` title | `first.title` · `m.waiting.map(x => x.title)` 를 접기 |
| 위임 보류 이유 '먼저 끝나야 할 이슈가 있어요: <제목>' | `ui/src/pages/work.tsx:376` | `xs[0]?.title` 접기 |
| 앞 이슈 목록 링크 | `ui/src/pages/work.tsx:1000` | `{x.title}` 접기 |
| 가져갈 앞 이슈 링크 | `ui/src/pages/work.tsx:681` | `pickup.after.title` 접기 |
| 하위 이슈 목록 · 고르기 | `ui/src/pages/work.tsx:1463` · `:1485` | `c.title` 접기 |
| 목표 화면 이슈 줄 | `ui/src/pages/goals.tsx:50` | `title={collapseWorkTitle(w.title)}` |
| 메모리 handoff 대상 고르기 | `ui/src/pages/memory.tsx:245` | `이슈 · {collapseWorkTitle(w.title)}` |
| 저장소 화면 머리 이슈 링크 | `ui/src/pages/repo.tsx:309` | `asked.title` 접기 |

하트비트 깨움 제목(`lib/pickup.ts`, React 없는 순수 함수)
```ts
/** 깨움 줄 제목(#524 · #527) - 서버 reason 의 '이슈 집기:'(옛 행) · '이슈 가져오기:'(새 행) 접두를 화면 일 이름 하나로 두고 이슈 제목 자리표를 접어요. */
export function wakeTitle(workName: string, work: string, reason: string): string {
  if (reason === "diagnosed" || reason === "PASS") return workName;           // heartbeat.tsx:259 그대로
  const picked = work === "pickup" ? /^이슈 (?:집기|가져오기): ([\s\S]*)$/.exec(reason) : null;
  if (picked) return `${workName}: ${collapseWorkTitle(picked[1]!)}`;
  return reason.startsWith(`${workName}:`) || reason === workName ? reason : `${workName} · ${reason}`; // heartbeat.tsx:260 그대로
}
```
- `heartbeat.tsx:258-260` 은 `const title = wakeTitle(who.work, w.work, hideCodes(w.reason));` 한 줄로. `bm-w7-fixes.test.ts:291`('이슈 가져오기 · 오래 기다린 이슈를 진행해요', 접두 없는 reason)은 그대로 통과해야 한다.
- 서버 reason 은 `src/heartbeat/reconcile.ts:186` 이 `${WORK_LABEL.pickup}: ${title}` 로 만들고 `wakes.reason` 에 저장한다(`src/heartbeat/store.ts:156-158`). 옛 행이 남으므로 화면이 두 접두를 다 받는다.

### ORB-525 일관성
1. 결정 대기 한 꼴(R5)
   - 원인: 홈 · 프로젝트 「기다리는 결정」은 `decisionRows`(`home.tsx:466`, `projects.tsx:10` 이 import)의 `QueueBadge`(`home.tsx:411-413`)를 쓰고, 이것이 `queue-badge`(둥근 테두리, `ui/src/index.css:382-386`) + `queue-badge-open`(보라 바탕, `index.css:387`)을 붙인다. 다른 화면은 `StateBadge k="open"` = `SHARED_STATUS.open`(◆ · info 파랑, `labels.ts:10`).
   - 바꿈: `QueueBadge` 는 `<StateBadge k={state} table={queueStates} text={text} />` 로 클래스를 떼고, 쓰지 않게 된 `.queue-badge` · `.queue-badge-open` 규칙(`index.css:382-387`)을 지운다. `.queue-action`(`:388`)은 남긴다. 머리 개수 표지('결정 대기 N', `home.tsx:758-759`)도 같은 꼴이 된다. 보라 바탕 개수는 사이드바 메뉴 숫자 규칙(`ui-copy.md:84`)이라 이 표지와 다르다.
2. 끝난 실행 '성공'(R6)
   - 원인: 하트비트 깨움 표 `WAKE_STATE.done = SHARED_STATUS.done`(✓ 완료, `heartbeat.tsx:70`). 실행 표는 `STATE.succeeded`(✓ 성공, `labels.ts:53`).
   - 바꿈: `done: STATE.succeeded`. `SHARED_STATUS` 에 '성공' 을 더하지 않는다 - ✓ 가 `done` 과 겹쳐 `orb510-status-table.test.ts:15-17`(한 기호 한 상태)이 깨진다.
3. 맨 `<select>` 0곳(R7) - 지금 16곳(주석 `common.tsx:1101` · 부품 안쪽 `native-select.tsx:23` 제외)

   | 파일:줄 | 칸 | 바꿈 |
   |--------|----|------|
   | `components/deploy-wizard.tsx:327` · `:332` · `:341` · `:346` | 어떻게 닿나요? · 거칠 서버 · 저장소 · 먼저 배포할 대상 | `NativeSelect className="w-full"` + `NativeSelectOption` |
   | `components/param-table.tsx:63` · `:72` | 보낼 값 · 늘 보낼 값 | 같음(`w-full`) |
   | `pages/brains.tsx:97` | Windows 샌드박스 | 같음 |
   | `pages/org.tsx:408` · `:583` · `:595` · `:693` | 보고 대상 · 모델 · AI 리뷰 모델 · 오브 모델 고르기 | 같음 |
   | `pages/projects.tsx:68` · `:128` · `:135` · `:249` | 구성원 역할 · 넣을 사람 · 넣을 역할 · 서비스 고르기 | 같음 |
   - `NativeSelect` 의 `className` 은 바깥 감싸개에 붙고 나머지 속성(id · aria · value · disabled · onChange)은 안쪽 `<select>` 로 간다(`native-select.tsx:14-28`). 기본 폭이 `w-fit` 이라 칸 폭을 채우던 자리는 `className="w-full"` 을 준다.
   - 다 바꾸면 `SELECT_CLASS`(`common.tsx:1102`)를 아무도 쓰지 않는다 → 지우고 각 파일 import 에서도 뺀다(`deploy-wizard.tsx:7` · `param-table.tsx:2` · `brains.tsx:7` · `org.tsx:8` · `projects.tsx:7`).
4. 배포 대상 추가 마법사 「나중에 하기」(R8)
   - 원인: `deploy-wizard.tsx:291-294` 가 모든 단계 맨 위에 「나중에 하기」(완료면 「배포 대상 목록」) 링크를 둔다. 「소스 추가」는 `ConnectWizard` 의 `back`(아래 버튼 줄 왼쪽, `connect-wizard.tsx:49-51`)으로 둔다(`observe-wizard.tsx:615`, `exec-add.tsx:226`).
   - 바꿈: 1단계 `ConnectWizard`(`deploy-wizard.tsx:296`)에 `back={{ label: "나중에 하기", disabled: busy, onClick: () => { location.hash = back; } }}`. 맨 위 줄은 완료(4단계)의 「배포 대상 목록」 링크와 확인 전 대상 안내 글(`:293`)만 남긴다. 2 · 3단계는 지금처럼 「이전」(`:273` `backAction`).

### ORB-526 에이전트 설정
1. 모델 칸 두 칸 격자(R9)
   - 원인: `org.tsx:574` 모델 칸 감싸개의 `[&_select]:max-w-md`(448px) 와 세로 쌓기. 위쪽은 `org.tsx:342` `grid grid-cols-1 items-start gap-x-6 gap-y-4 lg:grid-cols-2`.
   - 바꿈: 감싸개에서 `[&_select]:max-w-md` 를 빼고 `data-testid="agent-brain-editor"` 는 남긴다. 「모델」 칸 + 도움 글(`:583-589`)과 「AI 리뷰 모델」 칸(`:590-603`)을 위쪽과 같은 `grid grid-cols-1 items-start gap-x-6 gap-y-4 lg:grid-cols-2` 안 두 칸으로, 「저장」 버튼은 격자 아래. 두 고르기 상자는 `NativeSelect className="w-full"`(R7 과 같은 일).
2. ops 소스 안내(R10)
   - 원인: `org.tsx:294` 가 `a.role === "ops" && a.status !== "retired"` 만 본다.
   - 근거: 소스 목록 `GET /api/observe/sources?projectId=` 은 줄마다 `agentId` 를 싣고(`src/web/api/observe.ts:56`), 손상 행은 `skipped` 로 센다(`:83` · `:123`). 소스의 담당은 같은 프로젝트 에이전트여야 한다(`:103`).
   - 바꿈: `ui/src/lib/observe.ts` 에 순수 함수
     ```ts
     /** ops 에이전트 화면의 '소스를 추가해 주세요' - 맡은 소스가 0개로 확인됐을 때만(#526). 못 읽음 · 읽는 중 · 손상 행이 있으면 말하지 않아요. */
     export function needsSourceHint(read: { data?: { sources: readonly { agentId: string }[]; skipped?: number }; error?: unknown }, agentId: string): boolean {
       if (read.error || !read.data || (read.data.skipped ?? 0) > 0) return false;
       return !read.data.sources.some((s) => s.agentId === agentId); // GUARD:orb526-hint
     }
     ```
     `AgentPage` 는 `a.role === "ops" && a.status !== "retired" && a.projectId` 일 때만 `useApi("/api/observe/sources?projectId=" + enc(a.projectId))` 를 읽고 `needsSourceHint(...)` 가 참일 때만 `Notice` 를 그린다. 프로젝트 없는 ops 는 소스를 가질 수 없으므로(`observe.ts:103`) 지금처럼 보인다.
   - 모름: 소스 목록을 읽는 권한(viewer 등)이 없을 때 응답이 403 인지 빈 목록인지는 코드로 확인하지 못했다. 403 이면 `error` 라 안 보이고, 빈 목록이면 보인다 - 사람 확인 D20 에서 viewer 로 본다.

### ORB-527 옛 낱말
화면 글(낱말 표대로)

| 파일:줄 | 지금 | 바꿈 |
|--------|------|------|
| `ui/src/lib/labels.ts:210` | `"delegate-start": "위임 착수"` | `"위임 시작"` |
| `ui/src/pages/org.tsx:464` | `"켬(착수 카드 없이)" : "끔(착수는 카드로)"` | `"켬(시작 카드 없이)" : "끔(시작은 카드로)"` |
| `ui/src/lib/card-text.ts:282` | 대체 글 '가져온 리드: $1 · 담당: $2 - …' | '가져온 에이전트: $1 · 담당: $2 - 담당은 바꾸지 않았어요'(A4). `:281` 의 `startsWith("집은 리드: ")` 는 서버 원문 비교라 그대로 |
| `ui/src/components/create-dialogs.tsx:104` | '할 일 - 담당이 집을 수 있음' | '할 일 - 담당이 가져갈 수 있어요' |
| `ui/src/components/create-dialogs.tsx:356` | '…담당 에이전트가 집어 위임할 수 있어요…' | '…담당 에이전트가 가져가 위임할 수 있어요…' |
| `ui/src/pages/work.tsx:233` | '…'할 일'을 집어 갈 수 있어요.' | '…'할 일'을 가져갈 수 있어요.' |
| `ui/src/pages/memory.tsx:34` | `handoff: { label: "handoff", … }` | `label: "handoff 문서"`(A3) |
| `ui/src/lib/card-text.ts:185-189` `applyResultText` | 착수 카드 적용 결과를 서버 글 그대로 | `kind === "delegate-start"` 면 옛 글 '착수 대기열에 넣었어요 - 다음 하트비트 틱에 시작해요' 를 새 서버 글로 바꿔 보인다(옛 행, `UNATTENDED_APPLIED` 꼴) |
| 하트비트 깨움 제목 | '이슈 가져오기 · 이슈 집기: …' | R4 `wakeTitle`(ORB-524 절) |

서버 글 묶임 확인(R12)
- `src/delegate/start-card.ts:141` (apply 의 반환 글)
  - 승인 종류의 `apply` 반환은 `approvals.apply_result` 칸과 감사 `approval.apply` 의 `result` 로 저장된다(`src/approvals/approvals.ts:356-358`). viewHash 입력은 kind · subjectKey · projectId · title · body · options · recommend · payload 뿐이다(`approvals.ts:193`). 이 글을 글자 그대로 다시 비교하는 서버 코드는 없다(`grep "착수 대기열"`: `start-card.ts:31` 선택지 · `:141` 뿐, `applyResult` 를 읽는 곳은 `src/memory/memory.ts:525` 의 메모리 본문 이어 붙이기 하나). 화면은 `ui/src/lib/decision.ts:383` `applyResultText` 로 보인다.
  - → 묶이지 않았다. 서버에서 '시작 대기열에 넣었어요 - 다음 정기 확인 때 시작해요' 로 바꾼다(정기 확인은 `card-text.ts:314` 이 이미 쓰는 말). 옛 행은 `applyResultText` 표로 같은 말로 보인다. 저장된 옛 글을 다시 쓰지 않는다(`ui-copy.md:53`).
- `src/heartbeat/reconcile.ts:60` `WORK_LABEL.pickup`('이슈 집기') · `:62` `WORK_SUBJECT.pickup`('이슈 집기가')
  - `WORK_LABEL.pickup` 은 깨움 reason(`reconcile.ts:186`)으로 `wakes.reason` 에 저장되고(`store.ts:156-158`), 위임 일꾼의 `reason`(`reconcile.ts:439`) → 감사 `delegate.start` 의 `reason`(`src/delegate/delegate.ts:336`)으로 간다. 깨움의 중복 막기는 `state_key`(`key` 에서, `store.ts:150`)라 reason 과 무관하다. 착수 카드 본문 · 제목에는 들지 않는다(`start-card.ts:177-200` - `o.reason` 을 본문에 쓰지 않음). `WORK_SUBJECT` 는 알림 제목(`reconcile.ts:591`)만.
  - → 묶이지 않았다. `pickup: "이슈 가져오기"` · `pickup: "이슈 가져오기가"` 로 바꾼다. 하트비트 화면 이름(`ui/src/lib/pickup.ts:88` `WAKE_WORK.pickup = "이슈 가져오기"`)과 같아진다. 옛 행은 `wakeTitle` 이 받는다.
  - 서버 시험 `test/heartbeat/pickup.test.ts:84`(`이슈 집기: ${item.title}`) · `:126`(`/: 이슈 집기가 끝나지 못했어요$/`)을 새 글로 고친다(약하게 하지 않음, s3 조각).

말 시험(재진입 막기)
- `test/web/orb340-terms.test.ts` 에 화면 전용 규칙을 더한다. `OLD`(`:171`)는 서버 검사(`:249`)와 같이 쓰므로 건드리지 않고, 화면 검사(`:236`)에만 거는 `UI_OLD = /착수|집기|집[을어은]|(?<![가-힣])리드/` 를 `oldTermHits` 에 선택 인자로 준다. `functional`(`:124-128`)이 비교 문자열 · 표 열쇠를 이미 넘기므로 `card-text.ts:281` · `:314` 열쇠는 걸리지 않는다. reject 시험 하나: 'UI_OLD 가 "위임 착수" · "집은 리드" 를 잡고, 표 열쇠 · startsWith 비교 · 주석은 넘긴다'.
- `handoff` 는 한글이 없는 글이라 검사기가 보지 않는다(`:223`). `orb527-words` 에서 `memory.tsx` 의 이름표를 직접 단언한다.
- `orb432-voice` 에는 더하지 않는다 - 말투(해요체 · 금지 무늬) 시험이고 낱말 목록은 `orb340-terms` 가 맡는다(`ui-copy.md:20`).

### ORB-528 한 번만
1. 위임 보류(R13)
   - 원인: `ActionButton` 은 `ok` 결과를 버튼 아래 결과 줄(`common.tsx:567` `setResult` → `:614-616`)과 토스트(`:568-570`) 둘에 그린다. 위임 버튼이 `ok={(r) => r.status === "running" ? … : heldToast(r.hold)}`(`work.tsx:443`).
   - 바꿈: `ActionButton` 에 `toastOnly?: boolean` - "결과를 토스트로만 알려요. 버튼 아래 결과 줄은 그리지 않아요(#528). 실패 줄은 그대로". 성공 줄 `setResult(toastOnly ? null : typeof m === "string" ? { text: m, tone: "ok" } : m); // GUARD:orb528-once`. 위임 버튼(`work.tsx:443` 의 `ActionButton`)에 `toastOnly`. 다른 `ActionButton` 은 그대로.
2. 만료 · 대체 카드(R14)
   - 원인: 띠 글 "이 카드는 끝났어요. " + `endedView.text`(`ui/src/pages/approvals.tsx:171`)와 답 칸의 꺼진 버튼 이유 `approvalDecisionWhy` → `endedCardView(card).text`(`ui/src/lib/one-act-card.ts:61-62`, `one-act.tsx:245` `Why`)가 같은 이유를 두 번 말한다.
   - 바꿈: `approvals.tsx` 띠의 이유 글을 `<span id={endedReasonId}>` 로 감싸고, 끝난 카드면 답 칸(`ApprovalDecision`, `approval-decision.tsx:138-140`)에 `disabledReason={primary.disabledReason}` · `disabledReasonId={endedReasonId}` 를 준다. `DecidePanel` 은 이미 `disabledReasonId` 가 있으면 자기 `Why` 를 그리지 않고 버튼 `aria-describedby` 를 그 id 로 둔다(`one-act.tsx:142-145` · `:245`, `repo.tsx:440` 이 같은 길). 판정(`approvalDecisionWhy`)은 바꾸지 않는다.
3. 추천 이유 겹침(R15)
   - 원인: 추천 이유 `reasonText(effectText(추천 답의 effect))`(`approval-decision.tsx:143`)와 계획의 적용 단계 `effectText(selectedEffect)`(`:102`)가 같은 답이면 같은 글이다. `DecidePanel` 이 둘 다 그린다(`one-act.tsx:226-233`).
   - 바꿈: `one-act.tsx:229` 의 이유 줄을 `recommendation.reason && !choice.plan.some((line) => line.text === recommendation.reason) // GUARD:orb528-rec` 일 때만. 다른 답을 고르면 계획이 바뀌어 이유가 다시 보인다.
   - 모름: UAT 가 본 두 문장('…같은 내용으로 위임을 시작해요')은 화면 소스에 그 글자로 없다(paraphrase). 같은 함수에서 나온 같은 글이라는 판단은 코드 경로 근거다. 레인이 `misc-Z35-live-start-card.png` 와 렌더 시험으로 같은 글인지 확인한다.
4. 없는 컨테이너 띠(R16)
   - 원인: 서버 이유 '컨테이너를 찾지 못했어요. 연결 설정에서 컨테이너 이름을 고쳐 주세요.'(`src/observe/transport.ts:225`) 뒤에 `unreadableNext("settings")` 의 hint '연결 설정을 고쳐 주세요.'(`ui/src/lib/observe.ts:214`)를 `observe.tsx:530` 이 붙인다.
   - 바꿈: `lib/observe.ts` 에 `export const hintRepeats = (reason: string, hint: string): boolean => hint !== "" && /연결 설정에서 .+ 고쳐/.test(reason);` 를 두고 `observe.tsx:530` 은 `!hintRepeats(pr.text, nx.hint)` 일 때만 hint 를 붙인다. 「연결 설정 열기」(`:531-536`)는 그대로. 서버 글은 바꾸지 않는다. `orb367-observe-ui.test.ts:244`(sudo 이유 + hint)는 이유에 '연결 설정에서' 가 없어 그대로 통과한다.

## 작업 항목
- W1 (`orb-524`) `wakeTitle` · `waitTitle` 접기 · 표 A/B 중 이 레인 파일 자리 접기(projects.tsx · observe.tsx 는 W5).
- W2 (`orb-524`) #527 화면 낱말(labels · card-text · create-dialogs · work · memory) · `applyResultText` 옛 글 · 서버 `start-card.ts:141` · `reconcile.ts:60 · 62` · `pickup.test.ts:84 · 126`.
- W3 (`orb-524`) #525-2 하트비트 `WAKE_STATE.done = STATE.succeeded` · #528-1 위임 버튼 `toastOnly`(계약은 아래).
- W4 (`orb-524`) `orb340-terms` 화면 규칙 · 새 시험 `orb524-title` · `orb527-words`.
- W5 (`orb-525`) 맨 select 16곳 → NativeSelect · `SELECT_CLASS` 지우기 · `QueueBadge` 한 꼴 · `index.css` 규칙 지우기 · 배포 마법사 「나중에 하기」 · projects.tsx:427 · observe.tsx:428-430 접기.
- W6 (`orb-525`) #526 모델 두 칸 격자 · `needsSourceHint` · ops 안내 조건 · org.tsx:464 낱말.
- W7 (`orb-525`) #528-1 `ActionButton toastOnly` · #528-4 `hintRepeats` 와 `observe.tsx:530` 호출.
- W8 (`orb-525`) 새 시험 `orb525-select` · `orb526-agent-settings` · `orb528-toast-once`, 기존 시험 고침(아래 목록 중 이 레인 것).
- W9 (`orb-528`) #528-2 끝난 카드 이유 한 번 · #528-3 추천 이유 겹침 · 새 시험 `orb528-once`.
- W10 (메인) 합친 뒤 `npm --prefix ui run build` 한 번 → `web/` · 전체 게이트.

## 레인 나눔
파일 겹침이 기준이다. `org.tsx` 는 #525(고르기) · #526 · #527(:464)이 함께 닿아 `orb-525` 가 혼자 가진다. `heartbeat.tsx` · `pickup.ts` 는 #524 · #525-2 · #527 이 닿아 `orb-524` 가 가진다. `common.tsx` 는 #525(SELECT_CLASS) · #528-1 이 닿아 `orb-525` 가 가진다. `work.tsx` 는 #524 · #527 · #528-1 이 닿아 `orb-524` 가 가진다.

| 레인 | 이슈 | files |
|------|------|-------|
| `orb-524` | #524 · #527 · #525-2 · #528-1(호출 한 줄) | `ui/src/lib/work-links.ts` · `ui/src/lib/pickup.ts` · `ui/src/lib/card-text.ts` · `ui/src/lib/labels.ts` · `ui/src/pages/work.tsx` · `ui/src/pages/heartbeat.tsx` · `ui/src/pages/settings.tsx` · `ui/src/pages/goals.tsx` · `ui/src/pages/memory.tsx` · `ui/src/pages/repo.tsx` · `ui/src/components/command-palette.tsx` · `ui/src/components/work-wait.tsx` · `ui/src/components/create-dialogs.tsx` · `src/heartbeat/reconcile.ts` · `src/delegate/start-card.ts` · `test/web/orb524-title.test.ts` · `test/web/orb527-words.test.ts` · `test/web/orb340-terms.test.ts` · `test/heartbeat/pickup.test.ts` · `test/web/bm-w7-fixes.test.ts` · `test/web/orb301-display.test.ts` · `test/web/orb288-pickup.test.ts` · `test/web/orb509-title.test.ts` |
| `orb-525` | #525-1 · 3 · 4 · #526 · #527(org.tsx:464) · #528-1(부품) · #528-4 · #524(projects.tsx:427 · observe.tsx:428-430) | `ui/src/components/common.tsx` · `ui/src/pages/observe.tsx` · `ui/src/components/deploy-wizard.tsx` · `ui/src/components/param-table.tsx` · `ui/src/pages/brains.tsx` · `ui/src/pages/org.tsx` · `ui/src/pages/projects.tsx` · `ui/src/pages/home.tsx` · `ui/src/index.css` · `ui/src/lib/observe.ts` · `test/web/orb525-select.test.ts` · `test/web/orb526-agent-settings.test.ts` · `test/web/orb528-toast-once.test.ts` · `test/web/bm-w6-gate.test.ts` · `test/web/orb505-agent-settings.test.ts` · `test/web/orb184-185-ui.test.ts` · `test/web/orb-look-r1-ui.test.ts` · `test/web/orb431-jenkins-wizard.test.ts` · `test/web/orb430-home.test.ts` · `test/web/orb367-observe-ui.test.ts` · `test/observe/source-consumers.test.ts` |
| `orb-528` | #528-2 · 3 | `ui/src/pages/approvals.tsx` · `ui/src/components/approval-decision.tsx` · `ui/src/components/one-act.tsx` · `test/web/orb528-once.test.ts` · `test/web/orb254-card-shape.test.ts` |

레인 경계(부르는 쪽 → 받는 쪽, 이름 · 모양은 레인 중에 바꾸지 않는다)
- `orb-524` `work.tsx:443` → `orb-525` `ActionButton` 의 `toastOnly?: boolean`. `orb-525` 가 먼저 prop 을 더한다. 그 전에 `orb-524` 가 쓰면 타입 검사만 잠깐 빨갛다 - 레인은 자기 DoD 만 돌리고 타입 검사는 합친 뒤(D16).
- `orb-525` `projects.tsx:427` → 기존 `collapseWorkTitle`(`work-title.ts:4`, 바꾸지 않음).
- `observe.tsx` 는 #524(`:428-430` 접기)와 #528-4(`:530` `hintRepeats` 호출)가 함께 닿고 `lib/observe.ts`(`needsSourceHint` · `hintRepeats`)와 짝이라 둘 다 `orb-525` 가 가진다.
- 시험은 파일 주인 레인이 쓴다: `projects.tsx` · `observe.tsx` 의 접기는 `orb525-select`, `work.tsx` 위임 버튼의 `toastOnly` 사용은 `orb527-words` 가 단언한다(남의 레인 파일을 단언하지 않는다).
- `orb-528` 은 `common.tsx` 를 건드리지 않는다. `DecidePanel` 의 기존 `disabledReasonId` 만 쓴다.
- `web/` 은 어느 레인도 빌드하지 않는다(R17).

## 기존 시험 영향 (`grep -rl` 로 찾음 - 레인이 새 꼴로 고친다, 약하게 하지 않음)
| 시험 | 바뀌는 단언 | 레인 |
|------|------------|------|
| `test/web/bm-w6-gate.test.ts:273` | `[&_select]:max-w-md" data-testid="agent-brain-editor"` → 두 칸 격자 단언으로 | orb-525 |
| `test/web/bm-w6-gate.test.ts:276-291` | `SELECT_CLASS` 정의 · 맨 select 13곳 이상 → "맨 `<select>` 0곳(native-select.tsx 안쪽만)" 으로. 지금 규칙(모양 하나)보다 강하다 | orb-525 |
| `test/web/orb505-agent-settings.test.ts:72` | `<select id="agent-reports-to"` → `<select[^>]*id="agent-reports-to"`(NativeSelect 가 `data-slot` 을 앞에 둔다) | orb-525 |
| `test/web/orb184-185-ui.test.ts:131` · `:221` · `:242` · `:250` | 가짜 트리의 `byType(tree, "select")` → `"NativeSelect"`(org · projects 고르기) | orb-525 |
| `test/web/orb-look-r1-ui.test.ts:35` | 소스 조각 실행용 `SELECT_CLASS` 받침 → `NativeSelect` · `NativeSelectOption` 받침(또는 require) | orb-525 |
| `test/web/orb431-jenkins-wizard.test.ts:45` | `param-table.tsx` require 흉내에 `@/components/ui/native-select` 추가, `SELECT_CLASS` 빼기 | orb-525 |
| `test/web/orb430-home.test.ts:199-211` | `queue-badge` · `queue-badge-open` 클래스 단언 → 결정 줄 표지가 `SHARED_STATUS.open`(info)이고 특별 클래스가 없음을 단언, 머리 개수 표지는 `text` 로 찾기 | orb-525 |
| `test/web/orb367-observe-ui.test.ts:244` | 그대로 통과(이유에 '연결 설정에서' 없음). 컨테이너 사례는 새 시험에 | orb-525 |
| `test/observe/source-consumers.test.ts:24` | `common` 흉내의 `SELECT_CLASS` 열쇠 - 지워도 되고 남아도 무해(s2) | orb-525 |
| `test/web/bm-w7-fixes.test.ts:291` | 그대로 통과해야 함(접두 없는 reason) | orb-524 |
| `test/web/orb301-display.test.ts:113` · `test/web/orb288-pickup.test.ts:109` | 그대로 통과해야 함(`wakeWho` · `WAKE_STATE` 이름 유지) | orb-524 |
| `test/web/orb509-title.test.ts:18-21` | 그대로 통과해야 함(`collapseWorkTitle(w.title)` 글자 유지). ORB-518-519 레인도 이 파일을 고친다(리스크) | orb-524 |
| `test/heartbeat/pickup.test.ts:84` · `:126` | '이슈 집기' → '이슈 가져오기'(s3) | orb-524 |
| `test/web/orb254-card-shape.test.ts:55` | `recommendation\.reason` 글자 - 새 조건에서도 이 글자가 남게 쓴다 | orb-528 |
| `test/web/orb431-paste-ui.test.ts:864` | 모니터링 마법사 「나중에 하기」 - 배포 마법사와 무관, 그대로 | - |

## DoD
| id | 확인할 것 | 시험 · 프로브 | min_tests | 사람 확인 |
|----|----------|--------------|-----------|----------|
| D1 | (R1, R2, R3, R4) 접기 · 깨움 제목: `waitTitle` 접음 · 자리표 없는 제목 그대로 · `wakeTitle` 옛/새 접두 · 접두 없는 reason 그대로 · 표 A/B 중 `orb-524` 파일 자리가 `collapseWorkTitle` 을 거침(소스 모양) · ⌘K `value` 는 원문 | `test/web/orb524-title.test.ts` | 8 | 아니오 |
| D2 | (R1, R2) 위반 주입 - `GUARD:orb524-fold` 의 `collapseWorkTitle(title)` 을 `title` 로 바꾸면 D1 이 빨강 | sed 주입 | - | 아니오 |
| D3 | (R4, R6, R11, R12) 낱말: labels · org(소스 읽기) · card-text 대체 글 · create-dialogs · work · memory 이름표 'handoff 문서' · `applyResultText` 옛 글 · 서버 `WORK_LABEL`/`WORK_SUBJECT`/`start-card` 새 글 · `WAKE_STATE.done` 이 `STATE.succeeded` · `work.tsx` 위임 버튼이 `toastOnly`(#528-1 호출) | `test/web/orb527-words.test.ts` | 8 | 아니오 |
| D4 | (R11) `orb340-terms` 화면 규칙 `UI_OLD` + reject 시험, 기존 10개 유지 | `test/web/orb340-terms.test.ts` | 12 | 아니오 |
| D5 | (R11) 위반 주입 - `labels.ts` 의 `"위임 시작"` 을 `"위임 착수"` 로 되돌리면 D4 가 빨강 | sed 주입 | - | 아니오 |
| D6 | (R5, R7, R8) 맨 `<select>` 0곳 · `SELECT_CLASS` 없음 · 결정 줄 표지 한 꼴(렌더) · 배포 마법사 1단계 `back` 「나중에 하기」 · 맨 위 줄에 「나중에 하기」 없음 · #524 `projects.tsx:427` · `observe.tsx:428-430` 접기(소스) | `test/web/orb525-select.test.ts` | 7 | 아니오 |
| D7 | (R7) 위반 주입 - `org.tsx` 의 `<NativeSelect id="agent-reports-to"` 를 `<select id="agent-reports-to"` 로 바꾸면 D6 이 빨강 | sed 주입 | - | 아니오 |
| D8 | (R9, R10) 모델 · 리뷰 모델이 `lg:grid-cols-2` 두 칸(렌더, lead · builder · ops) · `max-w-md` 없음 · `needsSourceHint` 6갈래(0개 · 내 소스 있음 · 남의 소스만 · error · 읽는 중 · skipped) · ops 렌더에서 맡은 소스가 있으면 안내 없음 | `test/web/orb526-agent-settings.test.ts` | 6 | 아니오 |
| D9 | (R10) 위반 주입 - `GUARD:orb526-hint` 줄의 조건을 `true` 로 바꾸면 D8 이 빨강 | sed 주입 | - | 아니오 |
| D10 | (R13, R16) `ActionButton toastOnly` 면 결과 줄 없음 · 토스트 한 번 · 실패 줄은 그대로 · `hintRepeats` 컨테이너 이유면 hint 없음, sudo 이유면 있음 · 렌더한 띠에 '연결 설정' 문장이 한 번 | `test/web/orb528-toast-once.test.ts` | 5 | 아니오 |
| D11 | (R13) 위반 주입 - `GUARD:orb528-once` 줄의 `toastOnly ? null : ` 를 지우면 D10 이 빨강 | sed 주입 | - | 아니오 |
| D12 | (R14, R15) 만료 · 대체 카드 상세에서 이유 글이 한 번 · 꺼진 버튼 `aria-describedby` 가 띠 글 id · 추천 이유가 계획 글과 같으면 한 번, 다르면 둘 다 | `test/web/orb528-once.test.ts` | 5 | 아니오 |
| D13 | (R15) 위반 주입 - `GUARD:orb528-rec` 줄의 계획 비교를 지우면 D12 가 빨강 | sed 주입 | - | 아니오 |
| D14 | 기존 화면 시험 고친 것 · 그대로 통과해야 할 것(위 "기존 시험 영향" 표의 test/web 15파일) | 묶어 실행 | 170 | 아니오 |
| D15 | (R12) 서버 하트비트 · 소스 소비 시험(s2 · s3 의 닿는 파일) | `test/heartbeat/pickup.test.ts` · `orb469-pickup-watch` · `orb469-r1` · `test/observe/source-consumers.test.ts` | 22 | 아니오 |
| D16 | 합친 트리 타입 검사(루트 + ui) | `npm run typecheck && npm --prefix ui run typecheck` | - | 아니오 |
| D17 | (R17) 합친 뒤 `web/` 다시 빌드 · 빌드 재현 시험 | `test/web/ui-bundle.test.ts` | 1 | 아니오 |
| D18 | (R11) 합친 뒤 말 규칙(용어 · 말투 · 긴 줄표) | `orb340-terms` · `orb432-voice` · `orb432-long-dash` | 3 | 아니오 |
| D19 | (R1, R5, R7, R8, R9) 1920 · 1280 · 768 · 360 × 밝게 · 어둡게: 프로젝트 화면(결정 대기 한 색 · 구성원 · 저장소 · 배포 꺾쇠) · 에이전트 설정(담당 · 비담당 · ops, 모델 두 칸 → 768 · 360 한 칸) · 배포 대상 추가 1단계 · 하트비트 · 감사 · 모니터링 · ⌘K · 이슈 「먼저 끝나야 할 이슈」 | 브라우저 | - | 예 |
| D20 | (R10, R13, R14, R15, R16) 흐름: 위임 보류(예산 한도) 토스트 한 번 · 만료 배포 카드(deadline · STALE_COMMIT) · 결정 대기 시작 카드 · 없는 컨테이너 띠 · ops(소스 있음 · 없음) · viewer 로 ops 화면 | 실제 데몬 | - | 예 |

## 사람 확인
- 폭: 1920(꽉 찬 창) · 1280 · 768 · 360, 각각 밝게 · 어둡게. 360 · 다크는 헤드리스 Edge CDP. 스크린샷의 주소 · 계정은 가린다.
- 계정: owner · approver · viewer. 에이전트: 담당(lead) · 비담당(builder) · ops(소스 있음 · 없음).
- 증거 비교: `D:/orbit-uat49/runs/2026-12-04-uat2/shots/` 의 같은 화면(`misc-Z35-live-start-card.png` · `design-2-RC2-*` · `Z-02-*`).

## 리스크
- 이웃 레인과 같은 파일
  - ORB-518-519(작업트리 `ORB-518-519`)가 `ui/src/lib/card-text.ts` · `ui/src/pages/work.tsx` · `ui/src/pages/home.tsx` · `ui/src/components/command-palette.tsx` · `src/delegate/start-card.ts` · `test/web/orb509-title.test.ts` 를 고친다(`docs/ORB-518-dev-guide.plan.json` touched). 이 묶음은 그 파일에서 몇 줄만 바꾼다 → 먼저 머지된 쪽에 맞춰 rebase 하고 손댄 줄만 다시 맞춘다.
  - 서버 묶음 ORB-521~530 의 #522(멈춘 위임을 하트비트가 다시 가져감) · #529(시작 카드 만료)가 `src/heartbeat/reconcile.ts` · `src/delegate/start-card.ts` 에 닿을 수 있다(그 가이드는 아직 없어 모름). 이 묶음은 상수 세 줄(`reconcile.ts:60` · `:62`, `start-card.ts:141`)만 바꾼다.
- 서버 글 변경이 저장 비교에 닿음 → 근거(R12)로 묶이지 않음을 확인했다. 옛 행은 화면 표(`wakeTitle` · `applyResultText`)가 받는다. 저장된 옛 글은 다시 쓰지 않는다.
- `NativeSelect` 로 바꾸면 감싸개 `div` 가 하나 늘어 배치 · 렌더 시험이 흔들림 → 폭은 `className="w-full"` 로 지키고, 위 "기존 시험 영향" 표의 시험을 새 꼴로 고친다. 꺾쇠 자리(`pr-8`)만큼 글 폭이 줄어 좁은 칸의 긴 선택지가 잘릴 수 있다 → D19 360 에서 본다.
- `ActionButton toastOnly` 로 결과 줄을 빼면 토스트가 사라진 뒤 결과를 다시 볼 곳이 상태 띠뿐 → 위임 버튼에만 쓴다. 보류 이유는 상태 띠(`work.tsx:856`)에 남는다. 화면 읽기 프로그램은 토스트 영역(live)으로 듣는다 - D20 에서 확인.
- 끝난 카드에서 버튼 이유를 띠 id 로 넘김 → 띠가 그려지지 않는 경로(배포 카드 적용 뒤 `DeployApproval`, `approvals.tsx:163`)에서는 `disabledReasonId` 를 주지 않아 지금처럼 `Why` 가 보인다. 끝난 카드에서만 준다.
- `UI_OLD` 의 '리드' 가 다른 낱말 속에 걸림 → `(?<![가-힣])` 로 앞 글자를 막고 reject 시험으로 '그리드' 같은 글이 걸리지 않음을 본다.
- 결정 대기 보라 바탕을 지움 → 홈 대기열에서 결정 줄이 덜 눈에 띔. 공용 표 한 꼴이 이슈 요구다. 홈 맨 위 줄의 주 버튼(`ui-copy.md:92`)은 그대로라 첫 행동은 여전히 보인다.
- 레인 셋이 한 작업트리에서 동시에 돎 → 레인은 자기 DoD 시험만 돌리고, 타입 검사(D16) · 빌드(D17) · 말 규칙(D18) · 전체 게이트는 메인이 합친 뒤 시험 순번이 orbit 일 때 한 번.

## 반증 반영 (plan-check 1차 BLOCK 4건 · 2026-12-04)
- K1 (#527 '집' 꼴 넷 누락) → 화면 글 `ui/src/lib/confirm.ts:76`(은퇴 확인 '스스로 집지도') · `ui/src/lib/empty.ts:195`(pickupAheadText '먼저 집혀요') · `ui/src/lib/audit-text.ts:61`('위임 대기열 다시 집음') · `:167`('이슈 집음')도 낱말 표대로(가져오기) 바꾼다. 말 시험 `UI_OLD` 는 활용형까지 잡게 넓힌다: `/착수|집기|집[을어은지혀음]|(?<![가-힣])리드/`. 오탐(예: '집중' 등)이 나오면 그 낱말만 예외로 둔다. orb-524 레인 몫(files 에 세 파일 추가).
- K2 (`test/web/uat40-minor-ui.test.ts:138,145` 주인 없음) → orb-525 레인 files 에 더한다. org.tsx:464 의 새 글로 단언을 바꾼다(강도 그대로).
- K3 (#524 이슈 제목 자리 넷 누락) → 같은 접기 함수를 지나게 한다: `ui/src/pages/work.tsx:1232` 진행 표 줄 · `ui/src/pages/memory.tsx:75` 검토 메모리 줄 · `ui/src/pages/skills.tsx:283` 스킬 실행 줄(orb-524 레인, skills.tsx 를 files 에 추가) · `ui/src/pages/approvals.tsx:27` nameOf(orb-528 레인, 이미 그 파일 주인). 그리고 홈 막힘 모니터링 줄 `ui/src/pages/home.tsx:541`(`${p.name} · 모니터링: … …` 꼴)은 ` · ` 뒤 이슈 구간만 접는다(orb-525 레인, home.tsx 주인). D1 소스 단언에 이 다섯 자리를 더한다.
- K4 (#528-4 hint 를 통째로 뺌) → `hintRepeats` 는 hint 가 반복 문장 '연결 설정을 고쳐 주세요.'(owner 갈래)일 때만 뺀다. owner 가 아닌 사람의 hint('전체 owner 에게 연결 설정 확인을 부탁하세요.')는 그대로 둔다. D10 에 비owner 사례(hint 남음)를 더한다.
- 메모: projects.tsx:249 이름표는 '저장소 담당 에이전트 고르기'. 위임 보류가 HOLD 오류로 던져지는 길이 있으면 orb-528/524 레인이 확인해 보고서에 적는다.
