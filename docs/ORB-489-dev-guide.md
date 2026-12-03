# ORB-489 · ORB-501 · ORB-502 · ORB-505 dev-guide - 화면 Minor 묶음 (UAT48 남은 것 + 실사용 의견)

## 요구
- R1 (#489) 보기 전용(viewer) 사람이 저장소가 붙은 프로젝트 화면을 보면, 저장소 구역에 겹쳐 그려지던 세 권한 문장(감시 branch 저장 버튼의 disabledReason '전체 owner 와 이 프로젝트의 owner 만 바꿀 수 있어요' · WatchBranches 의 '감시 branch 는 전체 owner 와 이 프로젝트의 owner 만 바꿀 수 있어요.' · 구역의 WHY_MANAGE)이 **합쳐 한 번만** 보이고, 그 한 줄이 누가 바꿀 수 있는지(프로젝트 owner · 전체 owner)를 말한다. 관리 권한이 있는 사람 화면은 지금과 같다. 화면 역할 계산(manageWhy)과 서버 값(canManageMembers)이 어긋나도 이유가 0줄이 되지 않는다(어느 한쪽이라도 못 바꾸면 한 줄).
- R2 (#501-1) 저장소별 진행 표와 이슈 목록이 같은 앞 이슈 개수를 말한다. 형제 밖 앞 이슈가 읽기 상한(20)을 넘어 **아예 읽지 않은** 막힘 줄에서도 진행 표의 '외 N개' 가 목록 WaitChip(waitText 규칙)과 같은 수이고, 못 읽은 것은 지금처럼 '확인 못 함' 으로 따로 알린다(fail-closed 유지). 수 규칙은 한 곳(lib)에서 함께 쓴다.
- R3 (#501-2) `test/web/orb499-minor.test.ts` 의 권한 이유 중복 시험이 렌더 결과의 이유 **문장 수**를 센다 - 같은 이유 문장이 두 번 그려지면 빨개진다.
- R4 (#501-3) `docs/ORB-488-dev-guide.md` 의 '범위 밖' 이 합친 뒤 사실과 맞다(R7 '먼저:' 를 범위 밖이라 적지 않는다).
- R5 (#502-1) 진행 표가 형제 밖 앞 이슈를 **실제로 읽는 동안**(요청이 나가 있음)에는 '? 확인 못 함' · '앞 이슈를 확인하지 못했어요' 대신 읽는 중임을 보인다. 읽기에 **실패했거나, 상한 초과로 읽기를 시작하지 않았으면** '확인 못 함' 이 보인다(읽는 중이 영원히 남지 않는다). 읽는 중에 묶음 표지가 진행 중 · 기다림으로 내려가지 않는다. 하위 이슈 목록을 다시 읽는 동안(`q.refreshing` - 「진행 다시 읽기」 · bumpChange)도 읽는 중이다: 지난 읽기 결과를 그대로 두거나 읽는 중으로 보이고, 그 사이 '? 확인 못 함' 이 깜빡이지 않는다. 단, 다시 읽기가 실제로 실패하면(응답 실패 · 15초 넘김) fail-closed 로 「확인 못 함」이 맞다(리뷰 6회차 기각 근거). 읽는 중에는 줄 표지 · 묶음 표지 어디에도 '? 확인 못 함'(PROGRESS_STATUS.unknown)이 없다.
- R6 (#502-2) 이슈 목록의 '❗ 먼저:' 표지가 좁은 칸(192px)에서도 '외 N개' 가 잘리지 않는다 - 제목만 줄이고 '외 N개' 는 글로 남거나 줄바꿈한다. 전체 글이 title 풍선말에만 있지 않다.
- R7 (#502-3) merge 결정 카드의 「merge는 나중에 · 승인만 적용해 두기」 글자형 버튼의 누를 영역이 24×24px 이상이다(ui-copy 최소 크기).
- R8 (#505) 에이전트 화면 「설정」 상자가 1280 · 1920 에서 반쪽만 차지해 오른쪽이 비지 않는다 - 넓은 폭(lg 이상)에서 두 칸 grid(왼쪽 보고 대상, 오른쪽 스위치). 보고 대상 양식은 그 칸 폭을 넘어 전폭으로 늘지 않는다(옛 max-w-md 의도 유지). 비담당의 '새 이슈 스스로 가져오기 · 끔' 별도 KV 줄은 없애고, 스스로 가져오기는 담당만 작동한다는 설명(pickupHint)은 오른쪽 스위치 칸 안 한 줄 안내로 남긴다(정보는 잃지 않음). 보고 대상 저장 · 바로 시작 스위치 · 지침 · 모델 편집 · 충돌 안내 동작은 그대로. 768 · 360 에서는 한 줄로 쌓인다.

## 결정과 가정
- 가정 A1 (#505 방향): 넓은 폭(lg 이상)에서 설정 상자 위쪽을 두 칸 grid 로 - 왼쪽 「보고 대상」, 오른쪽 「가져온 이슈 바로 시작」(비담당) 또는 「스스로 가져오기 · 바로 시작」(담당) 스위치. 지침 · 모델 편집은 그 아래 전폭 그대로. 비담당의 읽기 전용 스스로 가져오기 줄은 스위치 칸 안 한 줄 안내로 합친다. 근거: 사용자 의견 "밑에 있는걸 가지고 오던가". 틀리면 org.tsx 배치만 바뀐다.
- 가정 A2 (#489): 권한 한 줄은 「저장소」 구역 위에 두고, WatchBranches 는 부모가 그 줄을 그릴 때만 자기 이유 글을 그리지 않는다(prop 으로 끔 - 단독 렌더의 ORB-243 거절 안내는 그대로). 감시 branch 저장 버튼의 disabledReason 은 그 한 줄을 aria-describedby 로 가리킨다. 비관리자에게는 RepoBranch · RepoAgent 의 details 가 원래 없다(projects.tsx 그대로).
- 가정 A3 (#502-1): '읽는 중' 표지는 기존 읽는 중 표지 꼴(`StateBadge`/muted 글 '읽는 중')을 쓴다 - 새 색 · 기호를 만들지 않는다.
- 결정: 서버 응답 모양 · 판정 의미는 바꾸지 않는다(화면만). 루트 규칙 - 판정 글 · 오류 코드는 그대로.

## 범위 밖
- 반증 2회차가 찾은 두 막힘(목록 다시 읽기 중 확인 못 함 · 읽는 중 '? 확인 못 함' 표지)은 R5 · D5 에 반영했다(반증은 2회로 끝 - 승인 요약에 남김). 남은 notes: 목록(dir.work 포함)과 진행 표의 known 차이로 수가 다시 갈릴 수 있음(원문 '표시 수만' 범위라 막힘 아님) · D4 정규식 약함(nit).
- 반증 1회차(2026-12-03)가 찾은 다섯 막힘은 R1 · R2 · R5 · R8 · D3 · D4 와 lane files 에 반영했다.
- 넓은 폭 전체 재디자인, 다른 화면의 설정 상자. N-40 기대문(사람 결정). #478 · #486 · #490~#492.

## 설계
- 레인 ↔ 이슈: lane `orb-501`(ORB-501 + ORB-502 - 같은 `work-progress.ts` · `work.tsx` 진행 표를 고침) · lane `orb-489`(ORB-489, `projects.tsx`) · lane `orb-505`(ORB-505, `org.tsx`). 파일이 겹치지 않는다.
- R2/R5: `ui/src/lib/work-progress.ts:repoProgress` · `progressRow` 와 `ui/src/pages/work.tsx` 진행 표(앞 이슈를 확인하지 못했어요 줄). 외부 앞 이슈 읽기 상태(읽는 중 / 실패 / 상한 초과)를 구분해 넘기고 개수는 목록의 `WaitChip` 셈과 같은 규칙으로.
- R6: `ui/src/components/work-wait.tsx:WaitChip` - 제목 부분만 `truncate`, '외 N개' 는 줄이지 않는 별도 span(`shrink-0`).
- R7: `ui/src/components/one-act.tsx` 또는 `approval-decision.tsx` 의 applyOnly 글자형 버튼 - `min-h-6`(24px) + 세로 여백. 다른 글자형 버튼 공용 꼴이 있으면 그것을 쓴다.
- R1: `ui/src/pages/projects.tsx` 저장소 구역(`RepoBranch` · `WatchBranches` · `RepoAgent` · `<Why why={manageWhy} />`).
- R8: `ui/src/pages/org.tsx:AgentPage` 의 `<Section title="설정">` · `ReportsToEditor`(`max-w-md`) · `PickupSwitches`.
- 함정: s4 소스 모양 시험은 `ui("pages/org.tsx")` · `screen("pages/org.tsx")` 처럼 짧은 경로로도 읽는다 → `grep -rln "org.tsx\|projects.tsx\|work.tsx\|work-wait\|one-act\|work-progress\|work-links" test` 로 찾는다. 알려진 것: #505 = bm-w6-gate:270(max-w-md 고정 - 의도 '양식이 전폭으로 늘지 않음' 을 두 칸 grid 단언으로 옮긴다) · uat40-minor-ui:133-134(ORB-153 비담당 설명 - 설명 문구는 남기므로 위치만) · orb240-pickup-switch:62(KV 줄 원문 - 새 자리로) · orb329-small-words:38(pickupHint 상수 유지), #489 = orb184-185-ui:274-279(WatchBranches 단독 거절 안내 유지), #502 = orb477-ui · orb477-progress · orb469-ui(WaitChip). 옛 단언을 지울 때는 같은 의도를 새 단언으로 옮기고 report 에 짝을 적는다(약화 금지). 화면 글 해요체 · 긴 줄표 금지. `web/` 다시 빌드는 측정 · 순번 끝난 뒤 메인이.
- 진행 표 읽기 상태: `work.tsx:useExternalProgress` 가 지금 읽는 중 · 상한 초과 · 실패를 모두 undefined 로 준다 → 세 상태를 구분해 돌려주게 하고(예: {state: 'reading'|'failed'|'skipped', …}), ProgressTable 이 reading 만 '읽는 중', 나머지는 '확인 못 함'.

## DoD
- D1 (R1) viewer 렌더에서 저장소 구역의 세 권한 문장 합계가 1번(고치기 전 3번 - 빨강 먼저 확인)이고 그 줄에 'owner' 가 있다 · owner 렌더에는 0번 · manageWhy=null 이고 canManageMembers=false 여도 1번 - 새 시험 `test/web/orb489-viewer-why.test.ts` · 전체 viewer(WHY_VIEWER)와 '전체 approver + 프로젝트 viewer'(WHY_MANAGE) 둘 다 렌더
- D2 (R2) 형제 밖 앞 이슈 21개(상한 초과) + 막힘 줄에서 진행 표 줄의 남은 수와 목록 waitText 의 '외 N개' 가 같고 '확인 못 함' 안내가 남는다 - 새 시험 `test/web/orb501-progress-count.test.ts`
- D3 (R3) 강화한 `orb499-minor` 시험이 통과한다 · D3b 위반 주입: work.tsx 의 ecm-why 줄 옆에 같은 이유를 한 번 더 그린 사본에서 그 시험이 실패한다(사본 → 주입 → 실행 → 되돌림)
- D3b (R3) 위반 주입 - ecm-why 이유를 한 번 더 그린 사본에서 orb499-minor 가 빨개진다(고치기 전에는 놓친다)
- D4 (R4) `docs/ORB-488-dev-guide.md` '범위 밖' 구역에 '#499 Minor 묶음' · "'먼저:'" 가 범위 밖으로 남아 있지 않다(고치기 전 BAD)
- D5 (R5) 실제 훅 경로(readExternal 대역)로 세 상태: 읽는 중이면 그 줄 '읽는 중' + '확인하지 못했어요' 없음 + 묶음 표지가 진행 중 · 기다림으로 안 내려감 / 실패면 '확인 못 함' / 상한 초과(읽기 시작 안 함)면 '확인 못 함'(읽는 중 아님) - 새 시험 `test/web/orb502-progress-reading.test.ts` · 읽는 중에는 줄 · 묶음 표지에 '? 확인 못 함' 이 없다 · 목록 다시 읽기(refreshing) 중에도 '? 확인 못 함' 이 없다
- D6 (R6, R7) WaitChip 의 '외 N개' 가 말줄임 요소 밖에 있고 · applyOnly 버튼에 24px 이상 크기 꼴이 있다 - 새 시험 `test/web/orb502-chip-target.test.ts`
- D7 (R8) 담당 · 비담당 렌더 둘 다: 설정 상자 위쪽이 lg 두 칸 grid · 보고 대상 양식이 그 칸 안(전폭으로 안 늘어남) · 비담당에 별도 '새 이슈 스스로 가져오기' KV 줄 없음 + pickupHint 설명은 1번 · select#agent-reports-to · '보고 대상 저장' · 바로 시작 스위치 · 지침 · 모델 편집이 그대로 있다 - 새 시험 `test/web/orb505-agent-settings.test.ts` + 옮긴 기존 시험(bm-w6-gate · uat40-minor-ui · orb240 · orb329) 통과
- D8 (R1, R5, R6, R7, R8) 사람 확인: 실제 화면(1920 · 1280 · 768 · 360 · 다크)에서 다섯 곳을 본다 - human

## 리스크
- s4 소스 모양 시험이 org · projects · work 화면의 특정 꼴을 박아 두었다 → 레인이 먼저 grep 해 읽는다. 게이트 s4 통째.
- 진행 표 읽는 중 / 실패 구분이 fail-closed 를 약하게 만들면 안 된다 - 실패는 여전히 '확인 못 함'.
