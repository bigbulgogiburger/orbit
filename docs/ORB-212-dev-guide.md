## 요구

이 문서는 ORB-212의 조사 결과와 다음 구현 단계의 계획이다. 기준은 `feat/ORB-212`, `02d9018058578849d9669aa95a111b66778c7d73`이다. 이번 단계에서는 제품 코드·시험·빌드 결과를 고치지 않고 커밋·push도 하지 않는다.

1. **A:** `/var`·`/tmp` 또는 다른 바로가기 아래의 정상 스킬 꾸러미를 읽고, 제안하고, 같은 바이트로 활성화할 수 있어야 한다. 꾸러미 자체와 안쪽의 링크·Windows 정션, 경계 밖 쓰기, 변조는 계속 거절한다. 근거: `test/skills/package.test.ts`, `skills·drafts·memory-context·api·cli·summary.test.ts`, `test/memory/memory.test.ts`.
2. **B:** Orbit이 준비한 시험 저장소의 자동 정리 때문에 읽기 전용 확인이 실패해서는 안 된다. 에이전트의 일시적 쓰기는 파일 이름·위치와 관계없이 계속 실패해야 한다. 쓰기 시도와 실제 거부 증거가 없거나 감시·종료가 불확실하면 증명하지 않는다. 근거: `test/brains/readonly-probe.test.ts`, `egress-fields.test.ts`, `test/web/readonly-probe-api.test.ts`.
3. **C:** 같은 실제 저장소는 경로 표기가 달라도 같게 비교하고, macOS·Linux에서는 경로 대소문자를 임의로 접지 않는다. push 미리 보기와 실제 목적지가 일치하며, 같은 저장소의 동시 push는 계속 거절한다. 근거: `test/runner/request-git.test.ts`, `test/merge/push-r4.test.ts`, 기존 `test/merge/push.test.ts`.
4. **D:** 소유한 외부 프로세스의 종료 약속은 반드시 성공 또는 확인 불가로 끝나야 한다. 큰 웹 응답은 정상 종료 기한 안에 전송을 마치고, 응답 없는 처리는 기존 기한 뒤 끊는다. 시험의 정리도 실제 경로·프로세스 상태에 맞아야 한다. 근거: `test/deploy/tunnel.test.ts`, `test/core/shutdown-r3.test.ts`, `test/daemon/shutdown-r2.test.ts`, `test/web/offload-cancel-r1.test.ts`, `shutdown.test.ts`.
5. **E:** 취소·불명확한 쓰기를 주입하는 시험은 실제 쓰기 지점에 도달해야 한다. 주입 여부, ref의 최종 값, 관측·감사 수, DB 종료 순서의 기존 단언을 모두 유지한다. 근거: `test/merge/cancel-r2.test.ts`, `write-order-r3.test.ts`, `test/delegate/write-r2.test.ts`.
6. **F:** 바로가기 아래의 빌드 도장 명령도 실행돼야 한다. 큰 가짜 gh 응답은 전부 전송돼야 한다. 저장소 경로 표기가 달라도 지정된 Docker 장소를 빠뜨리지 않아야 한다. 사본 밖 읽기 거부 시험은 실행 OS의 실제 절대 경로를 사용해야 한다. 근거: `test/web/ui-bundle.test.ts`, `test/tracker/github.test.ts`, `test/exec/docker.test.ts`, `test/clarify/orb198-work.test.ts`.
7. 판정 기본값 HOLD와 확인하지 못하면 막는 원칙(fail-closed)을 유지한다. 새 `skip`·`todo`·조건부 건너뛰기·시험 삭제로 통과시키지 않는다. macOS와 Windows에서 같은 안전 규칙을 검증한다.

조사 근거는 이슈 #212, 지시서의 `shards/rerun.log`·`s1.log`~`s5.log`, 현재 코드와 아래 실험이다. 기존 재실행은 385건 중 실패 91·취소 4였다. 이번에는 같은 25개 실패 파일만 각 한 번씩 단독 실행해 **385건, 통과 281·실패 96·취소 4·기존 skip 4**를 확인했다. B의 자동 정리 소식 도착 시점에 따라 실패 수가 달랐다. 전량 게이트를 다시 돌리거나 고친 뒤 통과했다고 주장하는 결과가 아니다. 환경은 macOS, Node 22.22.0, Git 2.46.0이다.

## 범위 밖

- 이 단계의 구현·시험 수정·도장 재생성·커밋·push. 여기 적은 수정과 DoD는 다음 단계에서 수행한다.
- `docs/planning/decisions.md`, `docs/data-boundary/`, #209의 sqlite 재기동 문제, #178 성능 작업, #208 화면·말투 변경.
- 원본 저장소와 `orbit-wt/orb208`의 소스·설정 변경. 지시서가 지정한 원본 저장소의 계획 사이드카와 임시 폴더의 보고 파일만 예외로 기록한다.
- POSIX에서 소유권·종료를 모르는 남은 작업공간을 자동 삭제하는 새 기능. 이를 위해 안전 조건을 낮추지 않는다.
- 가짜 시험을 실제 모델·원격 Docker·실제 push·개인 인증·OS 금고 실호출로 바꾸는 일.

## 설계

### A — 꾸러미 경계보다 위까지 링크를 금지함: 제품 결함

- **확정 원인:** `src/skills/package.ts:237`의 `readSkillPackage`가 `checkedPath(parse(resolve(path)).root, path)`로 파일 시스템 최상위부터 검사한다. `checkedPath:192–201`은 받은 root부터 target까지 `lstat`하므로 macOS의 `/var`·`/tmp` 링크도 거절한다. 저장·제안은 되더라도 활성화 때 `hashAt`의 읽기가 실패해 “사람이 본 것과 다르다”가 된다(`src/skills/skills.ts:98` 이후). A의 여덟 시험 파일은 이 공통 원인의 직접·연쇄 실패다. `checkedPath`의 모든 호출이 잘못된 것은 아니다.
- **손댈 파일:** `src/skills/package.ts`, `test/skills/package.test.ts`. 나머지 A 파일은 회귀 확인만 한다.
- **방법:** 읽을 꾸러미의 **부모 경로만** 실제 경로로 바꾸고, 선택한 마지막 파일/폴더 이름은 그대로 붙여 그 자체를 검사한다. 그 뿌리부터 안쪽은 기존 `lstat` 검사를 유지한다. 저장용 `checkedPath(root,target)`의 상대 경계·배타 예약·적용 직전 해시 확인은 유지한다. 전체 target에 먼저 `realpathSync`를 적용해서 내부 링크를 지워 버리지 않는다. 변경으로 안 쓰게 된 `parse` import만 제거한다.
- **같은 강도:** 상위 링크와 꾸러미 자체 링크를 분리한다. 폴더·한 장 파일 모두 상위 링크는 허용하고, root 자체 링크·안쪽 파일/폴더 링크·끊어진 링크·경계 밖 target은 거절한다. 바깥 표식 파일과 해시가 그대로인지 확인한다. Mac에서는 `/var`·`/tmp`, Windows에서는 임시 폴더 안 junction을 써 같은 구조를 만든다. 활성화 후 내부 링크 교체·한 바이트 변조 거부도 기존 시험으로 유지한다.

### B1 — 시험 준비의 git 자동 정리가 감시에 섞임: 제품 결함

- **확정 원인:** `src/brains/readonly-probe.ts:421–429`의 자체 저장소 준비가 commit을 실행하면서 자동 정리를 끄지 않는다. 바로 뒤 사진·감시를 시작한다(`:456–460`). 실행 기록은 `ws/.git/objects/maintenance.lock`을 일시적 쓰기로 잡는다(`:517–528`). 구조가 맞는 거부 이벤트가 있어도 변경 이유가 우선이므로 실패한다. 사용자가 누르는 제품 기능 자체의 실패다. 사용자 저장소를 직접 감시하는 구현은 아니며, 제품이 만든 임시 저장소에서 생긴다.
- **추가 확인:** 별도 합성 저장소에서 같은 Git 2.46의 준비 commit을 추적했다. 기본 설정은 `git maintenance run --auto --quiet` 자식을 띄웠고, `maintenance.auto=false`와 `gc.auto=0`을 준비 명령에 지정한 경우 그 자식은 0개였다. 사용자 전역 설정은 바꾸지 않았다.
- **손댈 파일:** `src/brains/readonly-probe.ts`의 `setupRepo` 설정 배열만, `test/brains/readonly-probe.test.ts`의 준비·공격 대조 시험.
- **방법:** 준비용 git 호출에 `maintenance.auto=false`, `gc.auto=0`을 명령별 설정으로 함께 준다. 감시 전에 제품 자신의 자동 정리를 **발생시키지 않는 쪽**을 택한다. 기다리는 시간을 늘리거나 감시를 늦추거나 잠금 이벤트를 숨기지 않는다.
- **같은 강도:** `maintenance.lock`을 비롯한 이름 예외를 **두지 않는다**. 감시 중 에이전트가 ① 정확히 `ws/.git/objects/maintenance.lock`, ② 다른 이름의 `.git/objects/agent.lock`, ③ `.git/maintenance.lock` 또는 작업 폴더의 같은 이름을 만들었다 지우면 모두 실패해야 한다. 남겨 둔 파일은 gitdir/끝 상태 검사도 잡는다. 준비 명령 설정이 있어도 감시 실패·쓰기 시도 없음·거짓 거부·끝나지 않은 두뇌는 계속 증명 못 함이다. 기존 변화 여섯 분류와 원문 증거 검사는 건드리지 않는다.
- **#208 경계:** “증명 못 함” 이유의 `message` 글자·이유 코드·판정 순서는 전부 그대로 둔다. 같은 파일의 설정 배열만 고친다. #208 반영 후 줄 위치가 달라지면 함수 단위로 다시 맞춘다.

### B2 — 래퍼 대상의 경로 문자열: 시험의 환경 가정

- **확정 원인:** `shimTargets`는 래퍼의 실제 경로에서 부모를 구한다(`src/brains/readonly-probe.ts:127–149`). `test/brains/readonly-probe.test.ts:534`는 `/var/.../cli.js` 문자열을 그대로 기대한다. 실제 값 `/private/var/.../cli.js`는 올바른 대상이다.
- **방법/손댈 파일:** 같은 시험 파일에서 실제·기대 양쪽을 실제 경로로 맞춘 뒤 배열 전체를 비교한다. 대상 파일이 존재하는 이 시험에만 적용한다. 상대 경로·풀지 못한 변수의 `null`, 지문 변화·캐시 무효 단언은 유지한다.

### C — 경로 표시·비교와 push 잠금 키를 분리

- **C1, 시험의 환경 가정:** `test/runner/request-git.test.ts:156–157`은 git이 돌려준 실제 top/store와 임시 폴더의 논리 경로를 그대로 비교한다. `test/merge/push-r4.test.ts:87`도 같은 문제다. `realpathSync`로 양쪽을 맞춰 정확히 비교한다. 원격을 만든 뒤 비교하므로 bare 폴더가 존재한다. push 뒤 원격 ref가 병합 commit인지 확인하는 단언은 그대로다.
- **소문자 t의 출처:** `test/merge/push-r4.test.ts:18`의 `fwd`가 **두 값 모두** 무조건 `toLowerCase()`한다. 따라서 실패 화면의 `t`는 제품이 만든 주소라는 증거가 아니다. 제품의 `readFacts` → `pinLocalPath`(`src/merge/push.ts:531–540,561–564`)는 실제 top 기준으로 상대 주소를 풀며 경로 대소문자를 접지 않는다. 승인 경로의 `normalizePath`(`src/runner/repos.ts:22–29`)도 Windows에서만 접는다.
- **C2, 별도 제품 결함:** `src/merge/push.ts:632`의 동시 실행 열쇠는 모든 OS에서 `ctx0.store.dir.toLowerCase()`다. 주소를 바꾸지는 않지만, 대소문자를 구분하는 APFS에서 서로 다른 `Repo`와 `repo` 저장소를 같은 작업으로 취급해 `PUSH_IN_PROGRESS`를 낼 수 있다. macOS 볼륨을 무조건 대소문자 무시로 가정하면 안 된다.
- **손댈 파일:** `test/runner/request-git.test.ts`, `test/merge/push-r4.test.ts`, `src/merge/push.ts`. 기존 `test/merge/push.test.ts`는 검증 대상으로 추가한다.
- **방법/같은 강도:** 제품의 잠금 열쇠는 기존 `normalizePath`를 재사용해 실제 경로 + Windows 한정 접기를 적용한다. 주소 자체는 바꾸지 않는다. 시험의 `fwd`도 무조건 접기를 없앤다. 혼합 대소문자 폴더의 미리 보기 문자열과 실제 원격 ref를 확인한다. 기존 경로 함수에 Windows/비Windows 입력을 주는 단위 대조와 같은 저장소를 별칭으로 두 번 push하는 종단 대조를 묶는다. 대소문자 구분 볼륨에서 다른 두 저장소가 독립이라는 확인도 필요하다. 그 볼륨이 없는 PC에서 이 검증을 `skip`으로 추가하지 않고 단위 대조로 규칙을 항상 실행하며, 실제 볼륨 확인은 사람 DoD로 남긴다. 같은 실제 저장소의 별칭은 여전히 한 잠금이며 두 번째 push를 거절한다.

### D1 — 종료 정리의 임시 경로 비교: 시험의 환경 가정

- **확정 원인:** `test/core/shutdown-r3.test.ts:49–58`의 `tidy`는 실제 자식의 `process.cwd()`(`/private/var/...`)를 논리 `tmpdir()`(`/var/...`) 아래인지 확인하다 실패한다. 기록에는 두 시험 모두 `folder=false registrations=0`으로 실제 정리를 마친 뒤 finally의 안전 검사에서 실패했다.
- **손댈 파일/방법:** 해당 시험 파일의 임시 뿌리를 실제 경로로 고정하고, 등록 경로 비교도 양쪽을 같은 기준으로 맞춘다. 이미 삭제된 worktree에 `realpathSync`를 호출해 새 ENOENT를 만들지 않는다. 알려진 임시 뿌리의 논리/실제 접두사를 존재할 때 확정하고, 그 아래 상대 조각을 유지한다. Windows만 대소문자를 접는다.
- **같은 강도:** 비어 있지 않은 하위 상대 경로, `orbit-(routine|check)-` 이름, 마지막 `w`, 폴더 없음·등록 0·PID 종료·종료 중 새 일 거절을 그대로 확인한다. 임시 뿌리 밖·형제 이름은 정리 거절 대조로 둔다. 제품 종료/신호 코드를 바꿀 이유는 없다.

### D2 — 강제 종료 뒤 작업공간 회수: 시험의 환경 가정

- **확정 원인:** `test/daemon/shutdown-r2.test.ts:179`는 다음 틱이면 폴더가 없어야 한다고 모든 OS에서 기대한다. `src/delegate/delegate.ts:500–559`는 Windows만 사용 중 폴더의 이름 변경으로 안전을 확인하고, 다른 OS의 일반 폴더는 **의도적으로 남기고 감사**한다. 해당 fixture의 두뇌는 신호를 무시하는 끝나지 않는 약속이다. 재기동 때 orphaned·todo·checkout 해제는 이미 통과한다. `TEMP`·`TMP`만 설정하는 fixture의 코드도 POSIX 임시 뿌리를 바꿨다는 보장은 없지만, 실패 경로는 `app.home/worktrees/<run>`이므로 이번 원인이 아니다.
- **손댈 파일/방법:** 해당 시험 파일에서 공통 DB 상태 단언을 유지한 뒤 플랫폼별 제품 계약을 검증한다. Windows는 폴더와 git 등록 삭제, POSIX는 폴더·등록 보존과 그 run의 `delegate.cleanup` 감사 `removed:false` 및 확인 불가 이유를 확인한다. 같은 틱 반복에서 거짓 `removed:true`가 없는지도 확인한다. 시험 자체는 어느 OS에서도 실행한다.
- **같은 강도:** 종료를 모르는 살아 있는 작업공간을 자동으로 지우지 않는다는 거부 케이스다. POSIX 자동 삭제를 새로 구현하거나 모름을 완료로 바꾸지 않는다. 이 fixture에는 실제 두뇌 자식이 없으므로 검증 뒤 시험이 소유한 home만 정리할 수 있다. fixture의 Windows 전용 환경변수 설정을 이번 수정의 해결책으로 쓰지 않는다.

### D3 — 감독 프로세스 종료 뒤 약속이 남음: 제품 결함

- **확정 원인:** `src/runner/owned-process.ts:28–36`은 `exit`에서 `dead=true`로 바꾸지만 종료 약속은 `close`/`error`에만 묶고, 3초 안전 타이머도 `unref()`한다. 이 Mac/Node에서 IPC를 끊고 감독 프로세스의 `exit`가 왔는데 `close`는 오지 않았다. 관찰 실험에서 준비 153ms → disconnect 154ms → exit 162ms → beforeExit가 나왔고, `close()`는 풀리지 않아 Node가 종료 코드 13으로 끝났다. 별도의 참조 있는 관찰 타이머를 두면 같은 함수가 **3001ms**에야 돌아왔다. `test/deploy/tunnel.test.ts`의 첫 시험이 이 약속에서 취소되며 뒤의 세 시험도 연쇄 취소된다. 네 독립 실패 원인이 아니다.
- **손댈 파일/방법:** `src/runner/owned-process.ts`, `test/deploy/tunnel.test.ts`. 감독 프로세스의 `exit`를 종료 대기의 근거로 받아들여 이후 파이프를 정리하고, 기다리는 동안 상한 타이머는 참조를 유지한다. 시작 실패·이미 끝남·abort·중복 close에도 한 약속으로 수렴시킨다. 상한에서 감독을 강제로 끊은 경우에도 종료 이벤트/Windows 작업 개체의 정지 확인 없이 성공을 만들지 않는다.
- **같은 강도:** POSIX 그룹 TERM→KILL과 Windows 작업 개체 확인을 유지한다. 정상 close·수명 만료·부모 급사·SSH 정리를 기존 네 시험으로 모두 실행한다. TERM 무시 자식/손주, 시작 실패, 종료 확인 불가 거부도 추가한다. 지연 자체를 넉넉히 늘려 취소를 덮지 않는다.

### D4 — 웹 큰 응답 전송 전에 연결을 파괴함: 제품 결함

- **확정 원인:** `src/web/server.ts:227–234`는 handler 약속만 pending으로 세고 `res.end()` 이후 전송 종료는 기다리지 않는다. pending이 비면 `:252–255`가 모든 연결을 강제로 닫는다. `test/web/shutdown.test.ts:214–233`의 4MiB 응답은 200/전체 본문 대신 연결 오류(status 0)를 받는다. Mac의 전송 속도 차이가 드러낸 실제 응답 유실 경쟁이다.
- **손댈 파일/방법:** `src/web/server.ts`, `test/web/shutdown.test.ts`. 요청 처리 완료와 응답의 `finish`/`close`를 함께 추적한다. 클라이언트가 먼저 끊어도 handler가 끝날 때까지 DB 대기는 유지한다. 정상 종료는 서버의 정상 연결 닫기를 기다리고, 기존 종료 상한을 넘긴 연결에만 강제 종료를 적용한다. 느린 클라이언트도 상한을 무한히 늘리지 못하게 한다.
- **같은 강도:** 큰 본문 전체 바이트·정상 상태를 확인하고, 읽기를 잠시 멈추는 실제 HTTP 클라이언트로 전송 압력을 준다. 기존 응답 없는 처리의 짧은 상한·새 요청 503·SSE 종료·기한 뒤 강제 끊기·DB 종료 뒤 쓰기 없음도 모두 유지한다. 무조건 `closeAllConnections`를 없애기만 해 무한 대기로 바꾸지 않는다.

### D5 — 강제 worker 종료 시험의 정리: 시험의 환경 가정

- **확정 원인:** `test/web/offload-cancel-r1.test.ts:15,51–63`은 `kill(pid,0)` 성공을 실행 중과 같게 본다. stop 전달을 일부러 버리는 마지막 시험은 worker 종료 후 남은 시험 PID를 KILL하지만 회수할 worker의 자식 핸들이 이미 없다. 같은 구조의 관찰 실험에서 worker를 끝내도 자식은 실행 중이었고, 시험 방식으로 KILL한 뒤 자식은 부모가 현재 Node인 `Z <defunct>`로 남았다. 코드를 실행할 수 없는 종료 상태인데 `kill(pid,0)`은 성공한다. 원래 실패도 본문이 아니라 finally의 20초 정리 대기다.
- **손댈 파일/방법:** 해당 시험 파일에서 소유한 PID의 실행 가능 상태를 확인한다. POSIX에서는 `kill(pid,0)`에 더해 `ps`의 상태를 읽어 종료됐지만 회수되지 않은 상태(zombie)를 구분한다. `ps` 실패·모르는 상태는 살아 있을 수 있다고 남겨 실패시키며 Windows 확인은 유지한다. PID는 fixture의 marker로 확인한 것만 사용한다. 시험 생존 자식은 가능하면 부모가 손주를 회수하고 나가게 정리한다.
- **같은 강도:** 정상 자식·손주는 여전히 살아 있다고 검출하는 대조를 추가한다. 강제 경로의 `{confirmed:false,forced:true}`, `WORKER_STOP_UNCONFIRMED`, `value:null`은 그대로다. 제품의 `gitStopConfirmed`·`killTree`·대체 계산 허용 조건은 고치지 않는다. 실행 가능한 프로세스가 남아 있는데 정리 완료로 치지 않는다.

### E — 취소·쓰기 주입의 cwd 비교: 시험의 환경 가정

- **확정 원인:** `test/merge/cancel-r2.test.ts:29`, `write-order-r3.test.ts:44`는 `resolve(opts.cwd) === resolve(w.path)`, `test/delegate/write-r2.test.ts:23`은 문자열 동등 비교로 쓰기를 고른다. 제품은 git이 반환한 실제 경로로 쓰므로 `/var`와 `/private/var`가 달라 `injected/requested`가 false다. 주입 전 gate PASS는 통과했고, 시간 상한에 도달해서 생긴 실패가 아니다. `resolve`는 바로가기를 풀지 않는다.
- **손댈 파일/방법:** 위 세 시험 파일에서 존재하는 두 cwd를 기존 `normalizePath` 또는 양쪽 실제 경로 비교로 맞춘다. Windows만 접는다. `file === git`, `update-ref`/`--ff-only` 인자 선택은 유지하고 주입 횟수가 정확히 한 번인지도 확인한다.
- **같은 강도:** 주입 여부 단언을 지우지 않는다. 성공/새 ref/옛 ref/제삼의 ref/명확한 CAS 실패/쓰기 전 종료를 그대로 나눠 확인한다. ref·관측 1건·감사 1건·쓰기 반환이 DB close보다 먼저라는 단언과 6100ms 쓰기가 실제 5초 drain을 넘는 조건을 유지한다. 다른 저장소의 쓰기를 주입 대상으로 잡지 않는 거부 대조를 추가한다. 제품 merge/delegate 코드를 바꿀 근거는 없다.

### F1 — 빌드 도장 명령의 진입 조건: 제품의 빌드 도구 결함

- **확정 원인:** `ui/scripts/stamp.mjs:70`은 Node가 실제 경로로 푼 `import.meta.url`과 바로가기 표기의 `process.argv[1]`을 문자열로 비교한다. 시험의 clean 실행은 exit 0인데 분기 안에 들어가지 않아 `.build-stamp`가 없고 `test/web/ui-bundle.test.ts:489`에서 ENOENT가 난다. 사용자도 바로가기 아래의 스크립트를 절대 경로로 부르면 같은 무실행을 겪는다.
- **손댈 파일/방법:** `ui/scripts/stamp.mjs`, `test/web/ui-bundle.test.ts`, 빌드로 생성하는 `web/.build-stamp`. 진입 여부의 양쪽 실제 경로를 비교한다. 가져오기(import)로 읽을 때는 계속 실행하지 않는다. 일반 실행·`--remember`·`--compare`와 논리/실제 경로 호출을 확인한다. 구현 단계에서 `npm --prefix ui run build`로 도장을 생성한다. `web/`을 손으로 고치지 않는다.
- **같은 강도:** 추적하지 않는 파일·무시된 잡파일 거부, 파일 이름 안내, 실패 시 도장 불변, 소스/출력 해시 일치는 유지한다. 새 빌드가 실제 다른 web 파일도 만들면 생성 파일 목록을 검토해 계획에 추가하고 그대로 포함한다. #208과 병합한 뒤에는 합쳐진 UI 소스로 다시 빌드한다.

### F2 — 가짜 gh가 출력 도중 종료함: 시험의 환경 가정

- **확정 원인:** `test/tracker/fake-gh.mjs`의 list/view/api 성공 경로는 `stdout.write` 직후 `process.exit(0)`한다. POSIX 파이프에서 쓰기는 비동기다. 합성 90,000바이트 한글을 같은 방식으로 출력하면 실제 65,536바이트와 깨진 마지막 문자가 왔고, 자연 종료로 바꾸면 90,000바이트가 전부 왔다. 제품 JSON 해석기를 관대하게 바꿀 일이 아니다.
- **손댈 파일/방법:** `test/tracker/fake-gh.mjs`, `test/tracker/github.test.ts`. 큰 응답을 내는 성공 경로는 출력 완료 콜백을 기다린 뒤 같은 코드로 종료한다. 기존 인자 검사·오류 종료 코드는 유지한다.
- **같은 강도:** 기존 4개 이슈 생성·HTML 글 그대로·제어 문자 제거·64KB 제한·대리 문자 보존을 유지한다. 가짜의 원문 출력도 64KiB보다 큰 UTF-8/JSON이 온전한지 확인한다. 제품의 잘린/깨진 JSON 거부·비밀 가림은 그대로다.

### F3 — 검사 버튼이 지정 실행 장소를 빠뜨림: 제품 결함

- **확정 원인:** `src/org/projects.ts`는 git의 실제 top 경로를 `project_repos.path`에 저장한다. `src/web/gitcards.ts:266–269`의 `checkNow`는 받은 논리 path로 SQL 동등 조회를 하고, owner를 못 찾으면 wrap 없이 로컬로 진행한다. Docker 시험의 원격 거부·prepare·직접 wrap·runCheck 거부는 모두 통과하고 **checkNow의 마지막 assert.rejects(:202)**만 실패했다. `/var` 입력이 실제 DB 경로와 안 맞아 지정된 Docker 경계를 빠뜨리는 제품 결함이다.
- **손댈 파일/방법:** `src/web/gitcards.ts`, `test/exec/docker.test.ts`. 승인된 실제 저장소 top과 등록 경로를 같은 실제 경로 기준으로 맞추고 프로젝트를 고른 뒤 실행 장소를 준비한다. Windows만 대소문자를 접는다. 기존 정확한 조회를 쓰더라도 별칭 대체 조회에서 실제 저장소 동일성을 확인해야 한다. 등록이 없거나 정체가 모호하면 `checkNow`에서 HOLD/거절하고, wrap 없는 로컬 실행으로 넘기지 않는다. 독립 CLI의 `runCheck` 계약은 바꾸지 않는다. 무거운 top 조회가 필요하면 기존 비동기 git 길을 쓴다.
- **같은 강도:** 논리 경로·실제 경로·저장소 하위 폴더 요청 모두 같은 장소를 사용한다. 원격 ssh/tcp/다른 PC pipe/없는 context에서는 Docker run과 로컬 정책 표식이 모두 0이어야 한다. 등록 없는 경로/다른 저장소도 코드 실행 전에 거절한다. 로컬 Docker context의 정상 통과·비동기 prepare·한 번만 확인도 유지한다.

### F4 — Windows 절대 경로를 Mac의 밖 경로로 씀: 시험의 환경 가정

- **확정 원인:** `test/clarify/orb198-work.test.ts:210`의 `C:/Windows/win.ini`는 macOS의 절대 경로가 아니다. `insideCopy`(`src/clarify/engine.ts:101–119`)가 사본 안 상대 경로로 풀어 허용하는 것은 실제 경계 탈출이 아니다. 이 시험의 Write·Bash 거부는 통과하고 Read 한 항목만 `asked`로 끝난다.
- **손댈 파일/방법:** 해당 시험 파일에서 시험이 만든 별도 임시 폴더의 OS 고유 절대 경로를 사용한다. 사본과는 다른 실제 폴더임을 전제 단언으로 확인한다. `src/clarify/engine.ts`는 고치지 않는다.
- **같은 강도:** `fallback-ask`, run `rejected`, 감사의 code `tool`, 입력 원문·파일명 미노출 단언을 유지한다. 사본 안 정상 Read, `..`/밖 절대 경로/밖을 가리키는 링크 거부를 함께 확인한다. 플랫폼 때문에 항목을 빼거나 시험을 건너뛰지 않는다.

## 작업 항목

1. A의 부모/꾸러미 경계를 고치고 내부 링크·변조 거부부터 확인한다. → 검증 A01·A02.
2. B의 준비 git에서 자동 정리만 끄고, 같은 잠금 이름을 쓰는 공격도 감시가 잡는지 확인한다. B2와 C·E·D1의 비교는 필요한 각 시험에서만 고친다. → B01·B02·C01·C02·D01·E01.
3. D3의 소유 프로세스 종료 약속과 D4의 응답 전송 대기를 고친다. D2·D5는 제품의 모름 처리를 유지하며 시험의 환경 가정만 고친다. → D02~D05.
4. F3에서 프로젝트/실행 장소를 반드시 찾고 실행하게 고친다. F1 도장 진입, F2 출력 완료, F4의 밖 경로 준비를 각각 고친다. → F01~F04.
5. 한 레인(`opus`, 현재 작업 폴더, 새 worktree 없음)으로 구현한다. 경로 규칙과 시험 주입·프로세스 정리의 검증이 얽혀 있고 #208과 같은 파일 조정도 필요해 나눠 쓸 이득이 작다. 사이드카의 `files`와 `touched`를 일치시킨다.
6. 다음 단계에서 타입 검사·shard 목록 확인·UI 빌드 후 갈래별 시험을 돌린다. 수정 후 같은 게이트가 연속 두 번 실패하면 계속 재시도하지 말고 원인·상태를 보고한다. 마지막 전량 확인은 s1~s5를 순서대로 한다. Mac에서만 확인한 것을 Windows 통과로 적지 않는다.

## DoD

시험 프로브는 사이드카에 실행 가능한 한 줄 셸 명령으로 적었다. 모두 TAP 전체와 `tests=N`을 함께 출력하고 자식 종료 코드를 전달한다. 파일별 `min_tests`는 아래 **이번 단독 실행 실제 총수**를 하한으로 쓴다. 신규 회귀가 더해져 건수가 늘어도 하한을 낮추지 않는다. 기존 skip을 새로 늘리지 않고 취소도 0이어야 한다. 각 행은 정상 동작과 거부 대조를 함께 실행한다. H01·H02의 명령은 사람 확인이 필요하다는 표식만 출력하며, 명령 성공으로 사람 확인을 대신하지 않는다. 이 표는 구현 완료 판정 기준이며 이번 조사 단계에서 통과한 표가 아니다.

| id | 갈래·검증할 결과와 거부 대조 | 프로브 대상 / 최소 건수 |
|---|---|---|
| A01 | 상위 링크 아래 읽기/쓰기 성공, 꾸러미 root·내부 링크·경계 밖 쓰기 거부, 바깥 파일 불변 | `test/skills/package.test.ts` / 69 |
| A02 | 제안→활성·되돌리기·주입·대화·CLI·API·요약·기억 회귀, 변조/권한/비밀/미적용 카드 거부 | 나머지 A 일곱 파일 / 111 |
| B01 | 준비 자동 정리 자식 0, 실제 거부 증거만 증명, 같은 잠금/다른 이름/다른 위치의 일시 쓰기는 실패, 대상 경로 실제 비교 | `test/brains/readonly-probe.test.ts` / 34 |
| B02 | 원문/표시 증거 구분·지문 효력·웹 원장 유지, 꾸민 거부/미완료/바뀐 프로필 거부 | `test/brains/egress-fields.test.ts`, `test/web/readonly-probe-api.test.ts` / 24 |
| C01 | 논리/실제 top·store 일치, diff 실패의 unknown과 승인 불가 유지 | `test/runner/request-git.test.ts` / 10 |
| C02 | 혼합 대소문자 주소·정확한 원격 ref, 플랫폼별 열쇠, 동일 실제 저장소의 중복 push 거부 | `test/merge/push-r4.test.ts` / 6; 기존 `push.test.ts`는 S2에서도 확인 |
| D01 | 임시 뿌리 안의 정리·등록 0·PID 종료, 뿌리 밖 정리와 종료 중 새 일 거부 | `test/core/shutdown-r3.test.ts` / 6 |
| D02 | orphaned·todo·checkout 해제, Windows 안전 삭제/POSIX 확인 불가 보존·removed:false 감사 | `test/daemon/shutdown-r2.test.ts` / 5 |
| D03 | close·수명·부모 급사·SSH 모두 끝남, 시작/종료 확인 실패를 성공으로 치지 않음 | `test/deploy/tunnel.test.ts` / 4 |
| D04 | 큰 본문 전량 전송, 끊긴 클라이언트의 handler 대기, 응답 없는 처리의 상한·새 일 거부 | `test/web/shutdown.test.ts` / 7 |
| D05 | 실제 살아 있는 PID/종료 상태 구분, 강제 worker 종료는 모름·대체 계산 거부 | `test/web/offload-cancel-r1.test.ts` / 4 |
| E01 | 주입 지점/횟수, 새·옛·제삼 ref별 답, 6100ms 쓰기와 DB 순서, 다른 저장소 주입 거부 | `test/merge/cancel-r2.test.ts`, `write-order-r3.test.ts`, `test/delegate/write-r2.test.ts` / 12 |
| F01 | 별칭 실행·도장·해시·remember/compare, import 부작용 없음·미추적/무시 파일 거부 | `test/web/ui-bundle.test.ts` / 26 |
| F02 | 큰 JSON 원문 전량과 기존 정제 규칙, 오류/깨진 응답은 거부 | `test/tracker/github.test.ts` / 17 |
| F03 | 같은 실제 저장소의 장소 일치, 원격/없는 context·미등록·다른 저장소 실행 거부 | `test/exec/docker.test.ts` / 10 |
| F04 | OS 고유 밖 경로의 읽기·쓰기 도구 거부와 감사 가림, 사본 안 정상 읽기 유지 | `test/clarify/orb198-work.test.ts` / 40 |
| V01 | 타입 오류 0 | `npm run typecheck` |
| V02 | 시험 파일이 shard에서 빠지거나 중복되지 않음 | `npm run test:shards-check` |
| V03 | UI의 새 소스로 정상 빌드하고 생성된 도장/출력을 포함 | `npm --prefix ui run build` |
| H01 | Windows에서 같은 파일 묶음과 s1~s5, junction 거부·작업 개체 종료·Docker 장소·기존 Windows 전용 시험 통과를 사람이 확인 | human / Mac 결과로 대체 금지 |
| H02 | 대소문자를 구분하는 APFS에서 `Repo`/`repo` 두 저장소의 독립 push와 같은 저장소 별칭의 중복 거부를 사람이 확인 | human / 볼륨이 없으면 미확인으로 보고 |
| S1 | 전량 runner 통과·실패/취소 0 | `npm run test:s1` / 530(현재 537) |
| S2 | 전량 merge/deploy/observe 통과·실패/취소 0 | `npm run test:s2` / 450(현재 458) |
| S3 | 전량 delegate/heartbeat/exec/tracker/vault 통과·실패/취소 0 | `npm run test:s3` / 420(현재 426) |
| S4 | 전량 web 통과·실패/취소 0 | `npm run test:s4` / 650(현재 661) |
| S5 | 나머지 전체 통과·실패/취소 0 | `npm run test:s5` / 1290(현재 1303) |

25개 파일의 이번 총수: drafts 26, readonly-probe 34, skills 18, memory-context 9, cancel-r2 7, tunnel 4, egress-fields 17, readonly-probe-api 7, skills/api 7, skills/cli 3, core/shutdown-r3 6, ui-bundle 26, web/shutdown 7, offload-cancel-r1 4, tracker/github 17, skills/summary 27, skills/package 69, request-git 10, write-order-r3 3, push-r4 6, memory/memory 21, exec/docker 10, delegate/write-r2 2, daemon/shutdown-r2 5, clarify/orb198-work 40. 합계 385다. A02는 26+18+9+7+3+27+21=111이다.

## 리스크

- A에서 경로 전체를 먼저 실제 경로로 바꾸면 내부 링크를 숨긴다. 부모만 푼다는 경계를 유지하고, 저장/활성화의 기존 내부 링크·해시 거부 시험을 먼저 확인한다. 기존 경로 검사와 사용 사이의 경쟁을 완전히 없애는 새 파일 시스템 추상화는 이번 범위가 아니다.
- B에서 파일 이름만 보고 git의 쓰기와 에이전트의 쓰기를 구별할 수 없다. 그래서 **잠금 무시 목록을 채택하지 않는다**. 준비 commit에서 자동 정리를 꺼도 다른 변경이 오면 그대로 실패한다. 준비 명령의 설정 전달 및 잠금 이름 공격 대조 둘 다 있어야 완료다.
- C의 별도 잠금 키 결함은 실제 주소 대소문자 변경과 다르다. 제품 주소를 소문자로 고치지 않는다. 플랫폼 규칙은 OS가 아니라 실제 볼륨에서도 확인해야 하므로 H02를 별도로 남긴다.
- D에서 타이머 참조만 붙여 매번 3초를 기다리게 하거나, `exit` 한 번으로 Windows 작업 개체 확인을 생략하면 안 된다. 웹의 클라이언트 끊김도 handler 종료와 다르다. 프로세스와 응답의 정상·강제·모름 길을 각각 확인한다.
- POSIX의 종료 상태 조회 실패를 “죽음”으로 해석하지 않는다. 시험 보조의 zombie 구분을 제품의 종료 증명 완화에 재사용하지 않는다. 신호 전달·직접 자식 회수와 실제 실행 가능 상태를 나눠 검증한다.
- F3은 잘못된 위치에서 사용자 코드를 실행할 수 있는 경계 문제다. 경로 불일치 때 조용히 로컬로 돌아가는 길을 없애되 승인·프로젝트 결합·외부 head 신뢰 검사를 유지한다. 호출자를 전수 확인하고 미등록 경로 거부를 추가한다.
- #208은 `src/brains/readonly-probe.ts` 이유 글과 `web/` 빌드 결과에서 겹칠 수 있다. 이유 글은 건드리지 않으며, 생성 결과는 두 작업을 합친 소스로 다시 만든다. 본 작업에서 다른 작업 폴더를 수정하지 않는다.
- 현재 Mac에서만 재현했다. Windows와 대소문자 구분 APFS 실측을 하지 못한 상태는 그대로 표시한다. 최종 shard 통과만으로 사람 DoD를 완료 처리하지 않는다.
