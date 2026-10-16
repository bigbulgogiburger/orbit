# v0.6 수용 UAT 기록

명세 [§8.1 수용 매트릭스](../../planning/spec-v0.6.md)의 "증거 위치" 칸이 가리키는 원본 기록이다. 모두 배포 묶음(`npm pack` 타르볼)을 깨끗한 새 홈에 풀어 띄운 데몬에 대고 돌렸고, 결과 줄은 `✓`(기대대로)·`✕`(어긋남)·`△`(판정 못 함)로 시작한다. 로그인 링크·세션·비밀 값은 남기지 않는다(시험용 가짜 값도 이름만).

| 파일 | 무엇 | 대상 묶음 |
|---|---|---|
| `uat7.txt` · `uat7-review-rerun.txt` · `uat7-s8-rerun.txt` | 화면(Aside 브라우저) 시나리오 1차 + 실제 두뇌(claude·codex 구독 CLI) 위임·리뷰 | main 묶음 |
| `uat8.txt` · `uat8-s13-rerun.txt` | 화면 시나리오 2차(s13 은 시나리오 경쟁 조건을 고쳐 다시 돌림) | main 묶음 |
| `uat9.txt` | 새 홈에서 화면 20시나리오 한 번에 — ✓153 ✕0 △0, 콘솔 오류 0 | main 묶음 |
| `uat10-offline.txt` · `uat10-netlog.txt` | 오프라인 흉내 — 빈 npm 캐시·`npm_config_offline`, node 프로세스의 바깥 연결을 막는 차단기를 끼워 설치·`up`·화면 13시나리오. node 가 아닌 프로세스(git·codex)는 못 막고, 진짜 네트워크 끊기는 아니다 | main 묶음 |
| `uat-ssh.txt` | Git 에 든 sshd 를 잠깐 띄워 ssh 실행 장소 확인 | main 묶음 |
| `codex-cli-uat.md` | Codex 가 CLI 명령을 하나씩 돌린 보고 | 머지 전 이른 묶음 |
| `main-smoke.txt` | main 묶음 설치·`up`·`status`·`open --print`·`down` | main 묶음 |
| `uat11-<레인>.txt` | 매트릭스 행을 레인 8개(websec·gwsism·ui·budget·cards·auto·memskill·daemonenv)로 나눠 실제 데몬에 직접 확인. 여기서 찾은 결함은 ORB-46 에서 고쳤다 | main 묶음 |
| `uat12-<레인>.txt` | ORB-46 수정 묶음으로 UAT11 의 실패 레인(auto·memskill·daemonenv)을 다시 — auto ✓56 · memskill ✓49 · daemonenv ✓84, ✕0 | ORB-46 브랜치 묶음(커밋 a393404) |
| `uat13-netobs.txt` | **UAT13** — UAT10 오프라인 흉내를 **네트워크 3겹 관측**으로 다시 — ① node 차단기 ② node 가 띄운 모든 자식의 실행 파일·인자 기록 ③ 모든 프로세스의 TCP 연결을 훑어 Orbit 프로세스 사슬 것만. 빈 캐시 offline 설치 rc=0 · 화면 13시나리오 ✓71 ✕0 △0 · BLOCKED 0 · 자식 2432건 중 git 네트워크 명령·네트워크 도구 0 · Orbit 사슬 바깥 연결 0. UDP·진짜 네트워크 끊기는 아니다 | ORB-48 브랜치 묶음(커밋 5a6494c) |
| `uat13-idle.txt` | UAT13 — **진짜 시계 12시간 무활동** 세션 만료: 세션 셋을 같이 로그인 → 아무것도 안 한 세션은 12시간 5분 뒤 401(다시 요청해도 401), 2시간마다 쓴 세션과 11시간 50분 만에 처음 쓴 세션은 200, 그동안 같은 데몬 pid, 새 로그인은 바로 됨 · ✓16 ✕0(12.08시간) | ORB-46 브랜치 묶음(커밋 a393404 — 세션 코드는 main 3ffa8b7 까지 같음) |
| `uat13-kill.txt` | UAT13 — 실제 데몬이 웹 API 로 시작한 검사 도중 데몬 pid 하나만 `taskkill /F` — 검사 명령·자식·detached 손주가 모두 끝남, 다시 up 한 뒤 남은 검사 프로세스 0 · ✓11 ✕0. 임시 검사 폴더·worktree 등록은 남는다 | ORB-48 브랜치 묶음(커밋 5a6494c) |
| `uat17-offline.txt` | UAT17 — ORB-17 폐쇄망 설치 리허설: 묶음 sha256 대조(sha256sum·certutil) → 빈 캐시 `npm install -g --offline` rc=0 → `orbit doctor`(빈 설정·켠 창구·데몬, `--json`) — 비밀 값 없음 · 꺼진 창구는 목록에 없음 · 텔레메트리 없음 · node 바깥 연결 시도 0 · git 네트워크 명령 0 · ✓18 ✕0 | ORB-17 브랜치 묶음(커밋 06bdff3) |
| `uat16-gitlab-probe.txt` | UAT16 — ORB-16 GitLab 기능 확인: 모의 GitLab 4가지 판(v4 16.11 · v3 /version 없음 · v3 8.16 · v4 권한 결손)과 틀린 토큰·닿지 않는 주소에 붙인 트래커를 CLI `orbit tracker probe`·화면 '기능 확인'으로 확인 → 판·버전·기능별 ✓·✕·? 와 이유, 옛 판은 "git 범위 경로만" · 모든 요청 GET · 토큰은 머리로만 · DB·설정 폴더에 토큰 값 0 · 모의 GitLab 을 모두 끈 채 카드 → 적용 → 머지 게이트 → 병합 ✓ · 1회차 발견 둘(v3 트래커 가져오기 오안내·CLI 칸 맞춤)을 고친 묶음으로 2회차 ✓ | ORB-16 브랜치 묶음(커밋 2ef8f9a → 25eb5be) |
| `uat5-hostchange.txt` | UAT5 — ORB-5 바깥 변경(PR·MR) 받기: 가짜 gh(o/n#7 = 이 PC 의 pr7 가지 · #8 = 없는 head)·모의 GitLab(MR !3 = fork)으로 CLI `orbit change add`·화면 '바깥 변경' 받기 → 출처 판(호스트 보고·직접 검사·AI·사람 결정, 미입증 주장·빠졌을 수 있는 것) → 바깥 head 검사는 CLI `--trust-external` 없이 거절·화면 확인 창(취소/믿고 실행) → PR head 를 움직여 다시 읽기(head 바뀜·옛 head 도 바깥 코드) → 호스트에는 GET 만·토큰은 머리로만·DB 에 토큰·본문 0·받기는 알림 0 · ✓40 ✕0(1·2회차 ✕ 는 시나리오 결함) | ORB-5 브랜치 묶음(커밋 bee938e) |
| `uat13-loop.txt` | UAT13 — **이벤트 루프** 지연 전후 — 저장소 5개를 붙인 데몬에 무거운 GET(지금 할 일·카드·머지 게이트)을 계속 보내는 동안 /healthz 왕복 시간. healthz p50: 지금 할 일 13967ms → 2ms · 카드 2476 → 2ms · 머지 게이트 6199 → 2ms | main 과 같은 코드(a393404) · ORB-48 묶음 |
| `uat18-screens.txt` | UAT18 — 매트릭스의 "브라우저 화면으로는 안 봄" 칸(#3·#12·#14·#16·#37·#40)을 Aside 화면으로: 홈 '지금 할 일'의 하트비트 건너뜀 줄 · 하트비트 이유 글 · '모두 멈춤'/'다시 돌리기' 단추 · 기억 2글자 검색 잘림 안내 · 재시작 뒤 로그인 전 화면 · 두뇌 없는 경로의 '미실행'(카드·게이트). 1차 ✓17 ✕0(s18d 수집기 결함은 2차 ✓4 로 다시), 찾은 결함(범위 안내가 바깥 변경에서도 '하트비트'라고 함)은 ORB-8 에서 고쳐 3차 ✓5 ✕0, 콘솔 오류 0 | main b8cf187 묶음 · 3차는 feat/ORB-8 작업 사본 묶음 |
| `uat19-rows.txt` | UAT19 — 매트릭스 #2(CLI 승인 → CLI 정책 고정 → 웹 담당 에이전트를 한 홈에서, 검사·게이트·위임이 고정본으로)·#42(예산 hard 에서 스킬 요약 run 이 BUDGET_HARD 로 막힘, 여유면 통과하고 요약 run 의 비용 줄이 따로). 1차 ✕3 은 시나리오 결함(고쳐 2·3차에서 ✓) · 곁가지로 위임·검사 중 이벤트 루프 막힘 발견(바쁜 PC 에서 잼, 후속 ORB-55) | main b8cf187 묶음 |
| `uat20-loop.txt` | UAT20 — #55 **검사·리뷰·위임 중 이벤트 루프** 전후 — UAT19 탐침을 고치기 전(A)·후(B) 묶음으로 번갈아(A1 B1 A2 B2). healthz 최대: 위임 2068·2327ms → 106·100ms · 리뷰 611·654 → 59·35 · 검사 2315·2855 → 1301·1383(남은 것은 검사 명령 상자 보조 powershell 을 만드는 순간 — CPU 프로파일로 확인). 결과(영수증·리뷰·위임)는 A·B 같음 | A = main b8cf187 묶음 · B = ORB-55 브랜치 묶음 |
| `uat21-main.txt` | UAT21 — #55 머지 뒤 main 배포 묶음으로 **전체 다시**: 화면 20시나리오(npx, Aside) ✓153 ✕0 · auto ✓56 · memskill ✓49 · daemonenv ✓83 · 바깥 변경 ✓42 · 화면 매트릭스 칸 ✓18, 모두 ✕0. 1회차 화면 ✕2 는 시나리오 경쟁 조건(다시 연 화면에서 앞에서 본 글자에 걸림 — 고쳐 같은 홈에서 ✓) | main 0555584 묶음(sha256 0810b2ca…) |

이 PC 에 없는 도구(Docker)·선택 두뇌(Hermes)·실제 메신저 서버·진짜 네트워크 끊기는 돌리지 못했다 — 매트릭스의 "미검증" 칸에 적었다.
