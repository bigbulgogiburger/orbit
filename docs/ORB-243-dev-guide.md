# ORB-243 · ORB-246 — 저장소 붙이기: master 가지 저장소 · 경로 오류 문구

이슈 #243·#246 · 가지 `feat/ORB-243-246` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 요구
| # | 요구 | 근거 |
|---|------|------|
| R1 | master 만 있는 저장소를 붙이면 지켜볼 가지가 master 이고 맡기기가 보류되지 않는다 | #243 인수조건 1 |
| R2 | 프로젝트 화면에서 지켜볼 가지를 바꿀 수 있다(권한 없으면 꺼짐+이유) | #243 인수조건 2 |
| R3 | 기본 가지 커밋을 못 찾을 때 문구가 해요체이고 바꾸는 곳으로 가는 길이 있다 | #243 인수조건 3 |
| R4 | 없는 경로·파일·git 아님·커밋 없음 네 경우 각각 한국어 해요체 이유(웹·CLI) | #246 인수조건 1 |
| R5 | git 이 정말 없을 때만 "git 실행 파일을 찾지 못했어요" | #246 인수조건 2 |

## 설계
- **지켜볼 가지 정하기**(`src/org/projects.ts` `linkRepo` → `watchFirstRepo`): 프로젝트에 **처음** 붙는 저장소이고 지켜볼 가지가 기본값 `["main"]` 그대로일 때만, 그 저장소의 지금 가지(HEAD 가 가리키는 가지에 커밋이 있을 때) → 없으면 `main` → `master` 순(`src/runner/git.ts` `watchBranchOf`). main 이면 손대지 않고, 바꾸면 감사 `project.watch`(`from`·`to`·`reason:"first-repo"`). 웹 붙이기·CLI `repo add` 뒤 맞추기(`syncProjects`)·첫 세팅이 모두 `linkRepo` 를 지난다. 사람이 바꾼 값·둘째 저장소는 건드리지 않는다. 안전하지 않은 가지 이름(`validBranches` 거절)은 기본값 그대로.
- **붙이기 창 한 줄**: 가지는 서버가 저장소를 읽어야 알 수 있어 성공 알림에 싣는다 — `붙였어요: <이름> — 지켜볼 가지 master`(`ui/src/components/create-dialogs.tsx`).
- **프로젝트 화면 칸**(`ui/src/pages/projects.tsx` `WatchBranches`): 저장소 칸 아래 입력(쉼표로 여럿)+바꾸기. 전체 owner·프로젝트 owner(`canManageMembers` = 서버 `canManageProject`, PATCH 의 `mustManage` 와 같은 기준)만 켜지고, 아니면 칸·단추 꺼짐 + "지켜볼 가지는 전체 owner 와 이 프로젝트의 owner 만 바꿀 수 있어요". 서버 PATCH(`watchBranches`)는 이미 있었다.
- **맡기기 보류 문구**(`src/delegate/delegate.ts` `baseOf`): `기본 브랜치(main)에서 커밋을 찾지 못했어요 — 저장소에 그 가지가 없다면 프로젝트 화면에서 지켜볼 가지를 바꿔 주세요`. 화면은 `ui/src/lib/setup.ts` `watchHoldHref` 하나로 판정해 일감 화면 맡기기·일감 대화 맡기기 두 곳에 "프로젝트 화면에서 지켜볼 가지 바꾸기" 링크를 붙인다.
- **경로 먼저 보기**(`src/runner/repos.ts` `repoTop`, 웹·CLI 가 같은 `approveRepo`): 없음 `그 경로에 폴더가 없어요: <경로>` / 파일 `폴더가 아니라 파일이에요: <경로>` / git 아님 ``git 저장소가 아니에요 — 폴더에서 `git init` 하거나 저장소 폴더를 골라 주세요`` / 커밋 없음 `커밋이 하나도 없어요 — 첫 커밋 뒤 붙여 주세요`. git 원문은 문구에 넣지 않는다(이 네 경우엔 원문이 더 알려 주는 게 없어 '자세히' 접힘은 만들지 않음). 같은 `rev-parse --show-toplevel` 한 번으로 확인과 꼭대기 경로를 함께 얻는다(git 호출 수 그대로).
- **ENOENT 해석**(`src/runner/git.ts` `gitSpawnError`): 띄우지 못한 ENOENT 는 작업 폴더가 있는지 먼저 본다 — 없으면 `작업 폴더가 없어요: <경로>`, 있을 때만 `git 실행 파일을 찾지 못했어요`(동기·비동기 둘 다).

## 시험 (새 파일 없음 — 샤드 배정 그대로)
- `test/org/projects.test.ts` — master 저장소 → 지켜볼 가지 master·`baseOf` 가 커밋을 잡음·감사, main 저장소는 그대로, HEAD 가 develop 이면 develop·detached 면 master, 사람이 바꾼 값·둘째 저장소 안 건드림, 보류 문구 해요체+안내, 경로 네 경우 BAD_INPUT 해요체·git 원문 없음·프로젝트/승인 안 생김
- `test/runner/cli.test.ts` — `repo add` 네 경우 해요체·git 원문 없음, PATH 비움일 때만 "git 실행 파일을 찾지 못했어요"(없는 경로는 여전히 "폴더가 없어요")
- `test/web/orb187-server.test.ts` — 없는 작업 폴더의 ENOENT 는 "작업 폴더가 없어요"(동기·비동기)
- `test/web/orb184-185-ui.test.ts` — 지켜볼 가지 칸: 관리자 PATCH 본문·그대로/빈 값이면 단추 꺼짐, 권한 없으면 칸·단추 꺼짐+이유, `watchHoldHref`·`parseWatchBranches`, 맡기기 두 곳·붙이기 알림 소스

## 범위 밖
- 이미 `["main"]` 으로 붙어 있는 옛 프로젝트를 자동으로 고치지 않는다(사람이 바꾼 값과 구별할 수 없음) — 프로젝트 화면 칸으로 고친다
- `src/delegate/start-card.ts` 의 다른 반말 문구 · `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md`

## 화면 확인
- 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4790) · Aside repl: 첫 세팅 「저장소 붙이기」에 `/nonexistent/uat43` → 알림 "그 경로에 폴더가 없어요: /nonexistent/uat43"(창 남음) · master 만 있는 저장소 → 알림 "붙였어요: repo-master — 지켜볼 가지 master" · 프로젝트 화면 저장소 칸 아래 "지켜볼 가지 [master] [바꾸기(꺼짐)]" + 안내 한 줄 — 스크린샷 scratchpad `orb243-project-watch.png`(커밋 안 함)
