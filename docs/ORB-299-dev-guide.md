# ORB-299 — 보기 전용·approver 에게 켜진 단추(일감 상세·관측·트래커·하트비트·예산)

UAT44 사람별 레인 I-15·H-19·Z-35·J-28·하트비트(부수). #244 후속.

## 먼저 최신 main 에서 재현 (24eeb6d, 묶음 C5 머지 뒤)

- 다섯 화면 모두 해당 단추가 권한 판정(`usePermit`/`whyNot`)을 거치지 않았다 — 다른 묶음이 고친 것 없음. 예산은 보기 전용만 숨기고 approver 는 구분하지 않았다.

## 결정 (unattended — 이슈 본문 '작업 범위' 그대로)

- 단추마다 **서버와 같은 판정**으로 끄고, 꺼진 단추 근처에 이유 한 줄(`Why`, #265 방식). 서버 판정은 바꾸지 않았다(fail-closed 그대로).

| 화면 | 단추 | 판정(서버) |
|---|---|---|
| 일감 상세 | 「담당에게 맡기기」·상태 바꾸기 | `decide`(그 프로젝트) — delegate `mustApprove`·`asWorkApprover` |
| 관측 | 「연결·읽기 확인」·「진단」·「카드 만들기」 | `decide` — observe `approve` |
| 트래커 | 「떼기」·평문 http 허용 끄기 | `manage` — tracker `mustManage` |
| 트래커 | 평문 http 허용하기 | `manage` + 토큰이 걸린 트래커면 전체 `owner` — `mustOwnerForPlainToken` |
| 트래커 | 「지금 가져오기」·「연결 확인」·「기능 확인」 | `decide` — tracker `mustApprove` |
| 트래커 | 붙이기 양식 | 관리할 수 있는 프로젝트만, 하나도 없으면 양식 대신 이유 |
| 하트비트 | 「깨우기」 | `decide` — wake `mustApprove` |
| 하트비트 | 정기 점검 켜기·끄기·「점검 더하기」(머리·빈 상태) | `manage` — routines `mustManage`, 고를 프로젝트도 관리할 수 있는 것만 |
| 예산 | 정책 카드 바꾸기·설정 바꾸기·지우기 | 전체 범위는 전체 `owner`, 프로젝트·에이전트 범위는 그 프로젝트 `manage` — budget `mustManage`·`scopeProjectId`(`lib/budget-view.ts policyProjectId`·`policyEditWhy`) |
| 예산 | 새 정책 | '전체' 범위는 전체 owner 만(고르기 칸에서 꺼짐 '(전체 owner 만)', 처음 범위는 프로젝트), 대상은 관리할 수 있는 프로젝트·그 에이전트만, 둘 데가 없으면 「만들기」 이유가 권한 |

- 이유 줄은 한 번씩: 상태 단추 여럿은 이유 한 줄, 트래커 줄은 결정·관리 이유가 같은 말(보기 전용)이면 한 줄. 예산 카드는 바꾸기·지우기 칸 대신 이유 한 줄.
- 일감의 관측 칸(`ObservationNote`)은 프로젝트 id 를 받는다(진단·카드 만들기 판정용).

## 기존 시험을 바꾼 것 (약화 아님)

- `orb208-budget-return`: 예산 화면 흉내 틀에 목록(`useDir`)·권한(`usePermit`)·진짜 `budget-view` 를 넘김(화면이 새로 읽는 것). 단언은 그대로.

## 시험

- `test/web/orb299-permit-buttons.test.ts`(6건) — 예산 정책 범위 판정을 진짜 `whyNot` 으로(owner·approver(프로젝트 owner/approver)·viewer) · 화면마다 해당 단추가 권한 이유로 꺼지고 이유 줄이 있는지(단추를 찾지 못해도 실패).
- 위반 주입 3개 확인: 관측 「연결·읽기 확인」의 `disabled` 를 빼면, 트래커 「떼기」의 `disabled` 를 빼면, 예산 '전체' 고르기 막음을 빼면 각각 실패.

## 실제 화면 확인 (Aside, 임시 홈·4887 포트 — 주인(owner)·결정(approver, shop 프로젝트 approver)·보기(viewer), shop 프로젝트·일감·예산 정책 둘)

- **보기**: 예산 카드 두 장 모두 단추 없이 '보기만 할 수 있는 계정이에요 — …' · 일감 상세 「막힘으로」·「취소로」·「담당에게 맡기기」 꺼짐 + 같은 이유 · 하트비트 「점검 더하기」 두 곳 꺼짐 + `#routine-why` 이유.
- **결정**: 전체 정책 카드 '전체 owner 만 할 수 있어요 — …', shop 정책 카드 '이 프로젝트를 관리하는 사람(프로젝트 owner·전체 owner)만 …' · 새 정책 범위 처음 값 '프로젝트', '전체 (전체 owner 만)' 꺼짐, 「만들기」 꺼짐 + 관리 이유 · 일감 상태 단추는 켜짐(shop 의 approver — 서버도 허용) · 「점검 더하기」 꺼짐 + 관리 이유.
- **주인**: 예산 카드 바꾸기·설정 바꾸기·지우기, 일감 상태 단추, 「점검 더하기」 모두 켜짐(「담당에게 맡기기」는 담당 에이전트가 없어서 꺼짐 — 원래 이유).
- 관측·트래커는 원천·트래커를 만들려면 바깥 연결이 필요해 화면 대신 시험(소스 단언·주입)으로 확인했다. 이 회차 Aside 는 스크린샷 파일을 남기지 않아 측정한 DOM 값으로 적는다.

## Codex 리뷰

- r1: MAJOR 1(확정·수정) — 트래커 「평문 http 허용하기」는 토큰이 걸린 트래커(`tokenEnv`·금고 토큰)면 서버가 전체 owner 도 요구한다(`mustOwnerForPlainToken`). 프로젝트 owner 인 전체 approver 에게 켜져 있었다 — `plainOnWhy = manageWhy ?? (토큰 있음 ? owner 이유 : null)` 로 끄고 막힌 줄에 이유 한 줄. 시험이 그 판정을 보고, 옛 `manageWhy` 로 되돌리면 실패하는 것을 확인.
- r2(델타): PASS — 지적 없음(관련 시험 6건·UI 타입 검사·빌드 도장 확인).

## main 위로 다시 얹기 (2026-11-16, PR #307 충돌 고침)

- `origin/main` 1c45268(#306·#309·#310 등 머지 뒤) 위로 rebase. 충돌은 빌드 결과물 `web/` 뿐 — main 쪽으로 맞춘 뒤 다시 빌드했다.
- 같은 화면 세 곳은 두 쪽 뜻을 다 살린 채 자동으로 합쳐졌다: 일감 상세(main 의 「담당에게 맡기기」 초점 자리 `DELEGATE_START_ID` + 이 이슈의 맡기기 결정 권한), 관측 칸(main 의 모두 멈춤 값 `d.estop` + 이 이슈의 프로젝트 권한 `actWhy`), 하트비트(main 의 `wakeWho` + 이 이슈의 깨우기 권한).
- 최종 tree 에서 Codex 델타 패스를 다시 돌렸다(결과는 caseworker 리뷰 기록·PR 본문).
