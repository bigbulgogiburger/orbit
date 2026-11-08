# ORB-176 개발 설계 — 데몬의 git 읽기를 다시 바로 띄우기

작성일: 2026-11-08. 기준: main `2e6a757`(#79 머지, PR #175). 무인 진행(unattended) — 갈림길은 아래 권장안으로 정하고 기록한다.

## 1. 무엇이 잘못됐나
UAT40 7회차에서 #79 머지 빌드를 실제 데몬으로 쟀다. #79 전 빌드(f99f054)와 번갈아 띄운 A/B 에서, 저장소 화면의 세 요청이 모두 두 배 가까이 느려졌다(중앙값, 각 18회).

| 요청 | #79 전 | #79 머지 |
|---|---|---|
| 카드 GET | 506ms | 960ms |
| provenance GET | 459ms | 814ms |
| merge-gate GET | 1151ms | 2276ms |

- 두 B 블록 모두 두 A 블록보다 느렸다.
- 첫 호출의 카드는 1.3초 → 3.5초였다.
- 응답과 판정은 같았다.

## 2. 원인
#79 의 `tryGitAsync` 는 Windows 에서 작업 신호(데몬 일꾼·요청 문맥)가 있으면, git 읽기마다 두 가지를 했다.
- 작업 개체(`openJob`)를 만들었다. 일꾼 스레드마다 처음 한 번은 PowerShell 보조도 띄웠다.
- node 실행기 프로세스를 하나 더 띄워, 그 안에서 git 을 실행했다.

이 장치의 목적은 하나였다. 취소(데몬 종료) 때 git 프로세스 트리 전체가 끝났음을 **확인**하는 것이다.

같은 `rev-parse` 를 20번 잰 중앙값은 다음과 같다(`D:\orbit-uat40\runs\A-SSH-r7\work\rc79-bench.txt`).
- 바로 띄우기: 55~62ms
- 작업 개체 + 실행기: 117ms

카드 한 번에 git 이 9번, 게이트는 16번 돌기 때문에 실측 퇴행의 크기와 맞는다. #79 레인의 성능 측정은 일꾼 생성을 막은 인라인 경로였다. 그래서 이 비용을 재지 않았다.

## 3. 결정 (unattended, 권장안)
**데몬의 git 읽기는 늘 git 하나만 바로 띄운다.** 취소 확인은 드문 종료 순간의 일이다. 그 일을 위해 화면을 열 때마다 비용을 치르지 않는다.

- 취소 때(데몬 종료·일꾼 정지)에는 트리를 끊는다.
  - Windows 는 `taskkill /T /F` 로, 부모 연결을 따라 자손까지 끊는다.
  - POSIX 는 지금처럼 프로세스 그룹으로 끊고, 그룹이 사라졌음을 확인한다.
- Windows 에서는 트리 전체 종료를 증명하지 못한다.
  - 그래서 `GIT_STOP_UNCONFIRMED`(모름)으로 끝내고, 일꾼은 `WORKER_STOP_UNCONFIRMED` 를 낸다.
  - **확인됨으로 바꾸지 않는다** — #79 리뷰 r2 의 핵심 요구(부모 close 를 트리 종료로 인정하지 않기)는 그대로 지킨다.
- 쓰기 git(#79 R3: 동기 실행 + 직후 기록)은 그대로다. 검사 명령의 작업 개체(ORB-48)도 그대로다.

### 잃는 것 — 그대로 적는다
- Windows 에서 데몬 종료 중이던 git 읽기의 "트리 종료 확인됨" 보고가 없어진다. 그 요청은 어차피 종료로 실패하고, 읽기라서 데이터는 바뀌지 않는다.
- git 이 취소 직후 **스스로 먼저 끝나면서** 분리된(detached) 손주를 남기면, Windows 에서는 그 손주를 찾을 길이 없다(부모 연결이 끊김). 이때도 확인됨이라고 하지 않고 모름으로 남긴다.
  - 실제 git 읽기 명령(rev-parse·merge-base·diff·patch-id·merge-tree 등)은 이런 손주를 만들지 않는다. fsmonitor 는 끄고, 페이저·자격 도우미도 쓰지 않는다.
  - 시험의 가짜 git 만 이 경우를 만든다.

### 고르지 않은 길
- **스레드마다 작업 개체 안에 오래 사는 git 실행 창구**: 확인도 지키고 빠르다. 하지만 출력 중계·창구 수명·오류 경로가 새로 생기는 큰 장치다. 지금 얻는 것(종료 순간의 확인)에 비해 위험이 크다.
- **띄운 뒤 작업 개체에 넣기**: 그 사이에 생긴 자손은 빠질 수 있다. 그러면 거짓 확인이 생길 수 있다.

## 4. 바꾼 파일
- `src/runner/git.ts`
  - `tryGitAsync` 에서 작업 개체·실행기 경로를 지웠다(`GUARD:orb176-direct-spawn`).
  - Windows 의 취소 확인은 늘 거짓이다(`GUARD:orb176-win-unknown`).
  - 쓰이지 않게 된 `brains/winjob.ts` import 도 지웠다.
- `test/runner/git-direct-r176.test.ts`(새 파일): 작업 신호 안의 읽기 세 번 + 실패 종료 한 번이 `git` 만 띄우는지 `cp.spawn` 기록으로 본다. 종료 코드가 그대로인지, 취소하지 않은 읽기가 모름이 아닌지도 본다.
- `test/runner/git-cancel-r2.test.ts`
  - 같은 가짜 git 을 두 경우로 나눴다.
  - ① 부모가 취소 직후 스스로 끝남: 거짓 확인 없음은 공통이다. POSIX 는 손주까지 끝나고 확인됨, Windows 는 git 자신은 끝나고 모름이다.
  - ② 부모가 살아 있을 때 취소: 두 플랫폼 모두 손주까지 끝난다. 확인은 POSIX 만 된다.
  - 쓰이지 않게 된 실행기 메시지 바꿔치기도 지웠다.
- `test/web/offload-cancel-r1.test.ts`
  - 앱 종료 시험의 오류 기대를 바꿨다: Windows `WORKER_STOP_UNCONFIRMED`, POSIX `종료 중`. 프로세스가 0인지는 그대로 본다.
  - "작업 개체 없는 읽기" 시험은 이제 일반 Windows 규칙의 시험이다.
  - 쓰이지 않게 된 PowerShell 대역 옵션을 지웠다.
- 첫 전량 게이트에서 드러난 시험 4건(아래 5절) — "Windows 일꾼 정지는 확인된다"를 전제로 했다.
  - `test/core/shutdown-signal.test.ts`: 자기 앱 종료로 끊은 계산은 Windows 에서 `종료 중` 또는 `WORKER_STOP_UNCONFIRMED` 로 끝난다(둘 다 inline 으로 다시 계산하지 않았다는 뜻). POSIX 는 `종료 중` 그대로다.
  - `test/web/helpers.ts`: `confirmWorkerStopsOnWindows()` 를 더했다. Windows 에서만, 그 뒤에 띄우는 일꾼의 "정지 확인" 답을 확인됨으로 바꾼다.
  - `test/web/offload.test.ts`·`test/web/offload-crash.test.ts`·`test/core/shutdown-r3.test.ts`(r2): 이 셋이 보는 것은 **확인된 정지 뒤의 복구**(같은 계산으로 끝남·제출한 앱의 문맥·일꾼 다시 띄우기·연달아 죽으면 끄기)다. 이 복구 논리는 메인 스레드 코드라 플랫폼과 무관하다. 그런데 Windows 는 진행 중 git 을 끊으면 이제 확인하지 못하므로, 이 시험들이 복구 길을 밟지 못한다. 그래서 Windows 에서만 위 도우미로 확인 답을 흉내 낸다. 단언은 한 줄도 바꾸지 않았다.
  - Windows 의 실제 모름 길(복구하지 않고 `WORKER_STOP_UNCONFIRMED`)은 `offload-cancel-r1` 과 `shutdown-signal` 이 본다.
- 제품 영향: `terminateOffload` 는 시험 전용이다(제품 코드에서 부르지 않는다). 제품에서 일꾼을 멈추는 길은 둘뿐이다.
  - 데몬 종료: 그 요청은 어차피 실패한다(`종료 중` → Windows 는 `WORKER_STOP_UNCONFIRMED`, 둘 다 UNAVAILABLE).
  - 일꾼 충돌: #79 부터 늘 모름이다.
  - 그래서 Windows 제품에서 잃는 복구는 없다.
- 문서
  - `.claude/docs/reference/runner.md`: NEVER 규칙 한 줄.
  - `testing.md`·`web-api.md`: 시험과 오류 설명.
  - `docs/ORB-79-dev-guide.md` 11절: 7회차 결과 덧붙임.

## 5. 검증
- 관련 시험 4개 파일, 11건 통과(`git-direct-r176`·`git-cancel-r2`·`offload-cancel-r1`·`posix-r3`)와 typecheck.
- 첫 전량 게이트는 FAIL 이었다. 결과가 잘린 58개 파일은 따로 다시 돌렸다(521건 중 2건 실패). 실패 4건은 모두 위 4절의 "Windows 일꾼 정지는 확인된다" 전제였다. 같은 시험이 main(`2e6a757`)에서는 통과함을 확인했다(`offload-crash`).
- 고친 뒤 관련 시험 8개 파일 29건 통과(위 4개 + `shutdown-r3`·`shutdown-signal`·`offload`·`offload-crash`)와 typecheck.
- 위반 주입(단독 실행, 끝난 뒤 원복 확인):
  - M1 — `src/runner/git.ts` 를 main(#79) 판으로 되돌리면 `git-direct-r176` 이 단언으로 실패한다("git 읽기마다 다른 프로세스(작업 개체 보조·실행기)를 더 띄웠다", 실제 [powershell.exe, node.exe ×4]).
  - M2 — Windows 취소를 `return closed`(확인됨)로 바꾸면 4건이 실패한다. 대표는 "분리된 자식이 살아 있는데 부모 close를 트리 종료로 인정했다"이다.
  - M3 — `offload.ts` 의 복구에서 `AsyncResource.bind` 를 빼면 Windows 에서 `shutdown-r3` r2 가 "생성 앱의 문맥에서 복구했다"로 실패한다(흉내 낸 확인으로도 r2 를 지킨다).
  - M4 — 확인된 정지도 늘 모름으로 끝내게 바꾸면 `offload`·`offload-crash` 의 복구 시험 2건이 Windows 에서 `WORKER_STOP_UNCONFIRMED` 로 실패한다.
- 성능은 시험이 아니라 실제 데몬 A/B 로 잰다. UAT40 8회차에서 같은 `ab79.mjs` 로 #79 전(f99f054) 대 이 머지 빌드를 비교한다. 느리지 않아야 한다.
