# ORB-217 개발 가이드 — 저장소 붙이기: 화면 안에서 폴더 찾아 고르기

## 요구
- 저장소 붙이기 창에 "폴더 찾기" 길(경로를 몰라도 고를 수 있게). 직접 입력 칸은 그대로.
- 예시(placeholder)를 Orbit 이 도는 PC 의 운영체제에 맞춘다(맥 경로 / 윈도우 경로).
- 폴더 목록·경로는 이 PC 밖으로 나가지 않고, 권한 없는 사람에게 보이지 않는다.
- 첫 세팅 카드와 위 막대 "새로 만들기" 두 곳이 같은 길을 쓴다.

## 범위 밖
- OS 기본 폴더 고르기 창(osascript·PowerShell) — 화면과 Orbit 이 다른 PC(터널)일 때 틀리고 윈도우를 여기서 시험할 수 없다.
- 흔한 위치 자동 훑기(후보 목록).
- 폴더 만들기·이름 바꾸기 같은 쓰기.

## 설계
- `src/web/folders.ts`(새) `listFolders(path?, { hidden })` — `node:fs/promises` 비동기만.
  - 경로 없으면 홈. 절대 경로만 받고 `realpath` 로 실제 경로(맥 `/var`·`/tmp` 바로가기, #212).
  - 바로 아래 폴더만(얕게), 이름순 최대 300개(`truncated`), `.` 으로 시작하는 이름은 `hidden` 일 때만.
  - 각 폴더에 `.git` 이 있으면 `repo: true`. 지금 폴더도 `isRepo`.
  - 윈도우면 `roots` = 있는 드라이브(`A:\`~`Z:\`).
  - 없음 → NOT_FOUND, 폴더 아님·못 읽음 → BAD_INPUT("그 폴더를 읽을 수 없어요"). 경로를 기록·감사에 남기지 않는다.
- `src/web/api/folders.ts`(새) `GET /api/fs/dirs` — 전체 owner 만(`person.role === "owner"`, 아니면 403). `src/web/routes.ts` 에 import 한 줄.
- `src/web/api/core.ts` `/api/session` 에 `platform: process.platform`.
- 화면
  - `ui/src/lib/types.ts` `Session.platform?`, `ui/src/lib/folders.ts`(새, 순수) `repoPathExample(platform)`.
  - `ui/src/components/spec-form.tsx` `FieldSpec.pick?(value, set)` — 칸 아래에 붙는 고르기 도구(범용).
  - `ui/src/components/folder-picker.tsx`(새) — "폴더 찾기" 버튼 → 칸 아래 펼침: 지금 경로·위로·드라이브·숨김 보기·폴더 목록(git 저장소 표시)·"이 폴더 고르기".
  - `ui/src/components/create-dialogs.tsx` repo 양식 path 칸에 placeholder·pick 연결. owner 가 아니면 pick 없음(서버도 403).
- 패턴: 기존 route 등록·`mustOwner` 방식, 새 테이블 없음.

## 작업 항목
- 레인 1개(main): 서버 모듈·라우트·세션 → 화면 lib·폼 확장·탐색기·양식 연결 → 시험 → `web/` 다시 빌드.

## DoD
| id | 확인할 것 | 프로브 | 기대 | 사람 |
|---|---|---|---|---|
| D1 | 홈 기본·얕은 목록·git 표시·숨김 기본 숨김·상대 경로 거절·없음 404·owner 만(viewer·프로젝트 owner 403)·세션 platform·예시 경로·두 곳 같은 양식 | `npx tsx --test --test-reporter=tap test/web/orb217-folders.test.ts` | `# fail 0`, 6건 이상 | 아니오 |
| D2 | 기존 세션·권한·화면 시험 그대로 | `npx tsx --test --test-reporter=tap test/web/api.test.ts test/web/authz.test.ts test/web/orb196-setup-ui.test.ts` | `# fail 0` | 아니오 |
| D3 | 위반 주입 — owner 검사를 끄면 D1 이 실패 | 사본 복구 방식 주입 | `INJECTION_FIRED` | 아니오 |
| D4 | 맥·윈도우 실제 화면에서 폴더를 찾아 저장소를 붙인다 | — | — | 예 |

## 리스크
- 폴더 이름도 개인 정보일 수 있다 → 전체 owner 만, 127.0.0.1 세션 안에서만, 기록 없음.
- 큰 폴더 → 300개 상한·하위 `.git` 확인만(재귀 없음).
