# ORB-199 — 병합 뒤 사람이 누르는 원격 push

D-029 의 구현. 이 PC 에서 Orbit 이 병합한 결과를, 사람이 눌렀을 때만, 그 브랜치의 원격으로 한 번 `git push` 한다. PR·MR 만들기·호스트 API·태그 push 는 없다.

코드: `src/merge/push.ts`(`previewPush`·`pushNow`) · 웹 `src/web/api/merge.ts`(`GET`/`POST …/repos/:root/push`) · CLI `orbit merge push [--view <지문>]` · 화면 `ui/src/components/merge-gate.tsx` `PushBox`, 규칙 `ui/src/lib/merge-gate.ts`.

## 규칙 11개
| # | 규칙 | 지키는 곳 |
|---|------|-----------|
| 1 | 무엇: Orbit 병합 기록(`via: orbit-merge`)의 결과 commit. 브랜치 끝이 그 commit 과 같고, 같은 프로젝트·commit 의 감사 `merge.run`(판정 해시) 이 있어야 한다. 기록 없음·읽기 실패·움직임은 거절 | `planPush` ① |
| 2 | 어디로: upstream 또는 하나뿐인 원격의 같은 이름 브랜치. 없거나 여럿이면 `git push -u` 안내와 거절. git 설정을 바꾸지 않는다 | `planPush` ② |
| 3 | 강제·삭제·태그·mirror 없음. 요청에서 원격·브랜치·옵션을 받지 않는다. `push.followTags`·submodule 재귀도 인자로 끈다 | `pushNow` argv |
| 4 | push 전 `ls-remote` — 원격 끝이 내 commit 의 조상이 아니면(객체가 없어도) `REMOTE_AHEAD`. 같으면 "이미 올라가 있어요". git 의 non-fast-forward 거절도 실패 | `planPush` ④ |
| 5 | 미리 보기 → 확인: `viewHash`(원격 이름·가린 주소·원격 브랜치·commit·원격 끝) 가 같을 때만 push | `pushNow` |
| 6 | 사람만: 병합과 같은 `mustBeHuman`(세션 사람·대화형 CLI·viewer 아님·`canApprove`). ESTOP 은 사람 병합처럼 막지 않음. 자동 실행 훅 등록 없음 | `merge.ts` `mustBeHuman` |
| 7 | 인증은 사용자 git 설정(자격 증명 도우미·ssh 설정). 토큰을 받지 않는다. `GIT_TERMINAL_PROMPT=0`, 비밀 환경은 넘기지 않음(`invocation()`). URL 자격 정보·git 출력은 가린 뒤에만 | `stripUrlCredentials`·`outputMasker` |
| 8 | 60초 상한(`runArgv` 트리 끊기, 성공 아님) · 같은 저장소 동시 push 거절 | `PUSH_TIMEOUT_SEC`·`inFlight` |
| 9 | 감사 `merge.push`·`merge.push.refused`(코드) — 가린 주소만 | `pushNow` |
| 10 | 화면: 병합 뒤에만 버튼, 미리 보기 확인창, 결과는 서버 응답만 | `PushBox` |
| 11 | PR·MR·태그·호스트 API 없음 | — |

## 시험
| 파일 | 무엇 |
|------|------|
| `test/merge/push.test.ts` | 성공·빈 원격·원격 앞섬·미리 보기 뒤 바뀜·기록 없음/보류/움직임/감사 없음·어디로·마스킹·동시 실행·시간 초과·사람만 |
| `test/merge/push-api.test.ts` | HTTP(본문의 remote·force 무시, CSRF 없음 403, ESTOP 동일)·병합 전 409·CLI 비대화형 거절 |
| `test/web/authz.test.ts` | 프로젝트 approver 통과, viewer·구성원 아님·다른 프로젝트 owner 403 |
| `test/merge/push-ui.test.ts` | 버튼 조건·본문·결과 글 |

## 감수한 위험
- 동시 push 막기는 프로세스 안에서만 — 데몬과 CLI 가 같은 순간에 올리면 둘 다 git 까지 갈 수 있다(강제가 없어 git 이 하나를 non-fast-forward 로 막는다).
- `ls-remote` 와 `push` 사이에 원격이 움직이면 git 의 non-fast-forward 거절에 기댄다.
- (R1) `ls-remote`·`push` 는 늘 일회용 원격 이름(`orbit-push-<난수>`)으로 부르고, 그 이름의 주소는 자식 환경 `GIT_CONFIG_COUNT/KEY_0/VALUE_0` 하나로만 정한다(git 2.31+, 아니면 `GIT_TOO_OLD` 거절) — 주소가 argv 에 안 나오고 `.git/config` 를 바꾸지 않으며 그 사이 설정이 바뀌어도 검증한 push 주소로만 간다. push 직전에 무엇·어디로를 다시 계산해 미리 보기와 다르면 거절(`VIEW_CHANGED`·`BRANCH_MOVED`). push 주소에 `insteadOf`·`pushInsteadOf` 가 한 번 더 걸리면 거절. 게이트 통과 근거(`merge.run`)는 감사 표를 조건으로 직접 찾는다(`hasAudit`).
- (R2→R3) 처음(R2)에는 "push 때 위험한 저장소 설정 키 목록"으로 걸렀지만 리뷰 두 번 만에 빠진 키(`gpg.program`+`push.gpgSign`)와 값 해석 차이(`extensions.worktreeConfig=2`)가 나왔다 — git 에는 push 때 프로그램을 실행하거나 동작을 바꾸는 설정이 계속 늘어서 목록은 수렴하지 않는다. 그래서 R3 에서 **구조로** 바꿨다: 네트워크 git 은 Orbit 이 만든 빈 임시 bare 저장소(객체는 alternates 로 빌림)에서 돌아 실제 저장소 설정을 아예 읽지 않는다. 목록은 "그 설정 없이 돌아 실패할 수 있다"는 안내로만 남고, 범위 판정은 `--show-scope` 로 git 에 맡긴다. 저장소 범위 url 바꾸기는 늘 거절(사람이 본 주소 보호), 얕은·부분 복제는 `REPO_SHAPE_UNSUPPORTED`, LFS 는 올릴 범위 안의 `.gitattributes` 변화까지 본다. 감수: 사용자 전역·시스템 설정은 믿는다는 전제, 실제 저장소에서 도는 네트워크 없는 읽기는 기존 헬퍼 규칙(fsmonitor 끔·허용 목록 환경)에 맡긴다.
- (R4) 구조는 통과했고 남은 것은 "임시 저장소에서 돌면 달라지는 것"이었다 — 상대 로컬 경로 원격(저장소 최상위 기준 절대 경로로 고정, 사람이 본 주소 = 실제 목적지), SHA-256 저장소(임시 저장소를 같은 객체 형식으로), 모르는 형식 확장·grafts(거절). LFS 는 속성 파일을 뒤지는 대신 올릴 범위의 객체에 LFS 포인터가 있는지라는 사실 하나로 판정한다(전역 `core.attributesFile` 로 쓴 LFS 도 잡힘).
- 저장소의 pre-push 훅은 사용자의 git 설정으로 보고 끄지 않는다(git-lfs 업로드가 이 훅).
- 자식 환경은 기존 허용 목록에 `ls-remote`·`push` 두 자식만 `SSH_AUTH_SOCK`(소켓 경로)을 더한다(R0, 사용자 지시) — `GIT_ASKPASS`·`SSH_ASKPASS` 는 넘기지 않아 askpass 로그인은 안 될 수 있다. 실제 ssh-agent 로그인은 아직 재지 않았다.
- 실제 GitHub·GitLab 원격, ssh 인증은 재지 않았다(시험은 로컬 bare 원격과 닫힌 루프백 포트).
