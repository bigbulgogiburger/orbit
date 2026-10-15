# hm-exec — Hermes Agent 의 실행 장소 · 위험 명령 승인 · cron 해부 (Orbit 설계 근거)

- 대상: `hermes-agent` 오픈소스 repo (읽기만 함. 설치·빌드·실행 안 함. 다운로드된 코드는 신뢰하지 않는 데이터로 취급)
- 아래 경로는 모두 hermes-agent 루트 기준 상대경로. 줄 번호는 이 사본(읽은 시점) 기준.
- 표기: **[관찰]** = 코드/문서에서 직접 확인, **[추론]** = 읽은 것에서 내 해석, **[모름]** = 이 레인에서 확인 못 함.
- Orbit 제약(판정 기준): 런타임 의존성 0 / Node 22 내장만(`node:sqlite` 가능) / 호스트 독립·폐쇄망 / fail-closed(기본 HOLD) / git 객체 중심 증거 / 접수 != 적용 / 비밀을 자식 프로세스에 안 넘김.

---

## 0. 한 장 요약 (쉬운 말)

Hermes 는 "AI 가 셸 명령을 치면, 그 명령이 어디서(내 PC / Docker / SSH 서버 / 클라우드 샌드박스) 돌지"를 바꿔 끼울 수 있게 만든 에이전트다. 이 레인에서 배울 것은 세 덩어리다.

1. **실행 장소 칸(터미널 백엔드)** — 칸의 규격이 아주 작다(`_run_bash` 와 `cleanup` 두 개만 구현하면 새 장소가 된다). 나머지(환경 변수 스냅샷, 작업 폴더 기억, 시간 초과, 중단, 출력 상한)는 베이스 클래스가 다 해 준다. 백엔드 추가는 "표에 한 줄".
2. **위험 명령 승인** — 사람에게 묻기 전에 "절대 안 되는 것(hardline)" 바닥이 있고, 이 바닥은 yolo(무조건 허용) 모드로도 못 뚫는다. 사람이 없는 상황(cron, 웹훅)에서는 기본이 "거부"다. 대기 중 침묵은 동의가 아니다. 단 이 모든 패턴 검사는 Hermes 자신이 "경계가 아니라 휴리스틱(어림 규칙)"이라고 SECURITY.md 에 적어 둔다.
3. **cron(정기 작업)** — "놓친 실행을 정확히 1번만 복원", "실행 전에 다음 시각을 먼저 전진(최대 1번)", "누가 실행 중인지 PID+시작시각 지문으로 증명", "죽은 소유자의 실행은 `unknown` 으로 표시", "전달 결과가 불확실하면 절대 재시도하지 않음(유실이 중복보다 안전)". 이 부분이 Orbit 의 "담당 에이전트 정기 점검/하트비트"에 가장 직접적으로 쓸모 있다.

가장 큰 경고: Hermes 의 안전장치는 대부분 **Python 정규식·프롬프트 기반 휴리스틱**이다. Orbit 은 같은 모양을 베끼되 "경계"를 OS 격리(worktree 임시 폴더, 환경 변수 스크럽, 읽기 전용 입력)와 git 객체 고정에 두어야 한다. 그리고 Hermes 에는 "순수 로컬 비대화형 = 자동 승인" 같은 편의 기본값이 있어 Orbit 의 fail-closed 와 정면충돌한다.

---

## 1. 터미널 백엔드 추상화 (실행 장소 칸)

### 1.1 최소 ABI: `_run_bash` + `cleanup`

- **메커니즘 [관찰]**: `BaseEnvironment(ABC)` (`tools/environments/base.py:225`)를 상속한 서브클래스는 `_run_bash(cmd, *, login, timeout, stdin_data) -> ProcessHandle`(`base.py:283`, Popen 비슷한 핸들)과 `cleanup()`(`base.py:290`) 두 개만 구현한다. 공통 `execute()`(`base.py:610`)가 반환형 `{"output": str, "returncode": int}` 를 만들며, 스냅샷 sourcing·CWD 추적·타임아웃·인터럽트·출력 상한을 전부 담당한다.
- **"호출마다 새 bash" 모델 [관찰]**: 장수 셸 프로세스가 아니라 매 명령 `bash -c` 를 새로 띄운다. 연속성은 (a) 세션 시작 시 `init_session()`(`base.py:364`)이 로그인 셸의 `export -p`·함수·alias 를 `/tmp/hermes-snap-<session>.sh` 로 캡처(mktemp + mv 원자 게시, `umask 077`), (b) 매 명령 앞에서 `source`, (c) 작업 폴더는 stdout 안에 낀 마커 `__HERMES_CWD_<session>__path__HERMES_CWD_<session>__`(원격) 또는 temp 파일(로컬)로 되돌려받아 유지한다(`tools/environments/base_session_env.py` 의 `_wrap_command_script`, `_split_cwd_marker`).
- **클래스 속성 [관찰]**: `_stdin_mode`(`base.py:234`, "pipe"|"payload"|"heredoc"), `is_local`, `_snapshot_timeout=30`, `_persist_env`, `_sudo_nopasswd_probe_supported`, `_profile_scoped_passthrough` — 백엔드마다 다른 특성은 속성으로만 드러내고 `execute()` 에 `if backend == ...` 분기를 넣지 않는다.
- **스냅샷 오염 방지 [관찰]**: 세션별 변수(`HERMES_SESSION_*` 등)는 `export -p` 전에 subshell 에서 `unset` 해, 값에 개행이 들어 있어도 다음 `source` 에서 코드가 실행되지 않게 한다(#71296). 프로필별 passthrough 이름도 스냅샷에서 빼고 복원한다.
- **Orbit 대응**: 현재 `src/runner/check.ts` 는 "임시 worktree 에서 child_process 로 명령 실행"이 사실상 로컬 백엔드 하나다. ORB-12(에이전트 위임) 이후 "여러 실행 장소"가 오면 `ExecutionPlace { run(cmd, opts): Handle; cleanup(): Promise<void> }` 같은 최소 ABI 가 맞다. 단, Orbit 은 "세션 환경 스냅샷 + CWD 유지"가 필요 없다(검사는 항상 새 worktree 에서 한 번씩 돌고 끝남) -> 스냅샷 기능은 **skip**, ABI 크기만 **adapt**.

### 1.2 시간 초과 · 중단 · 출력 상한

- **적응형 폴링 [관찰]**: `_wait_for_process`(`base.py:457`)는 5ms -> 200ms 로 간격을 늘리며 폴링. `is_interrupted()` 면 kill 후 rc 130 + `hermes_interrupted: True`(`base.py:504`), 데드라인 초과면 kill 후 rc 124 + `hermes_timed_out: True`(`base.py:525`). 플래그가 따로 있는 이유는 **명령 자신이 `exit 124` 한 경우와 구분**하기 위해서다.
- **바깥 벽시계 백스톱 [관찰]**: `execute()` 는 `agent.deadline.run_bounded_sync` 로 +2초 grace 의 바깥 데드라인을 하나 더 건다(#94285). 안쪽 폴링 루프가 멈춰도 바깥이 끊는다. (`base.py` 의 `execute` 본문; 정확한 줄은 `base.py:640-720` 부근.)
- **출력 상한 [관찰]**: `bounded_capture=True`(`base.py:459,618`, 포그라운드 전용)는 `tool_output.max_bytes` 만큼의 head/tail 윈도만 유지해 메모리 폭주를 막는다(#64435).
- **종료 시 정리 [관찰]**: 프로세스 종료 때 `_live_foreground` 레지스트리(`base.py:59`)와 `_exit_fenced`/`_spawns_in_flight`(`base.py:64`)로 "막 스폰 중인 자식"까지 기다려 `kill_live_foreground_processes(now=True)`(`base.py:95`)가 모든 포그라운드 프로세스 그룹을 0.5초 예산 안에 죽인다.
- **로컬 백엔드 [관찰]**: `start_new_session=True` 로 새 프로세스 그룹(`tools/environments/local.py:1073`), 종료는 TERM -> 1초 -> KILL -> `setsid` 로 탈출한 후손 sweep. PID/PGID 재사용 방어로 "리더의 시작 시각 지문"을 비교(`_leader_is_ours`, `local.py:860`; #43044) — 같은 번호의 다른 프로세스를 죽이지 않기 위해서다.
- **Orbit 대응**: ORB-3 러너에는 시간 초과가 있지만(정책의 timeout) "명령 자신의 종료코드 124 와 러너의 시간 초과를 구분"하는 별도 플래그는 [모름 — Orbit 코드는 읽기 범위 밖이라 확인 못 함]. 영수증에 `timedOut: true` 를 종료코드와 분리해 두는 것은 값싸고 효과적 -> **adopt**. 프로세스 그룹 전체 kill + 시작 시각 지문은 Windows(Orbit 개발 환경)에서는 같은 방식이 안 통하므로 **adapt**(Windows 는 `taskkill /T`, 시작 시각은 별도 확인).

### 1.3 "인프라 실패"와 "명령 실패"의 구분

- **메커니즘 [관찰]**: `EnvironmentConnectionError(reason, retry_hint)`(`base.py:140`)는 SSH 다운·Docker 데몬 없음 같은 인프라 실패 전용 예외다. `tools/terminal_tool.py::_degraded_result`(`terminal_tool.py:1339`)가 이를 잡아 `status: "degraded"` + `retry_hint` 로 변환하고 해당 환경을 캐시에서 evict(`_evict_environment_for_task`), `TERMINAL_DEGRADED_MODE=fail`(`terminal_tool.py:1344`)이면 예전처럼 에러+트레이스백.
- 컨테이너가 교체되면 `environment_recreated` 플래그로 모델에게 "이전 상태가 사라졌다"고 알린다(`_mark_recreated`).
- **Orbit 대응**: Orbit 의 영수증/판정은 이미 "unknown" 과 "fail" 이 분리되어 있다(`unknown` 은 PASS 로 안 감). 실행 장소 오류를 "검사 실패(fail)"가 아니라 "검사 불가(HOLD, 사유: 실행 장소 접속 불가)"로 기록하는 규칙이 필요 -> **adopt**. 이것이 안 되면 "SSH 가 죽어서 테스트가 안 돌았는데 '실패'로 기록되어 코드가 나쁜 것처럼 보임" 또는 반대로 "통과로 오해" 사고가 난다.

### 1.4 백엔드 등록 표 + 요구사항 검사표

- **메커니즘 [관찰]**: `tools/terminal_tool_backends.py` — `_ENV_BUILDERS`(`:239`, local/docker/singularity/modal/daytona/vercel_sandbox/ssh) 딕셔너리에서 빌더를 찾고(`:252`), 없으면 플러그인 레지스트리 폴백 `_build_plugin_env`(`:217`). 필요 조건(바이너리 존재, 파이썬 모듈, 사전/사후 검사)은 `_BACKEND_SPECS`(`:320`) 표 하나로 선언하고 일반 검사기 `_check_requirements`(`:341`)가 돈다. 문서 규칙: "새 백엔드 = 표에 한 줄, `elif` 금지"(`tools/AGENTS.md:79-88` 부근; `:87` 에 elif 금지 문구).
- **플러그인 ABI [관찰]** (`website/docs/developer-guide/terminal-environment-plugin.md`): `TerminalEnvironmentProvider` — `name, is_remote, is_container, skip_container_guards, strip_env_keys, cache_path_base, create_environment(**kwargs)`. 내장 이름을 가리는 플러그인은 금지, 속성 접근이 예외를 내면 **기본값(승인 켜짐 유지)** 으로 fail-soft.
- **Orbit 대응**: "두뇌 끼우는 칸"(claude-code/codex/Hermes/자체 두뇌)과 "여러 실행 장소(Docker·SSH)"를 **각각 표 한 줄 + 요구사항 검사표**로 등록하면 같은 패턴이 된다. 특히 `requires: { binary: 'docker' }` 처럼 선언하고 "없으면 이 칸은 비활성, 사유를 사람에게 보여줌"이 자연스럽다. 플러그인 로딩(임의 코드 import)은 Orbit 의 "다운로드 코드 불신"과 충돌하므로 **내장 표만 adopt, 외부 플러그인 로딩은 skip(후속 결정 필요)**.

### 1.5 환경 캐시 · 유휴 정리 · 락

- **메커니즘 [관찰]**: `_active_environments`(`terminal_tool.py:168`), `_creation_locks`(`:171`, task_id 별 락, 락 사전 자체를 보호하는 `_creation_locks_lock` `:172`, double-checked 생성 `:1195-1219`). 유휴 reaper 스레드가 60초마다 `TERMINAL_LIFETIME_SECONDS`(기본 300, `:206`)를 넘긴 환경을 teardown(백그라운드 프로세스가 있으면 활동으로 갱신, teardown 은 락 밖에서).
- **Orbit 대응**: 임시 worktree 는 검사 하나당 만들고 지우므로 캐시 자체는 불필요. 하지만 "원격 실행 장소를 프로젝트 담당 에이전트가 오래 붙들 때"는 유휴 정리가 필요해진다 -> 지금은 **skip**, 실행 장소 도입 이슈에서 재검토.

---

## 2. 원격 실행: 파일 · 자격증명 전달

### 2.1 비밀은 "이름만" 넘기고 값은 클라이언트 프로세스 env 로

- **Docker [관찰]**: `docker run ... -e KEY`(이름만) 로 주고, 값은 `docker` 클라이언트 프로세스의 환경(`client_env_with`)으로 넘긴다 -> 다른 사용자가 읽을 수 있는 `/proc/*/cmdline` 에 비밀이 안 찍힌다(`tools/environments/docker.py:1037-1085`, #96268).
- **SSH [관찰]**: 같은 원리로 `-o SendEnv=NAME`(이름만, 값은 ssh 클라이언트 env). 원격 sshd 가 `AcceptEnv` 로 허용해야 한다(#14091, `ssh.py:282-284`). ControlMaster 는 SendEnv 이름 집합마다 별도 소켓을 쓴다(`ssh.py:93`).
- **Orbit 대응**: Orbit 의 원칙은 "검사 자식 프로세스에 토큰류 환경변수를 넘기지 않는다"이다. 이름만 전달하는 방식은 **"어떤 비밀 이름을 허용 목록에 올렸는지"를 사람이 승인한 뒤에만** 쓰는 예외 통로로 맞다. 원격 실행 장소를 붙일 때 이 방식을 **adopt**(cmdline 에 값 금지 + 이름 허용 목록). 기본은 "비밀 없음".

### 2.2 파일 동기화 (`tools/environments/file_sync.py`)

- **올리기 [관찰]**: (mtime, size) 변화 감지 + 삭제 추적, 최소 간격 5초(`_SYNC_INTERVAL_SECONDS` `:41`), **트랜잭션**(전부 성공해야 상태 커밋, 실패 시 롤백·재시도, 실패 때 rate-limit 시계를 전진시키지 않음 `:261`), 업로드 전 스테이징 사본을 만들고 sha256 해시(읽는 도중 변경 방지), 대량은 tar-over-ssh.
- **되돌려받기 `sync_back` [관찰]** (`:299`): 원격 `.hermes/` tar 를 받아 **올릴 때 해시와 다른 파일만** 호스트에 적용(last-write-wins 경고), 크기 상한 기본 2GiB(`terminal.sync_back_max_bytes` `:54,65`), 재시도 3회(2/4/8초), SIGINT 지연, `fcntl.flock` 직렬화(`:369`, Windows 는 flock 없음 `:364`), `tar.extractall(filter="data")`(`:414`), 자격증명 파일은 올리기 전용, 고아 tar 정리(PID 포함 이름).
- **Orbit 대응**: Orbit 은 원격에서 파일을 "되돌려받아 덮어쓰는" 모델이 아니라 **git 객체(commit/tree)로 고정해서 보내고, 결과는 영수증(데이터)으로만 받는** 모델이다. 이것이 Hermes 의 last-write-wins 문제를 구조적으로 피한다 -> `sync_back` 은 **skip**. 대신 "올릴 때 sha256 으로 입력 고정, 읽는 동안 안 바뀌게 스테이징 사본" 은 **adapt**(git 에서는 tree sha 가 이미 그 역할).

### 2.3 자격증명 파일 전달 (`tools/credential_files.py`)

- **메커니즘 [관찰]**: 샌드박스에 보낼 파일은 `terminal.credential_files` 또는 스킬이 **선언한 것만**, `HERMES_HOME` 상대경로 + `validate_within_dir`(절대경로·`..`·심볼릭 링크 거부). 마스터 저장소(.env, auth.json, mcp-tokens)는 `get_read_block_error` 거부 목록 때문에 마운트가 불가능하며, 가드 모듈 import 가 실패해도 **fail-closed**. Docker 에서는 `-v host:container:ro` 읽기 전용, 심볼릭 링크가 있으면 정화된 복사본(`_readonly_skill_mount_args`).
- **Orbit 대응**: 선언 목록 + 경로 탈출 거부 + 읽기 전용 + 가드 실패 시 fail-closed 는 ORB-3 의 "정책은 base/고정본에서만" 철학과 정확히 같은 결 -> **adopt**.

### 2.4 환경 변수 스크럽 — 단일 팩토리 (가장 값진 패턴)

- **메커니즘 [관찰]**: 자식 프로세스 환경은 **단 하나의 팩토리** `build_subprocess_env`(`tools/environments/local.py:350`, 내부에서 `_sanitize_subprocess_env` `:310` -> `_filter_secret_env` `:242`)로만 만든다. `os.environ.copy()`/`dict(os.environ)` 는 금지(`tools/AGENTS.md:98-105`). 정책은 `tools/environments/local_env_policy.py`:
  - 정적 차단목록 `_STATIC_PROVIDER_ENV_BLOCKLIST`(`:19`) + 프로바이더 레지스트리/OPTIONAL_ENV_VARS 에서 동적 유도(`:65`)
  - **Tier-1 `_ALWAYS_STRIP_KEYS`(`:374`)**: GitHub/봇 토큰, Modal/Daytona 등은 `inherit_credentials` 가 켜져 있어도 **항상** 제거
  - 동적 이름(`AUXILIARY_*_API_KEY`, `GATEWAY_RELAY_*`)과 프로필 게이트 env(`*_ALLOWED_*`) 제거
  - 스킬의 `required_environment_variables`/`terminal.env_passthrough` 로 허용 이름을 추가할 수 있지만 **이미 차단목록에 있는 프로바이더 자격증명은 등록 거부**(`tools/env_passthrough.py:51-119`, GHSA-rhgp-j443-p4rf: 스킬이 `OPENAI_API_KEY` 를 등록해 자식에게 받은 사건). import 실패 시 fail-closed.
  - 윈도우는 환경 변수 이름이 대소문자 무시 -> **대문자로 접어 비교**(`_ALWAYS_STRIP_FOLDED` `:394`). `VIRTUAL_ENV/CONDA_PREFIX/PYTHONHOME` 누출도 제거.
- **Orbit 대응**: ORB-3 는 이미 "토큰류 환경변수를 안 넘김". 차용할 포인트: (1) **팩토리 하나만** 두고 `process.env` 직접 전달을 린트로 금지(테스트로 `child_process.spawn(` 호출처 전수 검사), (2) 차단목록은 이름 패턴(`*_TOKEN`, `*_KEY`, `*_SECRET`) + "항상 제거" 층 + 허용 예외는 **사람 승인 + 차단목록과 충돌하면 거부**, (3) **Windows 대소문자 접기** — Orbit 개발 환경이 Windows 11 이므로 필수. -> **adopt**.

### 2.5 Docker 격리 설정 (`tools/environments/docker.py`)

- **메커니즘 [관찰]**: 장수 컨테이너 `docker run -d ... sleep infinity` + 명령마다 `docker exec`. 보안 인자: `--cap-drop ALL` + 필요한 최소 cap 만 다시 추가(`:308`), `--security-opt no-new-privileges`(`:379`; snap 의 AppArmor 와 충돌해 `docker_snap_compat` 로 예외 `:384,715`), `--tmpfs /tmp`(512m,nosuid), `/run` noexec, `--pids-limit`(`:794`; cgroup 지원을 먼저 프로브 `:432-468`, 256 -> 2048 상향 이력), `--cpus/--memory/--shm-size`, `--network=none` 에어갭 옵션(`:810`, extra_args 가 충돌하면 RuntimeError = fail-closed). 레이블 `hermes-agent=1, hermes-task-id, hermes-profile, hermes-environment`(이미지+마운트 지문 `:50`), 레이블로 컨테이너 재사용·프로세스 간 attach. 고아 컨테이너 reaper(`reap_orphan_containers` `:177`): 종료됨 + FinishedAt 이 오래된 것만, `docker rm`(강제 없이)으로 원자 재확인. "No such container" 면 `_recreate_container`(`:1106`) 후 1회 재시도.
- **Orbit 대응**: Orbit 은 의존성 0 이라 Docker 를 쓰려면 외부 `docker` CLI 호출뿐이다(런타임 의존 아님). "격리 인자 목록을 코드에 고정 + 지원 여부 프로브 + 충돌 시 거부"는 **adapt**. 단 Docker 지원은 후속 이슈, 지금은 설계 근거로만.

### 2.6 egress 프록시 (iron-proxy) — 샌드박스에 진짜 키를 안 준다

- **메커니즘 [관찰]** (`tools/environments/docker_egress.py`, `website/docs/developer-guide/egress-internals.md`): 샌드박스에는 진짜 API 키 대신 **프록시용 가짜 토큰**을 주고, 호스트측 프록시가 요청이 나갈 때 진짜 키로 바꿔 끼운다. `HTTPS_PROXY`/CA 번들 env 를 강제하고, `docker_env`/`docker_forward_env`/`extra_args` 로 우회하면 `enforce_on_docker` 일 때 RuntimeError, 설정이 반쯤 깨진 상태면 컨테이너 시작 자체를 거부. 기본 deny CIDR(루프백·링크로컬·RFC1918·클라우드 메타데이터 IMDS). 상태 파일은 0600/O_NOFOLLOW, 바인드 0.0.0.0 금지, PID 재사용 방어(nonce + starttime).
- **Orbit 대응**: Orbit 의 "AI 리뷰 에이전트에 토큰을 안 준다"의 **더 강한 형태**("에이전트가 외부 API 를 불러야 할 때도 진짜 키는 에이전트 프로세스에 없음"). 두뇌 칸에 자체 최소 두뇌(LLM API 직접)를 붙일 때, API 키는 Orbit 본체가 갖고 두뇌에는 "요청 대행" 형태로만 쓰게 하는 설계로 **adapt**. 구현이 큰 프록시(MITM CA)는 **skip**, "키는 본체가 쥐고 에이전트는 호출 대행만 요청"이 최소형.

### 2.7 보안 경계에 대한 Hermes 의 자기 평가 (SECURITY.md)

- **관찰**: `SECURITY.md:58` §2.2 "유일한 보안 경계는 OS 수준 격리". 승인 게이트·출력 가림·패턴 스캐너는 §2.4(`:137`) "프로세스 안 휴리스틱 = 경계 아님, 사고 예방층". 터미널 백엔드 격리는 **셸 경로만** 가둔다(`execute_code`, MCP, 플러그인은 에이전트 프로세스 안에서 돈다). 자격증명 스코핑(§2.3 `:121`)은 "우발적 유출 감소이지 격리가 아님". 전체 프로세스를 감싸는 Docker/OpenShell 이 지원 자세.
- **Orbit 대응**: 이 한 문단이 Orbit 의 문서화 가치가 있다. "우리의 환경 스크럽/패턴 차단은 사고 예방이고 경계는 아니다. 경계는 (a) 임시 worktree, (b) 읽기 전용 입력, (c) 에이전트에게 토큰/저장소를 안 줌, (d) 사람의 접수 != 적용". 공개 경계표(`docs/data-boundary/`)에 같은 구분을 넣을지 -> open question.

---

## 3. 위험 명령 승인 흐름 (`tools/approval*.py`)

### 3.1 평가 순서 (`check_all_command_guards`, `approval.py:1128`)

[관찰] 순서:
1. 컨테이너 격리 백엔드면 사용자 deny 규칙만 보고 통과(격리가 이미 경계)
2. **`_floor_block`(`approval.py:1046`)** — hardline 패턴 + 런타임 자기삭제 + `sudo -S` + 사용자 `approvals.deny` fnmatch. **yolo / `approvals.mode: off` / cron approve 로도 우회 불가**
3. yolo 또는 mode off 면 통과
4. 영구 허용목록 `command_allowlist`(복합 셸 연산자 포함 명령은 단축경로에서 제외)
5. 무인 컨텍스트 분기
6. `detect_dangerous_command` 후 세션/영구 승인 확인
7. `_human_decision`(`approval.py:773`)

모드 `manual|smart|off`, 알 수 없는 값은 `manual` 로 폴백(YAML 의 bare `off` 가 `False` 로 파싱되는 함정도 정규화). `HERMES_YOLO_MODE` 는 import 시점에 값이 고정(`_YOLO_MODE_FROZEN`, `approval.py:46`) — 프롬프트 주입으로 실행 중에 환경 변수를 바꿔 승격하는 것을 막는다.

- **Orbit 대응**: "바닥(floor)은 어떤 모드로도 못 뚫는다 + 모드 값은 시작 시점에 고정 + 모르는 값은 가장 엄격한 쪽" 3가지는 Orbit 의 fail-closed 와 같은 계열 -> **adopt**. Orbit 에서는 hardline 에 해당하는 것을 "정책에 선언된 금지 규칙(base/고정본에서 읽음)" 으로 두고 ORB-12(위임) 가 이를 참조한다.

### 3.2 위험 명령 탐지 (`tools/approval_detection.py`)

- **메커니즘 [관찰]**: `HARDLINE_PATTERNS`(`:107`; `rm -rf /`, 시스템 디렉터리/홈 삭제, `mkfs`, `dd` 로 블록장치 쓰기, 블록장치 리다이렉트, fork bomb, `kill -1`, shutdown/reboot 등)와 `DANGEROUS_PATTERNS`(약 250줄: 재귀 삭제, `chmod 777`, SQL `DROP`/WHERE 없는 DELETE, `curl | sh`, IMDS `169.254.169.254`, base64 디코드 -> 셸, 비밀 업로드 curl, 유니코드 제어문자, Windows 파괴 명령, `systemctl stop`, `hermes gateway stop` 등). 명령 위치 앵커 `_CMDPOS` 로 따옴표 안 산문 오탐을 줄이고(`_QUOTE_MASKED_HARDLINE_DESCRIPTIONS` `:147-148`), `sh -c`/`eval` 페이로드는 원문 스캔. 입력을 정규화·난독화 해제한 **여러 변형**(`_command_detection_variants`)에 매칭. 파서 한계 초과·따옴표 불균형은 **hardline 으로 fail-closed**, 차단된 페이로드는 `cache/blocked-scripts/*.sh` 로 저장해 복구 안내.
- **Orbit 대응/판정**: 패턴 목록 자체는 **skip**(Orbit 은 셸 명령 승인을 하지 않고 "정책에 적힌 검사 명령만 임시 worktree 에서 돌림" 모델이라 필요가 다름). 다만 두 가지는 **adapt**: (1) "해석할 수 없으면 차단(fail-closed)" 규칙, (2) "차단된 원문을 저장해 사람이 복구/검토할 수 있게" -> Orbit 의 영수증/보류 사유에 원문 해시+저장.

### 3.3 사람 결정 엔진 — 메신저 왕복 큐 (`approval_gateway_wait.py`)

- **데이터 모델 [관찰]**: `_ApprovalEntry`(`approval_gateway_wait.py:25`) = `event`(threading.Event), `data`(`{request_id, ...}`), `result`(`once|session|always|deny`), `reason`, `cancelled`, `settle`. 큐는 `_gateway_queues[session_key]`.
- **흐름 [관찰]**: `_await_gateway_decision`(`:133`)이 항목을 큐에 넣고 알림 콜백으로 메신저에 승인 카드를 보냄 -> 사용자가 `/approve [once|session|always]` 또는 `/deny <reason>`, `/approve all` -> `resolve_gateway_approval`(`approval.py:139`)이 **락 안에서 pop + 결과 확정**해 두 번 처리 방지. 대기 루프는 1초 슬라이스 폴링 + 10초마다 heartbeat(게이트웨이 inactivity watchdog 보호, `activity_heartbeat`).
- **동시 요청 coalesce [관찰]**: 같은 `command + pattern_keys` 가 동시에 오면 하나로 합친다. leader 의 session/always/deny 를 follower 가 채택, `once` 는 follower 가 다시 묻는다(1회 승인이 다른 호출로 번지지 않게).
- **fail-closed [관찰]**: 인터럽트·세션 종료·타임아웃은 모두 **deny**. "withdrawn"(철회: 세션이 사라져서 답을 못 받음)은 **사용자 거부로 표기하지 않는다**(원인을 구분해서 기록). `approvals.timeout` 기본 300초 — **침묵은 동의가 아니다**. 게이트웨이 알림 콜백이 없으면 `pending_approval` 결과를 돌려주고 끝(블로킹 안 함).
- **결과 저장 [관찰]**: `once` 는 아무것도 저장 안 함, `session` -> `_session_approved[session_key]`, `always` -> `command_allowlist` 영구 저장. `save_permanent_allowlist`(`approval.py:447`)는 **디스크 현재 상태와 병합**해 사용자가 디스크에서 지운 항목이 부활하는 버그를 막는다(프로필별 집합).
- **사람 대기 시간 처리 [관찰]**: `human_wait_window`(`approval_human_wait.py:109`)는 사람이 답하는 구간을 배치 데드라인 계산에서 빼 주되, 구간당 `approvals.timeout + 60s` 로 상한을 둔다(#79719). 사람이 느리다고 작업이 영원히 안 끝나지도, 사람 대기 때문에 작업이 시간 초과로 죽지도 않게.
- **Orbit 대응(핵심)**: Orbit 의 결정 카드(ORB-6) "접수 != 적용"과 구조가 거의 같다. 차이/배울 점:
  - Hermes 의 `_ApprovalEntry` 는 **메모리 큐**(프로세스 재시작 시 사라짐) -> Orbit 은 이미 디스크 저장 + 최신성 재확인(`card apply`) 이 있어 더 강하다.
  - **coalesce** 규칙(동일 요청 중복 카드 합치기, once 는 번지지 않기)은 "여러 담당 에이전트가 같은 변경에 대해 같은 카드를 만드는" 상황에 **adopt**.
  - **withdrawn != 사용자 거부** 구분은 영수증/카드 사유 코드(`expired`, `superseded`, `withdrawn`, `rejected`)에 **adopt**.
  - 메신저에서 `/approve` 로 바로 승인하는 UX 는 Orbit 의 "비대화형 CLI 가 신원 확인됨으로 접수하면 안 된다" 규칙과 충돌 -> **메신저 승인은 '접수'까지만**, 적용은 터미널/웹의 신원 확인 후. open question 으로 남김.

### 3.4 smart 모드 (보조 LLM 가디언) — 주의

- **메커니즘 [관찰]** (`tools/approval_smart.py`): 보조 LLM 이 한 단어 `APPROVE|DENY|ESCALATE` 로 판정(`:25-31`, `_VERDICTS` `:33`). 명령은 **신뢰 못 할 입력**으로 취급(셸 주석 제거, XML 구분자로 감쌈, 운영자 정책 문구는 시스템 프롬프트에만). 실패/빈 응답/불확실은 ESCALATE(사람에게). APPROVE 는 해당 명령 **1회만**(패턴 영속화 안 함), DENY 는 사람이 있으면 once/deny 만 허용하는 오너 override. 연속 DENY 가 `denial_breaker_threshold`(기본 3, `approval.py:60-72`)에 닿으면 서킷 브레이커로 "더 이상 재시도하지 말라"는 문구.
- **Orbit 대응/판정**: **skip(기본)**. Orbit 철학은 "지적 없음/AI 판정 != 승인". AI 가 승인을 대신하는 경로가 생기면 결정 카드의 의미가 무너진다. 다만 "AI 가 **보류(ESCALATE)만** 할 수 있고 승인은 못 한다"는 비대칭 사용(= AI 는 카드의 '빈틈' 목록을 늘릴 수만 있음)은 **adapt** 가능. 거부 시 "재시도·말바꿈 금지" 지시와 서킷 브레이커는 ORB-12 에이전트 위임 루프의 폭주 방지로 **adopt**.

### 3.5 무인 컨텍스트 (cron / 단일 질의 / 웹훅)

- **메커니즘 [관찰]** (`tools/approval_context.py`): cron, 단일 질의 `-q`, 무인 플랫폼(webhook, msgraph_webhook, api_server)은 `approvals.cron_mode | single_query_mode | unattended_mode`(`:310,315,322`) — 기본 **deny**, 값이 `approve|off|allow|yes` 일 때만 승인. 사람 없이 보류 승인이 걸려 영원히 매달리는 데드락을 방지(#37284/#87509, `:133-187`). 인터랙티브 여부 플래그는 **ContextVar** 로 묶는다(`:34`; `os.environ` 변조 경합이 GHSA-96vc-wcxf-jjff 원인이었음).
- **함정 [관찰, 한계가 주석에 있음]**: `check_all_command_guards` 는 "CLI/gateway/ask 도 아니고 무인 컨텍스트도 아닌 **순수 로컬 비대화형**"이면 승인으로 간다(주석 `approval.py:1186-1193`). 문서화된 한계이지만 Orbit 관점에서는 fail-open 이다.
- **Orbit 대응**: "사람 없음 = 기본 deny" **adopt**(담당 에이전트가 새벽 정기 점검 중 위험한 일을 만나면 보류 카드를 남기고 끝낸다 — 매달려 기다리지 않는다). "순수 로컬 비대화형 자동 승인"은 **반대로 설계**(비대화형 = deny + 보류 기록).

### 3.6 도구 단 가드와 툴셋 구조

- **`model_tools.py` [관찰]**: `_select_tool_names`(`:316`)는 enabled 합집합 후 **disabled 를 맨 마지막에 차감**(복합 번들이 되살려도 제거됨, #17309 `:335`). `handle_function_call` 파이프라인 = 인자 coercion -> 브리지 도구 언래핑 -> request 미들웨어(fail-open) -> `_pre_dispatch_guards`(플러그인 `pre_tool_call` 차단, ACP 편집 승인 실패 시 fail-closed) -> 실행 미들웨어 -> post 훅. 에이전트 루프 도구(`todo_list, memory, session_search, delegate_task`)는 레지스트리 밖에서 처리. 모든 핸들러는 JSON 문자열 반환, 예외는 `tool_error(_sanitize_tool_error())`.
- **`toolsets.py` [관찰]**: `TOOLSETS` 딕셔너리(`_ts(description, tools, includes)`), `resolve_toolset`(`:368`) 재귀 + 순환/다이아몬드 방지 + 메모. **웹훅용 번들 `_HERMES_WEBHOOK_SAFE_TOOLS`**(`:42`) = web_search, web_extract, vision_analyze, clarify 뿐 — "웹훅 페이로드는 신뢰 못 할 서드파티 콘텐츠: 파일/시스템 실행 금지".
- **위임 [관찰]** (`tools/AGENTS.md:125-151`): `delegate_task` 의 leaf 자식은 `delegate_task, clarify, memory, send_message, cronjob` 도구가 빠지고, `max_spawn_depth` 기본 2, `max_concurrent_children` 3, 자식의 백그라운드 프로세스는 teardown 때 kill(소유권 이전은 `process_manage handoff`), 백그라운드 위임은 프로세스 로컬이며 재시작 생존이 필요하면 cron 이나 `terminal(background, notify_on_complete)` 를 쓰라고 명시.
- **Orbit 대응**: 담당 에이전트의 입력이 "트래커 일감·외부 PR 코멘트"처럼 신뢰 못 할 텍스트일 때, **입력 출처별 도구 허용 번들**(`WEBHOOK_SAFE` 에 해당하는 '읽기 전용 번들')을 두는 것 **adopt**. "disabled 는 항상 마지막에 차감"도 **adopt**(허용 목록 합성 시 금지가 이김). "자식은 위임·메시지·cron 도구가 없다"는 ORB-12 에서 위임 깊이 상한 1~2 로 **adopt**.

### 3.7 백그라운드 프로세스 (`tools/process_registry.py`)

- **메커니즘 [관찰]**: 200KB 롤링 버퍼, 완료 후 30분 보존, 최대 64개 LRU, JSON 체크포인트 `processes.json` 로 크래시 복구, `notify_on_complete`/`watch_patterns`(15초 rate limit, 3스트라이크·평생 8회 후 notify_on_complete 로 강등, 전역 서킷 브레이커)/`heartbeat`(최소 60초). 종료는 부모에게 먼저 SIGTERM 후 후손 순서(`tools/AGENTS.md:114-123`, 146).
- **Orbit 대응**: 담당 에이전트의 "긴 일감 진행 알림"에 **watch rate-limit + 강등** 패턴(알림 폭주 억제)을 **adapt**.

---

## 4. cron (정기 작업) — `cron/*`, `cron/AGENTS.md`, `website/docs/developer-guide/cron-internals.md`

### 4.1 Job 정의 (데이터 모델)

[관찰] `cron/jobs.py::create_job`(`jobs.py:1813`) 의 필드:

- 정체: `id`(uuid4 hex 앞 12자 — 출력 디렉터리 경로의 일부라 **불변 + 경로 탈출 검증**), `name`, `prompt`, `skills[]`, `model/provider/base_url`
- 사전 스크립트: `script`, `no_agent`, `monitor_script/monitor_url/monitor_state`, `context_from`(다른 job 의 출력을 입력으로)
- 일정: `schedule{kind: once|interval|cron, run_at|minutes|expr, display}`, `repeat{times, completed}`
- 상태: `enabled`, `state`(scheduled|paused|completed|running|error), `paused_at/paused_reason`(`paused=True` 로 "운영자 승인 대기" 상태로 생성 가능), `next_run_at`, `last_run_at`, `last_status`(ok|error|delivery_failed|blocked_config|...), `last_error`, `last_delivery_error`, `last_delivery_unverified`, `last_failure{at,detail}`(성공해도 안 지움), `failure_streak`
- 전달: `deliver`(origin|local|platform[:chat[:thread]]|all|bot-chat), `failure_deliver`, `origin`
- 실행 옵션: `enabled_toolsets`, `workdir`, `interpreter`, `reasoning_effort`
- 동시성/회계: `fire_claim{at,by}`, `run_claim`, `pending_slot{scheduled_at,at,by}`, `quota_hold_until`, `unreachable_retry{attempt,at,expr}`

- **작성 필드 vs 스케줄러 소유 필드 분리 [관찰]**: `JOB_DEFINITION_FIELDS`(사람/에이전트가 쓰는 것) 대 스케줄러 소유 상태. `cron/job_definition.py::merge_job_definition` 은 일정이 바뀌면 `pending_slot` 과 quota hold 를 초기화하고, **가져온(import) job 은 paused 로 시작**한다.
- **일정 문자열 파서 [관찰]** (`jobs.py:787` `parse_schedule`): `30m`=반복 간격, `in 30m`=한 번, `every monday 9am`, 5필드 cron(croniter 필요), ISO 타임스탬프(타임존 없는 값은 설정된 타임존으로 해석).
- **Orbit 대응**: 담당 에이전트의 "정기 점검(의존성·보안·문서)" 정의에 필요한 필드 집합이다. 가져올 만한 것: (1) **정의 필드와 런타임 상태 필드의 분리** + 일정 바뀌면 상태 초기화, (2) **가져온/AI 가 만든 job 은 paused 로 시작(사람 승인 후 활성)** — 이는 Orbit 의 "스킬 자동 생성은 사람 승인 후 활성"과 동일 원리, (3) `id` 가 파일 경로에 쓰이면 불변+검증. -> **adopt**. croniter 는 외부 의존이므로 Orbit 은 **자체 5필드 cron 파서(분 시 일 월 요일, 목록·범위·스텝만)** 를 직접 작성해야 한다(의존 0).

### 4.2 저장 · 잠금

- **jobs.json [관찰]**: `~/.hermes/cron/jobs.json`. 원자 쓰기 = 같은 디렉터리에서 `mkstemp_beside` -> fsync -> `atomic_replace` -> **디렉터리 fsync**, 권한 0600(`jobs.py:43,1554-1587`). 잠금은 `.jobs.lock`(`jobs.py:251`): 프로세스 내 RLock + `fcntl.flock`/`msvcrt.locking`, `LOCK_NB` 를 데드라인까지 폴링(`:257-263`, 상한 `:109`). **타임아웃이면 로그만 남기고 프로세스 내 잠금만으로 계속** = 스케줄러 생존 우선(degraded lock). 이 때문에 `_save_jobs_unlocked`(`:1554`)에 **"shrink-merge" 최대 5회**(디스크에 예상 밖으로 새로 생긴 job 을 병합, `:1430-1475`)라는 보정이 붙어 있다. 잡별 `_fire_job_lock`(`jobs.py:343`, `.fire-<uuid5>.lock`)은 **못 잡으면 fail-closed**(발사 안 함).
- **틱 락 [관찰]**: `<home>/cron/.tick.lock`(`scheduler_tick.py`).
- **실행 이력/사건 [관찰]**: SQLite `cron/executions.db`(synchronous_full), 전달 큐 `cron/deliveries.db`(0600).
- **Orbit 대응**: Hermes 가 JSON 파일 + 파일 락 + 병합 보정이라는 복잡한 길을 간 이유는 "여러 프로세스(게이트웨이, CLI, 여러 프로필)가 같은 파일을 쓰기 때문"이다. Orbit 은 `node:sqlite`(WAL, 트랜잭션, `BEGIN IMMEDIATE`)로 일감/실행 원장을 두면 shrink-merge·락 파일·degraded lock 이 **통째로 불필요**하다 -> job 저장은 **adapt(SQLite 로 대체)**. "락 타임아웃 시 프로세스 안 락만으로 진행"은 Orbit 에선 **skip**(fail-closed: 락 못 잡으면 그 틱은 건너뛰고 기록). 단 "원자 쓰기 + 디렉터리 fsync + 0600"은 JSON 영수증 파일 저장(이미 있을 것)에 **재확인용으로 adopt**.

### 4.3 틱(하트비트) 루프 — `cron/scheduler_tick.py::_tick_admitted` (`:73`)

[관찰] 기본 60초 주기. 순서:
1. stale-code 양보(코드가 업데이트되어 낡은 틱커면 새 쪽에 양보)
2. 틱 락 획득(못 잡으면 0 반환)
3. ESTOP/드레인 확인
4. 배달 큐 drain
5. 죽은 owner reap
6. `get_due_jobs()`(`jobs.py:2877`)
7. 저장소 쓰기 불가면 dispatch 차단(`store_health`)
8. **반복 job 의 `next_run_at` 을 실행 전에 먼저 전진 — at-most-once**(`scheduler_tick.py:140-159`, `:62` 주석: 지속 전진이 안 되면 크래시 시 재발사하므로 건너뜀이 at-most-once 계약). 저장 실패 시 반복 job 은 **건너뜀**.
9. 프로필별 `cron.max_parallel_jobs` 크기의 지속 스레드풀에 **비블로킹 dispatch**

- **Orbit 대응**: Paperclip 에서 가져오기로 한 "하트비트"를 Orbit 에서 구현할 때의 구체 골격이다. 핵심 3가지를 **adopt**: (a) **발사 전 다음 시각 선전진**(크래시 후 중복 실행 방지), (b) 락 못 잡으면 이번 틱은 아무것도 안 함, (c) 저장소를 못 쓰면 발사 금지. 스레드풀은 Node 에서는 단순히 `Promise` 동시성 상한(프로젝트별)로 **adapt**.

### 4.4 "놓친 발생"(missed occurrence) 회계 — 가장 정교한 부분

- **`pending_slot` [관찰]** (`cron/AGENTS.md:25`, `cron/occurrences.py`): `next_run_at` 을 전진시키는 순간 같은 저장 안에서 `pending_slot{scheduled_at, at, by}` 를 찍는다. "전진은 했는데 claim(실행권 획득) 전에 크래시한 구간"을 위한 표식. owner 가 **증명적으로 사라졌을 때** `unclaimed_pending_slot`(`occurrences.py:78`)이 그 슬롯을 **정확히 1회** 복원한다.
- **중복 방지 [관찰]**: `completed_occurrence(job, instant)`(`occurrences.py:22`)이 executions 원장에서 `scheduled_instant` 가 같은 **completed** 행이 있는지 본다. `failed/unknown` 은 완료로 치지 않음.
- **지각 허용(grace) [관찰]**: `_compute_grace_seconds`(`jobs.py:941`) = 주기의 절반을 **[120초, 2시간]** 으로 clamp. grace 를 넘기면 백로그를 하나로 접어 **1회만** 실행(`catch_up`), `cron.catch_up_missed: false` 면 사유 로그와 함께 스킵. 원샷은 120초 grace 후 폐기 + 진단 파일. 일시정지 중 도래한 것은 resume 시 1회 late/catch-up.
- **Orbit 대응**: 노트북이 꺼져 있었다 켜지는 개발자 PC(Orbit 의 주 환경)에서는 이 계약이 필수다. "월요일 9시 점검"이 놓쳤을 때 (1) 몇 번이든 쌓지 말고 1회, (2) 너무 늦으면 스킵하되 이유를 남기고, (3) 같은 시각의 완료 기록이 있으면 안 돌린다. **adopt(규칙 그대로)**, 구현은 SQLite 테이블 한 개 `occurrences(job_id, scheduled_instant, status)` 로 단순화 가능.

### 4.5 Claim / 실행 원장

- **Claim [관찰]** (`jobs.py:2736` `claim_job_for_fire`): 전역 jobs 락 + 잡별 fire fence 안에서 `fire_claim{at, by=machine:pid+uuid}` 를 CAS 로 기록. TTL 300초, 하트비트 60초, 시계 skew 허용 60초. 수동 실행(`run`)은 occurrence 를 스탬프하지 않음. `claim_dispatch`: 유한 원샷은 **실행 전에** completed 를 증가(at-most-times).
- **executions 테이블 [관찰]** (`cron/executions.py:60-67`): `executions(id, job_id, source, process_id, pid, process_started_at, status CHECK IN ('claimed','running','completed','failed','unknown'), handoff_pending, handoff_started_at, claimed_at, started_at, finished_at, error, delivery_outcome, scheduled_instant, progress_at)`.
- **상태 전이 [관찰]**: `claimed -> running -> completed | failed`, 터미널 상태는 불변. `recover_interrupted_executions`(`executions.py:359`): owner 사망이 **증명될 때만** `unknown`("부작용이 일어났는지 모름" 표시). 살아있지만 침묵한 owner 는 `max(3 x inactivity, script timeout, 7200s)` 초과 시 wedged 로 간주해 `unknown`(**프로세스는 죽이지 않음**). 터미널 행은 최대 1000개 보존. **프로세스 신원은 (pid, 시작 시각 지문) 쌍** — PID 존재만으로 판단하지 않음.
- **Orbit 대응**: Orbit 의 영수증 상태(pass/fail/unknown)와 정확히 맞물린다. 새로 얻을 것: (1) 상태기계에 **`claimed` 와 `unknown`(= 크래시로 끊겨 결과를 모르는 실행)** 을 명시적으로 추가 — `unknown` 은 PASS 로 가지 않고 HOLD, (2) **owner 신원 = pid + 시작 시각**, (3) "죽었음이 증명될 때만 unknown 처리, 살아있으면 건드리지 않음". -> **adopt**. 이것이 ORB-12(위임 작업 중단/재개)의 중단 복구 규칙의 직접 근거가 된다.

### 4.6 실행 환경

- **격리 [관찰]**: 항상 **새 에이전트 세션**(대화 이력 없음, 메모리 provider 미실행 `skip_memory=True`). `cronjob`·`messaging`·`clarify` toolset 은 비활성(재귀 방지, `cron.allow_agent_scheduling` 으로 cronjob 만 해제 가능).
- **프롬프트 주입 스캔 [관찰]** (`tools/cronjob_prompt_scan.py:27` `_CRON_THREAT_PATTERNS`): 생성/수정 시 엄격 패턴 + exfil 패턴, 런타임에 조립된 프롬프트(스킬 포함)는 느슨한 4패턴, 보이지 않는 유니코드는 사용자 프롬프트는 차단·스킬은 제거. 오탐 이력(#3968) 때문에 이원화.
- **도구 목록 해석 실패 시 [관찰]** (`cron/scheduler.py:456-473` `_resolve_cron_enabled_toolsets`): 전체 도구를 주는 대신 **실행 거부**(#111380). 빈 리스트 = 도구 0개.
- **비활동(idle) watchdog [관찰]** (`scheduler.py:1197-1206,1929-2037`): `HERMES_CRON_TIMEOUT` 기본 600초(0 = 무제한), **벽시계가 아니라 마지막 활동 이후 시간**, 절전으로 멈춘 시간은 제외, 5초 폴링, 별도 데몬 스레드, 초과 시 하드 인터럽트 + `TimeoutError`(`_raise_inactivity_timeout` `:1908`).
- **사전 스크립트 [관찰]**: `HERMES_HOME/scripts/` 안으로만(`_resolve_script_path`: NUL·절대경로·`~`·심볼릭 탈출 차단), 확장자로 인터프리터 결정(shebang 무시), `interpreter` 는 절대경로 Python 만, 환경은 `build_subprocess_env(strip_launch_profile=True)`, 기본 타임아웃 3600초, 취소·타임아웃 시 `kill_process_tree`, stdout/stderr 는 **모든 반환 경로 전에 redact**(실패하면 `[REDACTED - redaction failed]`).
- **모니터 모드 [관찰]** (`cron/monitor.py`): 출력의 정확한 바이트 sha256(`:44-46`)이 지난번과 같으면 **에이전트(= 비용)를 아예 안 부른다**. 달라지면 diff(4000자) + 새 출력(8000자)을 프롬프트에 주입. 소스 실패는 "변경"이 아니라 ERROR. 해시 저장은 감지 시점에. `wakeAgent=false` 게이트도 존재.
- **침묵 응답 [관찰]**: `[SILENT]`(응답 전체/첫 줄/끝 줄만 인정, 본문 중간은 일반 내용)이면 전달은 억제하되 출력은 저장. `[CRON_FAILURE]` 첫 줄은 에이전트가 스스로 선언한 실패.
- **Orbit 대응**:
  - **모니터 모드 = Orbit 의 "새 변경 자동 검사"에 딱 맞는 게이트**: head commit/tree sha 가 지난번과 같으면 두뇌를 호출하지 않는다. Orbit 은 tree sha 가 이미 있어서 해시 계산도 필요 없다 -> **adopt (예산 소진 방지의 가장 싼 장치)**.
  - **비활동 watchdog**(벽시계 아님, 절전 제외): 노트북 절전이 흔한 환경에서 **adopt**.
  - **도구 목록 해석 실패 = 실행 거부**: Orbit 의 정책 해석 실패 = HOLD 와 동일 -> **adopt**.
  - **사전 스크립트 경로 규칙**(상대경로, 탈출 금지, 확장자로 인터프리터 결정, shebang 무시): 정책의 검사 명령이 외부 파일을 가리킬 때 **adopt**.
  - 정규식 기반 프롬프트 주입 스캔: **skip(경계로는 안 씀)**; 입력을 신뢰하지 않는 구조(읽기 전용 번들)가 우선.

### 4.7 결과 전달 (메신저로)

- **deliver 문법 [관찰]** (`cron/scheduler_delivery.py:1973` `_deliver_result`): `origin | local | <platform> | <platform>:<chat_id>[:thread] | all | bot-chat[:profile]`. 대상은 **발사 시점에 해석**한다(저장 시점이 아님). 플랫폼 이름은 `_KNOWN_DELIVERY_PLATFORMS` 화이트리스트(환경변수 열거 방지). 채널 디렉터리로 `#name` 해석. 라이브 어댑터 우선 -> standalone 폴백 -> 재연결 큐. 응답 래핑 헤더/푸터(`cron.wrap_response`). **전달 단일 지점에서 `_redact_cron_payload` 로 비밀 가림** — LLM 응답, 미러, 세션 전사 모두 같은 지점을 지난다. 미디어 경로 정책(`filter_media_delivery_paths`).
- **결과 분류 [관찰]** (`cron/scheduler.py:2902` `_classify_delivery_outcome`): `delivered | queued | suppressed | suppressed_acked | failed | not_configured`. 실행 성공/실패와 **별개로** `last_status=delivery_failed` 를 둔다(일은 됐는데 알림이 안 간 상태를 구분).
- **재시작 안전 큐 [관찰]** (`cron/delivery_queue.py`): `deliveries.db` 에 enqueue — `status ∈ pending|delivering|delivered|failed|unknown|suppressed`(`:116,129`), `execution_id` 가 멱등 키. 게이트웨이가 **한 번만 claim**하고, claim 후 죽은 소유자의 항목은 `unknown` 으로 표시하며 **절대 재시도하지 않는다**(`:6` docstring: "losing a delivery is safer than duplicating"; `:283-305` 죽은 owner fence). 
- **Orbit 대응**: "알림(메신저)"은 Orbit 에서 **켜고 끄는 부품**이므로 이 구조가 좋은 틀이다.
  - 실행 결과와 전달 결과를 **분리 기록**(영수증 vs 알림 기록) **adopt**.
  - 비밀 가리기를 **전달 단일 지점**에 두는 것(발신 경로가 여러 개여도 한 곳을 통과) **adopt** — ORB-3 의 secrets.ts 를 "발신 직전 필터"로도 호출.
  - 전달 `unknown` = 재시도 금지: Orbit 은 알림이 두 번 가는 것보다 한 번 빠지는 게 안전한 성격이 다름 — 단 결정 카드(= 사람이 꼭 봐야 하는 것)는 "유실"이 위험하므로 **카드는 디스크에 남고 대시보드/CLI 로 항상 조회 가능**, 알림은 "찔러주는" 보조 -> 알림만 at-most-once, 카드 자체는 at-least-once-visible 로 **adapt**.
  - 대상을 발사 시점에 해석 + 이름 화이트리스트 **adopt**.

### 4.8 실패 처리

- **blocked_config [관찰]**: 설정 때문에 못 도는 job 은 `[blocked_config]` 마커로 **1회만** 알림(`:silent` 변형 존재). 사전 점검(`cron/scheduler_preflight.py`)이 provider 키 누락·전달 대상 오류 등을 **자원을 쓰기 전에** 차단. 폴백 체인이 있으면 통과.
- **인시던트 원장 [관찰]** (`cron/incidents.py:79-138`): `cron_incidents(id=job[:6]_sig, job_id, error_sig, state detected|alerted|resolved|closed, failure_type rate_limit|timeout|auth|delivery|config|script|agent, first_seen_at, last_seen_at, acked_at, alerted_at, closed_at, error≤500자(redact), output_file)`. `error_sig = sha256(job + 정규화한 오류 앞 200자, 지속시간 숫자 마스킹)`(`:131`). **같은 시그니처는 ack 또는 쿨다운(`cron.failure_repeat_alert_hours` 기본 6) 동안 재알림 억제**, `failure_streak` 넛지, 복구되면 인시던트 자동 resolve. `last_failure` 는 성공해도 안 지워 "최근 실패 이력"을 보존.
- **도달 불가 재시도 사다리 [관찰]** (`cron/unreachable_retry.py:4,31`): 일시적 네트워크/DNS 오류 **이면서 모델 API 를 한 번도 못 부른 경우에만** 5 -> 15 -> 30분 뒤 재실행(`is_model_unreachable_failure` `:58`). 부작용이 없음을 증명할 수 있는 조건에서만 재시도. 재시도 대기 중에는 실패 알림 억제, 모델에 닿은 실행이 사다리를 리셋.
- **쿼터 보류 [관찰]** (`cron/quota_hold.py:3,35,112`): provider 가 명시적으로 `retry after <N>s` 를 준 경우에만(정규식 `:35`, 임의 텍스트가 아니라 AuthError 에서만 `:41`), `next_run_at` 을 창 종료 + 60초 이후로 이동해 매 틱 실패 호출을 피함.
- **저장소 상태 [관찰]**: 저장소가 읽기 전용/가득 차면 `store_health` 가 dispatch 차단·기록. 틱 하트비트/마지막 성공 파일(`ticker_heartbeat`, `ticker_last_success`)로 `hermes cron status` 점검.
- **스케줄러 provider 교체 [관찰]**: pluggable `CronScheduler` provider(`cron.provider`, 기본 in-process, 외부 원샷+웹훅 JWT 방식도 있음). 외부가 실패하면 **항상 내장 틱커로 폴백** = "cron 이 트리거를 잃지 않음".
- **Kanban 다중 에이전트 큐 [관찰: cron/AGENTS.md:97-149 문서만, 코드는 `hermes_cli/` 라 읽지 않음 -> 코드 동작은 모름]**: SQLite 보드, 디스패처 60초 루프(stale claim 회수 -> ready 승격 -> 원자 claim -> 프로필 스폰), `kanban.failure_limit` 연속 2회 실패 시 자동 block, 종료코드 **78**(자격증명 폐기·모델 소멸)은 첫 시도에서 **sticky block**, 워커 생존은 `(worker_pid, worker_started_at)` 지문, board = 하드 경계 / tenant = 소프트 네임스페이스. (`cron/AGENTS.md:124-126`)
- **Orbit 대응**: 담당 에이전트의 "막힘·만료·빌드깨짐·예산소진 알림"을 만들 때 그대로 쓰는 **인시던트 모델**이다. **adopt**: (1) 오류 시그니처(숫자 마스킹) 기반 dedup + 쿨다운 + ack, (2) 실패 유형 분류 enum, (3) "부작용 없음이 증명될 때만 재시도"(Orbit 에선 '두뇌를 한 번도 안 부른 단계의 실패'에만 자동 재시도), (4) 설정 오류는 1회만 알리고 설정이 고쳐질 때까지 조용히 멈춤(`blocked_config`), (5) **연속 N회 실패 시 자동 block + 종료코드 78 같은 '재시도해도 소용없음' 신호는 즉시 sticky block**. Kanban 은 ORB-12 일감 위임의 상태기계 참고 자료이나 코드 근거가 없으니 문서 수준으로만 **adapt**.

### 4.9 에이전트용 cron 도구와 라이프사이클 가드

- **`cronjob` 도구 [관찰]** (`tools/cronjob_tools.py`, 액션 create/list/update/pause/resume/run/remove): 생성 시 프롬프트 스캔, 스크립트 경로 검증, `base_url` 검증(자격증명이 공격자 엔드포인트로 가는 것 방지), `context_from` 참조 검증, bot-chat 대상 검증.
- **라이프사이클 가드 [관찰]** (`cron/lifecycle_guard.py`): 게이트웨이 재시작 명령, 파이썬 인터프리터 일괄 kill 같은 "스스로를 죽이는 job" 을 **생성 단계에서 거부**.
- **Orbit 대응**: 담당 에이전트가 스스로 새 정기 점검을 만들 수 있게 한다면 (a) 생성 단계 검증, (b) AI 가 만든 job 은 paused(승인 대기)로 시작, (c) 자기 자신을 끄는/지우는 job 거부. **adopt**. 에이전트의 cron 생성 능력은 처음에는 **끄는 것이 기본**(Hermes 도 cron 안에서는 비활성이 기본).

---

## 5. 차용 판정 요약표

| # | 기능 | 판정 | 한 줄 이유 |
|---|------|------|-----------|
| 1 | 실행 장소 최소 ABI(`_run_bash`+`cleanup`) | adapt | 크기만 차용. 세션 스냅샷/CWD 유지는 Orbit 에 불필요 |
| 2 | 표 기반 백엔드 등록 + 요구사항 검사표 | adopt | "elif 금지, 표 한 줄" 은 두뇌 칸·실행 장소 칸 공통 패턴 |
| 3 | 인프라 실패 != 명령 실패 구분 | adopt | 접속 불가가 '코드 실패'로 기록되면 판정이 왜곡 |
| 4 | 시간 초과/중단 플래그 분리, 바깥 벽시계 백스톱 | adopt | 종료코드 124 모호성 제거 |
| 5 | 이름만 전달(`-e KEY`/`SendEnv`), 값은 클라이언트 env | adopt | cmdline 노출 방지. 사람이 승인한 이름만 |
| 6 | 단일 env 빌더 + Tier-1 항상 제거 + 윈도 대소문자 접기 | adopt | ORB-3 비밀 규칙의 코드 구조화 |
| 7 | 파일 동기화 `sync_back` | skip | git 객체 고정 + 영수증 데이터만 받는 모델이라 구조적으로 불필요 |
| 8 | egress 프록시 | adapt | 최소형: 키는 본체가 쥐고 두뇌는 호출 대행 요청 |
| 9 | hardline 바닥(모드로 못 뚫음) + 모드 값 시작 시점 고정 | adopt | fail-closed 와 동일 철학 |
| 10 | 거대 정규식 위험 명령 목록 | skip | 셸 명령 승인 모델이 아님. "해석 불가=차단"만 adapt |
| 11 | 메신저 승인 큐(coalesce, withdrawn!=거부, 침묵!=동의) | adapt | 메신저 승인은 '접수'까지만, 적용은 신원 확인 후 |
| 12 | smart(LLM) 승인 | skip | AI 판정이 승인을 대체하면 결정 카드 무의미. ESCALATE 만 허용하는 비대칭은 가능 |
| 13 | 무인 컨텍스트 기본 deny | adopt | 사람 없으면 보류 카드를 남기고 끝 |
| 14 | 순수 로컬 비대화형 자동 승인 | skip(반대로 설계) | Orbit fail-closed 와 충돌 |
| 15 | 입력 출처별 읽기 전용 툴 번들, disabled 마지막 차감 | adopt | 신뢰 못 할 텍스트에서 시작한 일감 |
| 16 | 위임 깊이/동시 자식 상한, 자식에게 위임/메시지/cron 도구 제거 | adopt | ORB-12 |
| 17 | job 정의/런타임 상태 필드 분리, AI 생성 job paused 시작 | adopt | 스킬/정기점검의 사람 승인 활성 |
| 18 | JSON 파일 + 파일 락 + shrink-merge | skip | `node:sqlite` 트랜잭션으로 대체 |
| 19 | 락 타임아웃 시 프로세스 내 락만으로 진행 | skip | fail-closed 와 충돌 |
| 20 | 발사 전 `next_run_at` 선전진(at-most-once) | adopt | 하트비트 골격 |
| 21 | `pending_slot` + 완료 원장으로 놓친 발생 1회 복원, grace clamp [120s, 2h] | adopt | 노트북 절전 환경 |
| 22 | executions 원장 `claimed/running/completed/failed/unknown`, (pid, 시작시각) 신원 | adopt | ORB-12 중단 복구 |
| 23 | 모니터 모드(입력 해시 같으면 두뇌 호출 생략) | adopt | tree sha 로 예산 절약 |
| 24 | 비활동 watchdog(절전 제외) | adopt | |
| 25 | 인시던트 시그니처 dedup + 쿨다운 + ack + 자동 resolve | adopt | 알림 피로 방지 |
| 26 | 도달불가 재시도 사다리(호출 0회 증명 조건) | adapt | 두뇌 호출 전 단계에만 |
| 27 | 쿼터 보류(명시적 retry after 만) | adapt | 예산 소진 알림과 연결 |
| 28 | 전달 단일 지점 redact, 전달 결과 분류, unknown 재시도 금지 | adapt | 카드는 유실 불가, 알림만 at-most-once |
| 29 | 외부 스케줄러 provider + 내장 폴백 | skip | 지금은 단일 프로세스 |
| 30 | 프롬프트 주입 정규식 스캔 | skip(경계로는) | 구조적 격리가 우선, 보조 경고로만 |
| 31 | 자체 5필드 cron 파서 | adopt(신규) | croniter 의존 불가 |

---

## 6. 함정 (Hermes 가 겪은 것, 근거 포함)

1. **락 타임아웃 시 degrade** — `.jobs.lock` 을 30초 못 잡으면 프로세스 내 락만으로 계속 진행(`jobs.py:109,257-263`). 그 대가로 shrink-merge 보정 5회(`jobs.py:1430-1475`)가 필요해졌다. 교훈: 락을 못 잡을 때 진행하면 보정 코드가 눈덩이로 늘어난다.
2. **무인 승인 데드락** — 웹훅/cron 에서 사람이 없는데 승인을 기다려 영원히 매달림(#37284, #87509; `approval_context.py:133-187`).
3. **PID 재사용** — 같은 번호의 남의 프로세스 그룹을 죽임(#43044; `local.py:860-930`). PID 만 믿지 말고 시작 시각을 함께.
4. **세션 변수 스냅샷 오염** — 값의 개행으로 다음 `source` 에서 코드 실행(#71296).
5. **환경 변수 이름 대소문자(Windows)** — 차단목록이 대소문자를 구분하면 우회됨 -> 대문자 접기(`local_env_policy.py:394`).
6. **Windows OpenSSH 는 ControlMaster 미지원**(#73927; `ssh.py:23-25`) — 매 명령 새 연결로 성능 저하. Orbit 개발 환경이 Windows 이므로 직접 영향.
7. **스킬이 비밀 환경 변수를 자식에게 통과시키도록 등록** — `OPENAI_API_KEY` 사건(GHSA-rhgp-j443-p4rf; `env_passthrough.py:51-119`).
8. **`os.environ` 변조 경합으로 인터랙티브 판정 우회**(GHSA-96vc-wcxf-jjff; `approval_context.py:34`) -> ContextVar.
9. **snap Docker 의 AppArmor 가 `no-new-privileges` 와 충돌**(`docker.py:384,715`), s6-overlay 의 `--init`/noexec `/run` 충돌(#34628), PID 제한 256 이 너무 작아 2048 로 상향 — 격리 인자는 환경마다 깨진다 -> 프로브 후 적용.
10. **허용목록 디스크 부활 버그** — 사용자가 디스크에서 지운 항목이 메모리 상태로 되살아남 -> 디스크 병합 저장(`approval.py:447`).
11. **프롬프트 스캔 오탐**(#3968) — 사용자 프롬프트는 엄격, 조립 프롬프트는 느슨으로 이원화.
12. **프로필 멀티플렉스에서 모듈 전역/ContextVar 누수** — 다른 프로필의 jobs.json 에 기록된 사례(cron/AGENTS.md 의 프로필 관련 주의; 정확한 줄은 [모름]). 교훈: 프로젝트/에이전트 여러 개를 한 프로세스에 넣을 때 "현재 프로젝트"를 전역 변수에 두지 말고 인자로 넘긴다.
13. **승인 타임아웃/게이트웨이 stale 알림**(#112548) — 늦게 도착한 알림이 이미 닫힌 요청을 건드림. 요청 id 로 대응.
14. **휴리스틱을 경계로 착각** — Hermes 자신도 `SECURITY.md` §2.2/§2.4 에서 인정(`SECURITY.md:58-64,137-150`).
15. **`/tmp` 스냅샷 파일 방식은 공유 호스트에서 위험** — `umask 077` + mktemp 로 완화하지만 근본적으로 호스트 파일시스템에 의존.

---

## 7. 열린 질문 (Orbit 쪽 결정이 필요한 것)

1. 두뇌 칸의 호출 ABI 를 Hermes 의 `execute -> {output, returncode}` 모양(프로세스 단위)으로 맞출지, "diff 넣고 구조화된 지적 JSON 받기" 모양(ORB-13 의 현재 방식)으로 통일할지. 두 가지는 요구 보안 수준이 다르다(전자는 도구 실행 권한, 후자는 읽기 전용).
2. Windows/폐쇄망에서 SSH ControlMaster 대체: 매 호출 새 연결을 감수할지, 장수 에이전트 프로세스를 원격에 둘지.
3. 일감/실행 원장을 `node:sqlite` 로 이식할 때 프로세스 간 락 모델: 단일 소유 프로세스(데몬) + CLI 는 요청만? 아니면 SQLite WAL + `BEGIN IMMEDIATE` 로 다중 프로세스 허용?
4. 메신저 승인 왕복을 결정 카드(접수 != 적용)와 어떻게 일치시킬지. 메신저 응답은 '접수'로만 치고, 적용은 터미널/웹에서 신원 확인 후라는 규칙으로 가도 되는지(사용성 vs 안전).
5. 비밀을 자식에게 안 넘기는 정책과 이름 전달(`-e KEY`/`SendEnv`)의 호환: "사람이 승인한 이름 허용 목록"을 `.orbit/policy.json` 에 둘지 사용자 고정본에 둘지(정책은 base/고정본에서만 읽는 규칙과의 정합).
6. 담당 에이전트의 '정기 점검' 일정 문법: 5필드 cron 직접 구현 vs "every weekday 09:00" 같은 제한 문법만 제공.
7. 놓친 발생 grace 의 기본값: Hermes 는 [120초, 2시간] clamp. 개발자 노트북 환경에서 "월요일 아침 점검"을 점심에 켜도 돌릴지(기본 catch-up) 정책으로 뺄지.
8. Hermes 를 두뇌로 꽂을 때 Hermes 쪽 승인 게이트(자체 위험 명령 승인)와 Orbit 결정 카드가 이중이 되는 문제: Hermes 를 `approvals.mode=manual` + `unattended_mode=deny`(기본)로 고정하고, 거부된 명령은 Orbit 보류 카드로 올리는 연결이 가능한지 — [모름: Hermes 의 ACP/프로그램 인터페이스 쪽 코드는 이 레인에서 읽지 않음].
9. 공개 경계표(`docs/data-boundary/`)에 "스크럽/패턴은 사고 예방, 경계는 OS 격리·읽기 전용 입력·사람의 적용"이라는 문장을 넣을지(공개 repo 파일이므로 사람이 읽고 결정).

---

## 8. 이 레인에서 확인하지 못한 것 (모름)

- `singularity` / `modal` / `daytona` / `vercel_sandbox` 백엔드 개별 구현 세부(표와 추상 클래스 수준까지만 확인).
- `code_execution_tool` 의 RPC 샌드박스 구조, `process_registry.py` 의 체크포인트 상세.
- `hermes_cli/` 의 Kanban 구현 코드(문서 `cron/AGENTS.md:97-149` 수준만 확인).
- 게이트웨이의 메신저 어댑터(텔레그램/슬랙 등) 구현 — 이 레인 범위 밖(다른 레인에서 다룸).
- 일부 인용은 파일 단위로 읽고 주요 심볼의 줄 번호만 grep 으로 재확인했다. 함수 본문 안쪽의 세부 줄은 대략치이며 "부근"으로 표기한 곳이 있다.
