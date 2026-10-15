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

이 PC 에 없는 도구(Docker)·선택 두뇌(Hermes)·실제 메신저 서버·진짜 네트워크 끊기는 돌리지 못했다 — 매트릭스의 "미검증" 칸에 적었다.
