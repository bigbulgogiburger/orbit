# 네 환경 합격 기록 (이슈 #18)

- 작성: 2026-11-08 · 기준: 이 폴더의 UAT5~38 기록(UAT = 실제 빌드를 직접 조작해 재는 인수 시험) · 요약 표: `docs/planning/spec-v0.6.md` §8.1 행 39·44·45
- 요구: `docs/planning/debate/consensus-v0.5.md` 7장·D-015 — GitHub · 구버전 GitLab · git 만 · 폐쇄망 각각 실행 기록 또는 unverified 사유. 접근 못 한 환경은 "미검증"이다.
- 말뜻(§8.1 과 같음): **실제** = 진짜 서버·진짜 git 저장소로 돌림 / **모의** = 이 PC 안에 만든 가짜 서버·가짜 도구로만 돌림 / **미검증** = 돌리지 못했거나 기록이 없음. 모의 결과는 실제 동작의 증거로 쓰지 않는다.
- 따로 적지 않은 증거 파일은 모두 `docs/experiments/uat-v0.6/` 안에 있다. 호스트 이름·프로젝트·계정·토큰은 옮기지 않고 `<gitlab-host>` 같은 자리표시자만 쓴다.

## 1. 한 줄 요약

| 환경 | 실제로 돌린 것 | 모의로만 확인한 것 | 미검증과 이유 | 증거 파일 |
|---|---|---|---|---|
| GitHub | 진짜 GitHub 시험용 비공개 repo 의 이슈 가져오기, PR 2개 읽기·검사·카드·적용 (호스트에는 읽기만) | 가짜 `gh` 로 PR 받기 · AI 리뷰는 전부 가짜 | 호스트에 쓰기(댓글·상태 게시)는 안 해 봄 · Checks 읽기·보호 브랜치 강제는 실행 기록 없음 · 진짜 AI 리뷰로 PR 검토는 안 함 | `uat34-cells.txt` `uat36-cells.txt` `uat38-cells.txt` `uat5-hostchange.txt` |
| 구버전 GitLab | **없음.** 진짜 서버(GitLab 19.1.8, API v4)는 구버전이 아니다 — 현대 서버 읽기만 확인 | 가짜 GitLab 4판(v3·8.11 전 흉내 포함) 기능 확인 · GitLab 을 모두 끈 채 git 범위 경로 완주 | 진짜 8.x·9.x(v3) 서버는 접근이 없어 BLOCKED · 쓰기 권한·열린 MR 은 안 해 봄 | `uat16-gitlab-probe.txt` `uat34-cells.txt` `uat36-cells.txt` `uat37-cells.txt` |
| git 만 | 진짜 git 저장소 + 실제 TTY CLI 로 검사 → 카드 → 적용 → 머지 게이트 → 병합 (호스트 연결 없음) | 두뇌·리뷰는 대부분 fake · AI 리뷰 없는 길은 "미실행"으로 표시 | git 말고 아무 도구도 없는 깨끗한 PC · 공유 bare 저장소의 서버 훅 강제는 실행 기록 없음 | `uat26-main.txt` `uat21-main.txt` `uat16-gitlab-probe.txt` `uat37-cells.txt` |
| 폐쇄망 | **없음.** 진짜 폐쇄망 PC 에서 돌린 기록이 없다 | 네트워크 끊김 흉내 3번(차단기·3겹 관측·설치 리허설) | OS 수준의 진짜 끊기 · 실제 폐쇄망 PC — 사용자가 "나중"(#8)으로 미룸 | `uat10-offline.txt` `uat13-netobs.txt` `uat17-offline.txt` |

사용자 결정 출처: 이슈 #8·#18 댓글(2026-10-17·18) — 네트워크 끊기는 흉내(UAT10·13·17)로 충분하고, 회사 PC·폐쇄망 같은 진짜 환경은 나중에 한다. 구버전 GitLab 은 미룬 것이 아니다. 사용자가 연결해 준 실제 서버가 19.1.8(현대판)이어서 구버전 실서버가 없다. 그래서 미검증이다(`docs/planning/spec-v0.6.md` §8.1 행 44).

## 2. GitHub — 읽기 경로만 실제로 확인

실제
- 진짜 GitHub 시험용 비공개 repo 의 이슈 2개 가져오기, 목록 줄의 출처 칩 (`uat34-cells.txt` 칸 1, `uat36-cells.txt` B3). 로그인은 `gh` 사용. UAT34 에서는 목록 칩이 빠진 결함(✕)이 나왔고, 고친 뒤 UAT36 에서 ✓.
- 진짜 PR 2개의 base·head·tree 를 실제 git 객체에 연결, 신뢰 없음·다른 커밋은 거절, 정확한 head 를 믿은 뒤에만 검사: PR #1 PASS(2/2), PR #2 FAILED(1/2) (`uat34-cells.txt` 칸 2, `uat36-cells.txt` B3).
- 승인 "접수"만 하면 둘 다 HOLD, "적용" 뒤 #1 PASS · #2 HOLD. 호스트의 댓글·라벨·상태·수정 시각은 전후 동일 (같은 파일).
- 금고에 넣은 토큰으로 연결 확인(읽기만)·가져오기 새 2건·출처 칩 (`uat38-cells.txt` B2).

모의
- 가짜 `gh` 로 PR 받기·head 이동 뒤 다시 읽기 (`uat5-hostchange.txt` ✓40). 호스트 응답은 진짜가 아니다.
- UAT34·36 의 AI 리뷰는 모두 가짜이고 실제 두뇌는 부르지 않았다. 승인 적용은 시험용 owner API 동작이며 사람의 실제 내용 검토가 아니다 (`uat34-cells.txt`, `uat36-cells.txt`).

미검증
- 호스트에 결과를 쓰는 경로(댓글·상태 게시): 시험이 읽기 전용이라 시도하지 않았다.
- GitHub Checks 읽기, 보호 브랜치가 게이트를 실제로 강제하는지: 이 폴더 기록에 실행 증거가 없다.
- 호스트 "성공 보고"가 양성인 표본, 실제 두뇌가 PR 을 리뷰하는 흐름: 없다 (`docs/planning/spec-v0.6.md` §8.1 행 45).

## 3. 구버전 GitLab — 모의로만 확인, 실제 구버전 서버는 미검증

실제 (현대 서버이므로 "구버전" 증거가 아니다)
- 진짜 자체 설치 GitLab `<gitlab-host>`: 버전 19.1.8, API v4 (v3 version 요청은 410). 읽기 기능 가능, 쓰기는 안 써 봐서 "모름" (`uat34-cells.txt` 칸 3).
- 기능 확인(probe)·빈 sync·기존 merged MR 읽기 (`uat34-cells.txt` 칸 3·4, `uat36-cells.txt` B5). 서버의 코드는 체크아웃 없이 받아 연결만 했고 신뢰·검사·실행은 하지 않았다.
- 비공개 시험 이슈 1개 → 일감 가져오기 ✓14 ✕0, 재sync 중복 0, 데몬 GET 10·비GET 시도 0, 코드 clone·fetch·실행 0, 이슈 전후 메타데이터 동일 (`uat37-cells.txt` R3).

모의 (이 PC 안의 가짜 GitLab, `uat16-gitlab-probe.txt`)
- 4판: v4 16.11 / v3 + `/version` 없음(8.11 전 흉내) / v3 8.16 / v4 15.4 일부 기능 결손, 틀린 토큰·닿지 않는 주소도 확인.
- `/version` 이 없는 v3 는 "git 범위 경로만"으로 표시되고, 파이프라인 404 와 "8.11 미만일 수 있다" 안내가 나온다. v3 로 확인된 트래커는 서버에 묻지 않고 "가져오기 사용 불가"를 한 번만 알린다.
- 가짜 GitLab 을 모두 끈 채 카드 → 적용 → 머지 게이트 → 병합이 끝난다 (§7). 자동 시험: `test/merge/hostless-gitlab.test.ts`, `test/tracker/gitlab-probe.test.ts`.
- 가짜 GitLab 의 MR(fork)·GET 만 쓰는지 확인: `uat5-hostchange.txt`.

미검증
- 진짜 8.x·9.x(v3) 서버의 실제 응답 — 접근이 없어 BLOCKED (`uat34-cells.txt`, `uat36-cells.txt`, `docs/planning/spec-v0.6.md` §8.1 행 44).
- 쓰기 권한(댓글·커밋 상태), 열린 MR 과 회사 코드 검사, 진짜 파이프라인 읽기, 보호 브랜치 강제: 시도하지 않았다.
- 합의안의 약속은 "8.11 미만은 git 범위 경로만"이다 (`docs/planning/debate/consensus-v0.5.md` 7장). 그 약속은 모의로만 확인됐다.

## 4. git 만 — 실제로 확인 (호스트 없이)

실제
- 진짜 git 시험 저장소 + 실제 TTY 터미널 CLI: 변경 검사 passed(1/1) → 비대화형(파이프) 승인·병합은 거절(종료 2, 카드 OPEN 유지) → TTY 에서 카드 답·적용 → 사람 검토 기록 → 머지 게이트 PASS → 병합 ✓10 ✕0, git 의 두 부모·결과 tree 확인 (`uat26-main.txt` §9 B).
- 호스트 API 가 하나도 없는 상태에서 화면 s1b·s2·s13a·s13b 로 같은 흐름 완주, 모의 GitLab 기록 증가 0 (`uat16-gitlab-probe.txt` §7). 자동 시험: `test/merge/hostless-gitlab.test.ts`.
- main 배포 묶음 전체 재실행: 화면 20시나리오 ✓153 · auto ✓56 · memskill ✓49 · daemonenv ✓83, 최종 ✕0 (`uat26-main.txt`). UAT21 1회차의 화면 ✕2 는 시나리오 경쟁 조건이어서 고쳐 같은 홈에서 ✓ (`uat21-main.txt`, 요약은 `README.md`).
- 실제 Codex 위임 1·리뷰 1 이 시험 저장소에서 돌았다 — 호스트 연결 여부는 그 기록에 따로 적히지 않았다 (`uat37-cells.txt` R1).

모의
- 위임·리뷰 두뇌는 대부분 fake 이고, UAT26 B 에는 실제 모델 호출이 없다. 에이전트 CLI 가 없으면 AI 리뷰를 "미실행: 에이전트 CLI 를 찾지 못함"으로 표시하고 사람 검토로 이어진다 (`uat26-main.txt` §9).
- Herdr 가 입력을 흉내 낸 자동 UAT 이며 별도의 실제 사용자 검토를 뜻하지 않는다 (같은 파일).

미검증
- git·Node 외에 gh·claude·codex 같은 도구가 전혀 없는 깨끗한 PC: 시험 PC 에는 다른 도구가 깔려 있었다 (`uat17-offline.txt` 의 doctor 에 claude 가 보임).
- 공유 bare 저장소의 서버 측 훅(pre-receive 등) 강제: 설계 목표만 있고 이 폴더 기록·시험에 실행 증거가 없다 (`docs/planning/debate/consensus-v0.5.md` 7장).

## 5. 폐쇄망 — 흉내로만 확인, 진짜 폐쇄망은 미검증

모의 (진짜 네트워크 끊기가 아니다)
- UAT10: 빈 npm 캐시 + 오프라인으로 설치·실행 rc=0 → `up` → 화면 13시나리오(검사·카드·머지 게이트·병합) UAT_FAIL=0. node 프로세스 68개에 끼운 차단기에 바깥 연결 시도 0 (`uat10-offline.txt`, `uat10-netlog.txt`).
- UAT13: 같은 흐름을 3겹으로 관측 — 차단기 BLOCKED 0, node 가 띄운 자식 2432건 중 git 네트워크 명령·네트워크 도구 0, 모든 프로세스 TCP 훑기에서 Orbit 사슬의 바깥 연결 0, 화면 ✓71 ✕0 (`uat13-netobs.txt`).
- UAT17: 묶음 sha256 대조 → 빈 캐시 `npm install -g --offline` rc=0 → `orbit doctor`(비밀 값 없음·텔레메트리 없음) → up·down ✓18 ✕0 (`uat17-offline.txt`).
- 자동 시험: `test/build/egress.test.ts`, `test/doctor/doctor.test.ts`.

미검증
- OS 수준의 진짜 끊기: node 가 아닌 자식(git 등)은 막지 못하고 인자·TCP 로 관측만 했다. UDP 와 훑기 사이의 아주 짧은 연결은 못 본다 (`uat13-netobs.txt` 머리말, `docs/planning/spec-v0.6.md` §8.1 행 39).
- 실제 폐쇄망 PC 에서의 설치·실행: 사용자가 "나중"(#8)으로 미뤘다. UAT10·13 의 AI 리뷰·위임은 fake 였다 (`uat13-netobs.txt` 머리말, `docs/planning/spec-v0.6.md` §8.1 행 39).
- 외부 두뇌가 끊김으로 실패해 HOLD → 사람 검토로 가는 UAT: 자동 시험만 있다 (`docs/planning/spec-v0.6.md` §8.1 행 39).

## 6. 발표 규칙

미검증 환경은 지원 완료로 발표하지 않는다. 지금 쓸 수 있는 문장과 쓰면 안 되는 문장은 아래와 같다.

쓸 수 있다
- "git 만(호스트 없이): 실제 git 저장소에서 검사 → 카드 → 머지 게이트 → 병합까지 확인했다."
- "GitHub: PR·이슈를 읽어 오는 경로를 실제 GitHub 에서 확인했다(읽기 전용)."
- "GitLab: 현대 자체 설치 서버(19.1.8, API v4)의 읽기 경로를 실제로 확인했다. 구버전(8.11 미만·v3)은 모의로만 확인했고 실제 서버는 미검증이다."
- "폐쇄망: 네트워크 끊김을 흉내 낸 환경에서 설치·실행·핵심 흐름 완주를 확인했다. 실제 폐쇄망 PC 는 미검증이다."

쓰면 안 된다
- "네 환경 모두 지원/검증 완료" · "구버전 GitLab 지원" · "폐쇄망 검증 완료"
- "GitHub·GitLab 에 결과를 게시한다" · "보호 브랜치를 강제한다" (쓰기·강제 경로는 시도하지 않았다)
- 모의 결과(UAT10·13·16·17)를 실제 서버·실제 폐쇄망의 증거로 인용하는 것

## 7. 다음에 할 것

| 칸 | 미검증 → 검증으로 바꾸는 조건 |
|---|---|
| 구버전 GitLab | 8.x~9.x 자체 설치 서버에 읽기 전용 접근을 확보한다 → `orbit tracker probe` 로 판·버전·기능별 결과 기록 → 그 서버에서 git 범위 흐름 완주. 결과는 `uat16-gitlab-probe.txt` 와 같은 모양의 새 UAT 파일로 남긴다. 접근이 안 되면 미검증으로 둔다. |
| 폐쇄망 | 진짜 폐쇄망 또는 OS 수준으로 네트워크를 끊은 PC(#8)에서 `uat17-offline.txt` 흐름(sha256 대조 → offline 설치 → doctor → up → 검사·카드·머지 게이트)을 다시 돌린다. 외부 두뇌 실패 → HOLD → 사람 검토도 함께 본다. |
| GitHub | 별도 시험 repo 에서 쓰기 투영(댓글·상태)·Checks 읽기·보호 브랜치 강제를 확인하고, 실제 두뇌가 PR head 를 리뷰하게 한다. 필요 없으면 "읽기 전용 지원"으로만 발표한다. |
| git 만 | git·Node 만 깔린 깨끗한 PC 에서 `uat26-main.txt` §9 B 흐름을 다시 돌린다. 서버 훅 강제는 관리자 권한이 분리된 공유 저장소가 있을 때만 확인한다. |
