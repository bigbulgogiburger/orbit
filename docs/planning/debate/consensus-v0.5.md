# 합의안 v0.5 — 호스트·네트워크 독립 MVP

- 날짜: 2026-09-30
- 상태: **초안(사용자 승인 전)**. 승인 전에는 decisions.md·이슈를 고치지 않는다. R3 대조([d6-r3-claude.md](d6-r3-claude.md) → [d6-r3-codex.json](d6-r3-codex.json))의 blocker 5건·nice-to-have 4건을 반영했다.
- 근거: 6차 토론 R1 [d6-r1-claude.md](d6-r1-claude.md) → [d6-r1-codex.json](d6-r1-codex.json), R2 [d6-r2-claude.md](d6-r2-claude.md) → [d6-r2-codex.json](d6-r2-codex.json), 0a-1 결과 [results.md](../../experiments/0a-1/results.md)
- 표 3개(환경·결정·이슈·GitHub 전제)는 R1·R2 JSON 에서 그대로 생성했다. R2 가 "R1 그대로"라고 한 항목은 R1 문장을 넣고 출처를 R1 로 적었다.

## 1. 왜 바꾸나

0a-1 결과(PRTruth 5/7, Checks만 4/7) 보고 뒤 사용자가 짚었다.
- "GitHub 의존적인 거 아니냐. git 만 쓸 수도 있고 수리엔은 낮은 버전의 GitLab 을 쓴다." "폐쇄망에서는 어떡하니?"
- **MVP 는 GitHub · 구버전 GitLab · git 만 · 폐쇄망 네 환경 모두에서 돌아야 한다. 중계·텔레그램은 나중, MVP 부터 채운다.**
- MVP 결정 화면은 **로컬 웹 GUI + CLI**, **에이전트 작업 맡기기도 MVP**.
- "제일 중요한 건 (GitLab 에서) AI PR 을 못 쓴다는 것. PR 검토를 외부(GitHub Action)에 맡기면 GitHub 이 무조건 있어야 한다는 전제가 되고, 프로토타입이 그 전제로 나오면 문제다."
- "혼자 해도 PR 은 돌리고, 머지하려면 리뷰 게이트를 필수로 돌려야 한다. 이건 caseworker 의존이지 CI 의존이 아니다."

0a-1 도 같은 방향을 가리킨다: E1(전부 skip)·E2(가려진 실패)는 호스트의 초록 불만 읽는 도구로는 원리상 못 잡는다. 러너가 직접 실행하고 보고를 읽어야 잡힌다.

## 2. 원칙

1. **기본 흐름은 호스트 없이 끝난다.** git 만 있는 한 대의 PC 에서 변경 → 검사 → AI 리뷰(가능할 때) → 결정 → 만료 → 머지 게이트가 완주한다. GitHub·GitLab·LAN 은 선택 확장이다.
2. **결정과 증거는 git 객체에 묶는다.** 기본 키는 repository identity + base/head commit + head tree. PR/MR 번호·호스트 CI·코멘트 ID 는 어댑터의 선택 필드다.
3. **증거 세 가지를 섞지 않는다.**
   - 로컬 검사 기록: 러너가 깨끗한 checkout 의 확정 tree 에서 직접 실행한 명령·도구 버전·종료 코드·원본 보고 해시·테스트 실행/통과/실패/건너뜀 수. **자기 신고**다(같은 사용자 권한으로 바꿀 수 있고, flaky 테스트 재현성은 보장하지 않는다).
   - 로컬 AI 리뷰 제안: 에이전트 CLI 의 읽기 전용 리뷰. **비결정론적 제안**이다. "지적 없음"은 PASS 가 아니다.
   - 사람 결정: 접수와 적용을 따로 기록한다.
   - (선택) 호스트 CI 결과: 어댑터가 읽어 온 외부 근거.
4. **테스트 성공은 종료 코드 0 으로 선언하지 않는다.** 필수 보고(TAP·JUnit XML) 파싱 성공, 정책 최소 실행 수, 실패·건너뜀 허용치를 함께 본다. 정책은 검사 대상 head 가 아니라 보호된 base 또는 사용자가 고정한 정책에서 읽는다. 정책이 바뀌면 재승인을 요구하고 기존 검사·결정을 만료한다. 확정 tree 밖의 미커밋·미추적 파일이 실행에 섞이면 그 tree 의 검사 기록을 발행하지 않는다.
5. **기본 흐름과 설치는 외부 네트워크를 요구하지 않는다.** 배포물은 공개 npm·github.com·CDN 없이 설치되고 원격 텔레메트리가 없다. 호스트 어댑터·에이전트의 허용된 통신(외부 모델·사내 프록시 등)은 선택이며, 실행 전에 전송 대상을 진단·고지한다.
6. **GitHub Action·GitHub App·호스트 AI 기능은 필수 경로 어디에도 없다.**

## 3. MVP 세로 흐름

```
작업 설명 + git 범위(로컬 웹 또는 CLI)
  → (선택) 에이전트 CLI 위임: 별도 worktree 에서 편집 → 사용자가 변경 확인 → 후보 commit/tree 고정
  → 러너 검사: 깨끗한 checkout, 고정 정책, TAP/JUnit 파싱, 건너뜀·가려진 실패 탐지
  → 로컬 AI 리뷰(읽기 전용, 가능할 때 / 없으면 "미실행")
  → 결정 카드(로컬 웹·CLI): 해야 할 행동 → 대상 tree·최신성 → 실패·미실행 → AI 지적 → 확인 범위 → 결정 효력
  → 사람 답 접수 → (tree·정책 바뀌면 만료) → 재검증 뒤 적용
  → 머지 게이트(4장)
```

에이전트·모델이 없으면(폐쇄망 등) 사람이 만든 base/head 로 같은 흐름을 완주하고 AI 리뷰는 "미실행: 사용 가능한 에이전트 없음"으로 표시한다.

## 4. 머지 게이트 — CI 가 아니라 로컬 하네스 (사용자 지시, R3 에서 강제 범위 정정)

사용자 지시: "혼자 해도 PR 은 돌리고, 머지하려면 리뷰 게이트를 필수로 돌려야 한다. 이건 caseworker 의존이지 CI 의존이 아니다."

- **머지 명령**: 사람이 명시적으로 부르는 Orbit 머지 명령이 병합을 수행한다. 자동 머지는 MVP 밖이다(D-012 를 이에 맞춘다).
- **통과 조건**(명령 직전에 목표 ref 의 예상 OID·base/head commit·tree·diff·정책 fingerprint·기록 버전을 재조회해 모두 최신일 때만):
  1. 필수 검사 통과(보고 파싱 성공, 최소 실행 수, 실패·건너뜀 허용치).
  2. 성공한 AI 리뷰, 또는 형식이 정해진 사람 검토 기록(아래). AI 리뷰 실패·중단은 성공으로 세지 않는다.
  3. 필수 지적의 해결 또는 수용 사유.
  4. 사람의 명시적 승인 결정 접수. 거절 결정·오래된 기록·미해결 필수 검사는 사람 검토가 있어도 통과시키지 않는다.
- **AI 리뷰 미실행일 때의 사람 검토 기록**: 검토자(1인 self-review 허용, 그렇게 표시), 시각, repository/base/head/tree·검토 diff·정책 버전, 확인한 범위·검사 영수증 ID, 발견 사항과 해결/수용 사유, 명시적 승인 또는 거절.
- **재판정**: fast-forward·충돌 해결 커밋·base 이동·squash/rebase 등 결과 tree 가 달라지는 경로는 다시 판정하고 기존 승인을 재사용하지 않는다.
- **환경별 "머지"와 강제 지점**

  | 환경 | 머지란 | 강제 | 신뢰 표시 |
  |---|---|---|---|
  | git 만 한 PC · 폐쇄망 단독 저장소 | 검토 대상 head 를 로컬 목표 브랜치에 병합·fast-forward 하는 순간. PR 대신 base/head 와 검토 기록을 가진 **로컬 review request** 를 둔다 | Orbit 머지 명령이 fail-closed 로 판정. 직접 `git merge`·ref 갱신은 같은 사용자가 우회할 수 있다. 로컬 훅(pre-merge-commit·pre-push 등)은 설치된 경로의 보조 차단 | 도구 경로에서 차단 · 자기 신고 · 우회 가능 |
  | 공유 bare repo(사내·폐쇄망 포함) | 공유 저장소의 목표 ref 가 push 로 갱신되는 순간. 로컬 병합과 공유 통합을 별도 사건으로 기록 | 개발자와 다른 관리자 권한으로 운영하는 저장소의 서버 측 pre-receive/update 훅이 보호 ref 의 old/new OID·검토 기록·검사·승인을 검증해 거부 | 보호 ref 갱신 강제 · 로컬 검사 내용은 여전히 자기 신고 |
  | GitHub · 버전 확인된 GitLab | PR/MR 병합 또는 보호 브랜치 ref 갱신 | 보호 브랜치에 Orbit 게이트 결과·승인 조건을 연결하고 직접 push 를 막는다(CI 가 만들 필요는 없음). 실제 강제 여부는 1a 에서 확인 | 호스트가 강제하면 보호 ref 강제, 아니면 로컬 게이트 수준 |

- R1 의 "hook 은 강제 게이트로 삼지 않는다"와 양립한다: 필수 판정은 머지 명령이 하고, 훅은 보조다. 보호가 없는 팀 저장소를 "강제됨"으로 표시하지 않는다.
- caseworker 의 게이트 신선도(git 트리 id)·리뷰 기록·훅 판정을 제품으로 옮긴 구조다.

## 5. 에이전트 위임 (R2)

- 입력: 사용자가 로컬 웹·CLI 에서 승인한 저장소·작업 설명·base commit·허용 파일/행동·에이전트 CLI. GitHub Issue·PR URL 은 선택 참조다. 외부 텍스트는 명령이 아니다.
- 실행: doctor 로 CLI·버전·인증·네트워크 요구를 확인하고 감독 세션으로 시작한다. 명령은 어댑터가 고정하고 웹 요청·이슈 텍스트로 셸 명령을 조립하지 않는다. stdout/stderr·종료 코드·시간 제한·중단 이유를 기록하고 중단 시 자식 프로세스까지 끝낸다.
- 격리: worktree 는 체크아웃 분리일 뿐 보안 샌드박스가 아니다. 격리가 확인되지 않으면 무인 실행을 금지한다. 외부 MR/PR 코드는 격리·명시적 신뢰 없이 로컬에서 돌리지 않는다.
- 리뷰 에이전트는 고정 diff 에 대한 읽기 전용 작업이다. 파일 수정·push·코멘트·결정 적용 권한이 없다.
- AI 리뷰 기록: CLI·모델 식별자, 입력 diff·지침 해시, 실행 시각·오류/중단 상태. base/head/tree·diff·지침이 바뀌면 지적과 "지적 없음" 모두 오래됨.

## 6. 로컬 웹 GUI + CLI (R2)

- 러너가 번들 정적 자산으로 루프백(127.0.0.1/::1)에만 띄운다. 외부 CDN·글꼴·분석 요청 없음, CSP 로 제한.
- 실제 수신 주소가 루프백인지 검사한다. Host 는 허용한 루프백 이름/IP·포트로 제한해 DNS rebinding 을 막는다.
- 매 실행 고엔트로피 일회성 페어링 비밀을 CLI 또는 OS 보호 채널로 전달해 세션으로 교환한다. 장기 토큰을 URL·로그·정적 파일에 두지 않는다. 세션 쿠키는 HttpOnly·SameSite=Strict, 만료·로그아웃이 있다.
- 상태 변경은 비안전 메서드로만 받고 Origin/Host 와 CSRF 토큰을 검증한다. CORS 는 열지 않고, WebSocket 을 쓰면 Origin 을 검증한다.
- 로그·AI 출력·diff 는 HTML 로 해석하지 않는다.
- 웹은 작업 시작·중단, 후보 검사·리뷰 요청, 결정 입력만 한다. 임의 셸·임의 경로 실행 API 는 없다.
- 웹과 CLI 는 같은 로컬 상태기계·같은 ID·버전을 쓴다. 답 접수는 대상 OID·정책 fingerprint·결정 버전을 원자적으로 비교한 뒤 한 이벤트로 기록하고, 적용은 최신성 재조회 뒤 별도 이벤트다. 동시 답은 한 건만 접수하고 다른 쪽에 "이미 처리됨/오래됨".
- 결정 기록은 JSON 으로 내보내고 가져올 수 있다. 가져올 때 중복·버전 충돌은 원자적으로 거부한다.
- 한계: 같은 OS 사용자 권한의 악성 프로세스·브라우저 확장까지 막는다고 주장하지 않는다.

## 7. 환경별 성립표 (R1, R3 정정)

**설계 목표다.** 실제 버전·권한·오프라인 설치는 unverified 이며 1a·1b 에서 실증한다. 결정 화면 행은 R2 에 따라 로컬 웹 GUI + CLI 로 고쳤다.

| 기능 | GitHub | 구버전 GitLab | git만 | 폐쇄망 |
|---|---|---|---|---|
| 변경 단위 찾기 | ok | partial — MR API는 GitLab 8.11 문서에서 확인(v3); 9.0 이상 v4 경로. 최초 도입 버전 unverified; MR이 없으면 git 범위 사용 | ok | ok |
| 러너 실행 기록·테스트 보고 | ok | ok — GitLab 버전과 무관 | ok | ok |
| 호스트 CI 결과 읽기: GitHub Checks·GitLab pipelines | partial | partial — project pipelines API는 GitLab 8.11 이상(v3)에서 도입, 9.0 이상 v4; CI가 없거나 권한이 없으면 미검증 | no | partial |
| GitLab commit status 읽기·선택적 게시 | partial | partial — commit status API는 GitLab 8.1 이상(v3)에서 도입, 9.0 이상 v4; 인스턴스 권한·필드 확인 필요 | no | partial |
| 결정 화면: 로컬 웹 GUI + CLI | ok | ok — GitLab 버전과 무관 | ok | ok |
| 결정 기록·중복 거부·만료 | ok | ok — GitLab 버전과 무관 | ok | ok |
| 호스트 카드 투영: GitHub comment·GitLab MR note | partial | partial — MR notes API는 GitLab 8.11 문서에서 확인(v3), 9.0 이상 v4; 최초 도입 버전 unverified | no | partial |
| 로컬 결과 투영: CLI 종료 코드·JSON 내보내기/가져오기 | ok | ok — GitLab 버전과 무관 | ok | ok |
| 오프라인 설치·진단 | ok | ok — GitLab 버전과 무관 | ok | ok |

구버전 GitLab: commit status API 8.1+, pipelines API 8.11+(v3), v4 경로 9.0+. MR·notes 는 8.11 문서에 있으나 최초 도입 버전 unverified. **8.11 미만은 git 범위 경로만 약속한다.** 실제 버전은 1a 의 capability probe(`/version`)로 확인한다.

## 8. 슬라이스

| 슬라이스 | 목표 | 종료 조건 |
|---|---|---|
| 0a-1 (ORB-2) | 결과 기록 후 닫기 | PRTruth 5/7·Checks 4/7, GitHub 한정, D-014 분기 불성립 기록. E1·E2·E4 최소 재현 자료를 후속 기준으로 보존. 0a-1 의 Action 구조는 역사적 시험 도구로 표시하고 프로토타입에 복제하지 않는다 |
| 0a-2 로컬 세로 흐름 | 호스트 없이 웹+CLI·감독 위임·로컬 AI 리뷰·직접 검사·결정 만료·**머지 게이트** | 인터넷 차단 git repo 에서 사람 변경을 고정 tree 로 검사하고, 사용 가능한 에이전트가 있으면 에이전트 변경·AI 리뷰도 1건씩(없으면 "미실행" 사유와 사람 검토 경로로 충족). E1·E2·정상 대조군, AI 지적/무지적/미실행, tree 교체·중복 답, 웹 CSRF/Host/비인증 거부, 오래된·거절된 기록으로 머지 시도 거부, 결과 tree 가 바뀌는 병합 경로의 재판정을 재현 |
| 1a 호스트 어댑터 | 같은 흐름에 GitHub PR·실제 버전 확인된 자체 설치 GitLab MR 의 읽기·선택 투영 | 두 호스트에서 검사 ref·권한·API 버전·결손 기록, Action·호스트 AI 없이 입력→검사·리뷰(가능할 때)→결정→만료, 보호 브랜치가 게이트를 실제로 강제하는지 기록. 구버전 GitLab 접근이 없으면 unverified |
| 1b 첫 공개 후보 | 네 환경 오프라인 설치·에이전트 유무·검토 효용 실증 | 네 환경 각각 실제 실행, 외부 요청 없는 설치 기록, 기존 도구 대비 오판·검토 시간 비교. 미검증 지원은 발표하지 않음 |

## 9. MVP 범위 (R2)

- **넣는다**: git 객체 중심 계약 · 직접 검사와 TAP/JUnit 실행 수·가려진 실패 탐지 · 정책 고정 · 결정 접수/적용/만료 · 결정 기록 JSON 내보내기·가져오기(중복·충돌 원자적 거부) · 로컬 웹 GUI + CLI · 감독 에이전트 위임 · 읽기 전용 로컬 AI 리뷰 · 에이전트 없는 대체 경로 · 머지 게이트(4장) · GitHub·구버전 GitLab 읽기 어댑터(선택 투영) · 오프라인 배포물·doctor · 네 환경 시연.
- **뺀다**: GitHub Action·App·PRTruth·호스트 AI 에 기대는 필수 판정 · AI "지적 없음"을 PASS·승인으로 · AI 출력 자동 실행·게시 · 격리 없는 무인 실행 · 외부 PR/MR 코드 자동 실행 · 자동 push·머지·배포.
- **나중**: Cloudflare 중계·텔레그램·폰·원격 접근·LAN 팀 서비스·암호화 동기화 · GitHub App 자동 발행·범용 Action·PRTruth 선택 연결·상류 기여 · 무인 에이전트 · 자동 이슈 수집 · 배포·롤백 · 화면 증거 · 위키·개인 기억 · 자동 착수 조절.

## 10. 결정 변경 (R1 + R2)

| 결정 | 변경 | 새 문장(초안) | 출처 |
|---|---|---|---|
| D-001 | modify | 설계 기준은 독립 개발자와 소규모 팀이다. 첫 검증은 단일 설치·단일 결정 작성자로 좁히되 GitHub 계정을 전제하지 않는다. | R1 |
| D-002 | modify | 확인 범위와 빈틈이 붙은 결정은 로컬 웹·CLI의 한 행동 목록에 나온다. AI 리뷰는 선택 근거이며 사람의 결정을 대신하지 않는다. | R2 |
| D-003 | replace | MVP는 사용자 PC 러너가 localhost에 띄우는 번들 웹 GUI와 CLI다. 두 화면 모두 인터넷 없이 동작한다. LAN·클라우드 중계는 후속이다. | R2 |
| D-004 | modify | 첫 결정 창구는 로컬 웹 GUI와 CLI 두 가지다. 메신저·폰·푸시는 MVP 검증 뒤로 미룬다. | R2 |
| D-005 | modify | MVP 러너는 사용자가 선택한 기존 에이전트 CLI에 로컬 작업을 맡기고 결과를 확정 git tree로 받아 검사·결정 흐름에 넣는다. 에이전트가 없으면 사람 변경으로 같은 흐름을 완주한다. | R2 |
| D-006 | modify | 러너는 head가 바꾸지 못하는 정책으로 확정 git tree를 검사하고 명령·도구 버전·종료 코드·TAP/JUnit XML 테스트 수를 기록한다. 보고 부재·실행 0건·가려진 실패는 통과로 표시하지 않는다. | R1 |
| D-007 | modify | 업무 원본은 기존 트래커가 있으면 거기에 두고, 없으면 사용자가 로컬에서 지정한 git 범위다. GitHub 이슈 라벨·폰 위임은 MVP 시작 조건이 아니다; 외부 텍스트는 실행 명령이 아니다. | R1 |
| D-008 | modify | MVP 웹·CLI·결정 기록은 로컬에 둔다. 에이전트 CLI가 코드/프롬프트를 외부 모델 또는 사내 프록시에 보낼 수 있음을 실행 전에 밝히고 전송 대상·허용 여부를 진단한다. 원격 중계 암호화는 후속이다. | R2 |
| D-009 | modify | 위임은 별도 worktree와 감독 실행으로 시작한다. worktree는 보안 샌드박스가 아니므로 자격 증명·네트워크 접근을 별도 통제하고 무인 권한은 격리 검증 뒤에 연다. 리뷰 에이전트는 읽기 전용이며 push/게시/승인은 못 한다. | R2 |
| D-010 | modify | 애매한 작업의 방향 질문은 같은 로컬 결정 계약으로 제시한다. 폰 전달과 답 없는 자동 진행은 후속이다. | R1 |
| D-011 | modify | MVP 기억은 로컬 결정 이벤트와 현재 유효한 결정 조회까지만 둔다. 위키·기기 간 암호화 동기화는 후속이다. | R1 |
| D-012 | modify | MVP 는 자동 머지·배포를 하지 않는다. 머지는 사람이 명시적으로 부르는 Orbit 머지 명령으로 하며, 명령 직전 로컬 게이트(4장: 필수 검사 통과·성공한 AI 리뷰 또는 형식을 갖춘 사람 검토·지적 처리·명시적 승인, 모두 같은 tree·정책에서 최신)를 fail-closed 로 통과해야 한다. 호스트가 있으면 보호 브랜치로 추가 강제하고 머지·CI 를 선택 관측한다. 배포 실행은 별도 단계에서 revision 확인 계약과 함께 검증한다. | R1+R3 |
| D-013 | modify | 오픈소스·무료 원칙은 유지한다. 외부 호스팅판과 그 운영비 약속은 중계 기능을 만들 때 다시 정한다. MVP 배포물은 오프라인 설치 가능해야 한다. | R1 |
| D-014 | modify | PRTruth의 0a-1 Action 시험은 채택 근거가 아니다. MVP 리뷰는 러너가 현지 에이전트 CLI로 수행하는 선택적 제안이며, 검사 성공이나 승인으로 승격하지 않는다. PRTruth는 GitHub 선택 어댑터 후보로만 남긴다. | R2 |
| D-015 | replace | GitHub 한 곳 도그푸딩은 개발 순서일 뿐 합격 기준이 아니다. 공개 전 GitHub·실제 구버전 자체 설치 GitLab·git만·폐쇄망에서 핵심 흐름을 각각 실행한다; 접근 못 한 환경은 unverified다. | R1 |
| D-016 | replace | MVP의 첫 창구는 로컬 웹 GUI와 CLI다. 웹 정적 자산은 배포물에 포함하고 루프백에서만 서비스한다. 텔레그램은 후속이다. | R2 |
| D-017 | replace | 0a-2에서 로컬 웹+CLI·감독 위임·읽기 전용 AI 리뷰·직접 검사·결정을 완주하고, 1a에서 GitHub/구버전 GitLab을 어댑터로, 1b에서 네 환경·에이전트 유무·오프라인 설치를 실증한다. GitHub Action은 필수 경로가 아니다. | R2 |
| D-018 | modify | 영수증은 직접 관측한 로컬 검사와 비결정론적 AI 리뷰를 서로 다른 출처·신뢰로 기록한다. 리뷰 입력·지적은 base/head/tree·diff·지침 fingerprint에 묶고 변경 시 오래됨 처리한다. '지적 없음'은 PASS가 아니다. | R2 |
| D-019 | modify | MVP는 로컬 행동 목록에 프로젝트별 대기 건수와 호출 수만 표시한다. 묶음 알림과 자동 착수 조절은 실제 검토 대기 데이터 뒤에 판단한다. | R1 |
| D-020 | modify | 결정의 효력은 호스트 PR 번호가 아니라 repository identity·base/head commit·head tree·정책 fingerprint·결정 버전에 묶는다. 대상 변화 시 만료하며 답 접수와 실제 적용은 별도 이벤트다. | R1 |
| D-021 | modify | 0a-2는 Action 없이 E1·E2·정상 대조군과 AI 리뷰의 지적/무지적/미실행을 로컬에서 반증한다. 1a는 기존 도구 대비 사람의 오판·검토 시간을 재고 AI 리뷰가 결정을 대체하지 않는지 확인한다. | R2 |
| D-022 | modify | 상태를 색뿐 아니라 글자·기호로 표시한다. 로컬 웹과 CLI 에 같은 의미를 적용한다. | R2 |
| D-023 | keep | 첫 공개 전 이름 재검토 원칙을 유지한다. | R1 |

(D-012 는 4장 머지 게이트와 R3 정합화에 따라 위 문장으로 고쳤다.)

## 11. 이슈 변경 (R1 + R2)

| 이슈 | 조치 | 제목 | 출처 |
|---|---|---|---|
| ORB-3 | modify | [0a-2] 에이전트·사람 변경의 고정 tree 로컬 검사와 E1/E2 영수증 | R2 |
| ORB-4 | close | [후속] GitHub commit status 자기 신고 게시 — MVP 필수 경로에서 제외 | R1 |
| ORB-5 | modify | [1a] git 범위·GitHub PR·구버전 GitLab MR 입력과 로컬 리뷰/검사 출처 구별 | R2 |
| ORB-6 | modify | [0a-2] 로컬 웹+CLI 결정 카드·중복 거부·tree 만료·접수/적용 | R2 |
| ORB-7 | modify | [1a] GitHub와 구버전 GitLab에서 Action 없이 로컬 AI 리뷰·검사·결정 검증 | R2 |
| ORB-8 | modify | [1b] 네 환경 로컬 웹+CLI·에이전트 유무·오프라인 설치/효용 판정 | R2 |
| ORB-9 | modify | [0a] 로컬 웹·에이전트 모델/프록시·호스트 투영 데이터 경계표 | R2 |
| ORB-10 | modify | [0a-2] git만·인터넷 차단 웹+CLI·위임/대체·AI 리뷰·E1/E2 통합 판정 | R2 |
| ORB-11 | modify | [0a-2] git 객체 중심 계약에 실행 기록·AI 리뷰·결정 출처/만료 분리 | R2 |
| new | new | [0a-2] 감독 에이전트 위임·worktree 후보 고정·중단/권한 계약 | R2 |
| new | new | [0a-2] 읽기 전용 로컬 AI 리뷰 지적·무지적·미실행/오래됨 계약 | R2 |
| new | new | [0a-2] 번들 localhost 웹과 세션 인증·CSRF/Host 거부 시험 | R2 |
| new | new | [1a] GitLab 버전 감지·v3/v4 MR/status/pipelines/notes capability probe | R1 |
| new | new | [1b] 외부 인터넷 없는 배포물 설치·doctor·무텔레메트리 검증 | R1 |
| new | new | [1b] 실제 구버전 자체 설치 GitLab 접근 확보와 네 환경 합격 기록 | R1 |

추가(4장): 신설 "[0a-2] 로컬 머지 게이트 — review request·같은 tree 의 검사·리뷰·결정 신선도 판정·Orbit 머지 명령 fail-closed·재판정, 훅은 보조, 공유 bare repo 서버 측 훅 예제". ORB-2 는 결과 기록 후 닫는다.

## 12. GitHub 전제 제거 (R2)

| GitHub 전제 | 위치 | 조치 | 이유 |
|---|---|---|---|
| 0a-1 PRTruth를 GitHub Action에서 실행한 방식 | docs/experiments/0a-1/results.md 및 ORB-2 | keep | 7건 시험의 역사적 재현 자료로만 보존한다. 이 구조를 프로토타입의 실행·리뷰 계약으로 복제하지 않는다. |
| PRTruth의 GitHub Issues·PR·check-runs 의존 | decisions.md D-014·D-018, ORB-5·ORB-10 | adapter | GitHub에서만 선택적으로 쓰는 주장 탐지 근거다. 로컬 AI 리뷰·검사·결정에는 필요하지 않다. |
| 로컬 영수증의 GitHub commit status 게시 | consensus-v0.4.md 4장 0a-2, ORB-4 | remove | git만·폐쇄망에는 status가 없고 status 자체는 자기 신고다. 기본 결과는 로컬 웹·CLI·JSON이고 status 투영은 후속 어댑터다. |
| PR URL만 받는 검토 입력 | consensus-v0.4.md 3·4장, ORB-5 | remove | 기본 입력은 repository + base/head git commit이다. PR/MR URL은 호스트 어댑터의 선택 입력이다. |
| GitHub PR 코멘트·리액션을 결정 원본으로 사용 | decisions.md D-020, ORB-6 | adapter | 로컬 결정 이벤트가 원본이다. GitHub 댓글·리액션은 권한을 검증한 입력/투영 후보이며 MVP의 웹·CLI 답변을 대신하지 않는다. |
| 영수증 GitHub Action 재검사 | decisions.md D-014·D-017, ORB-8 | remove | 로컬 검사·보고 파싱과 로컬 리뷰가 필수 경로다. Action은 GitHub 선택 배포 방식으로만 나중에 검토한다. |
| 러너 전용 GitHub App 신원·자동 PR 게시 | decisions.md D-009, ORB-7·ORB-8 | remove | MVP는 로컬 감독 편집·검사·결정이며 자동 게시를 요구하지 않는다. 호스트별 신원은 후속 어댑터다. |
| GitHub Issue 라벨/배정으로만 작업 시작 | decisions.md D-007·D-017, ORB-7 | remove | 사용자가 로컬 웹·CLI에서 작업 설명과 git 범위를 명시해 위임한다. 외부 이슈는 비신뢰 참고 자료다. |
| GitHub 모바일 PR 카드와 Telegram을 첫 결정 화면으로 사용 | consensus-v0.4.md 4·8장, decisions.md D-004·D-016, ORB-6·ORB-7 | remove | MVP의 결정 화면은 번들된 localhost 웹+CLI다. 호스트 댓글·메신저는 선택 투영/후속이다. |
| portf·starter의 GitHub 전용 1a/1b 도그푸딩 | decisions.md D-015·D-017, ORB-7·ORB-8 | adapter | 개발 표본으로 유지할 수 있으나 네 환경 합격을 대체하지 않는다. GitLab·git만·폐쇄망 실측이 별도로 필요하다. |
| GitHub Actions 머지 후 관측/배포 트리거 | decisions.md D-012, ORB-8 | adapter | GitHub 프로젝트의 선택적 관측이며 공통 결정/검사 흐름이나 MVP 배포 실행의 전제가 아니다. |
| ORB-11의 change locator에 host/repo/PR ID 필수 | decisions.md 상단 GitHub 의존도 판정, ORB-11 | remove | 기본 키는 repository identity와 base/head/tree다. host/PR/MR ID는 nullable 어댑터 참조로 둔다. |

## 13. 미해결

- 에이전트 CLI(Claude Code·Codex 등)별 비대화형 실행·읽기 전용 리뷰·중단·로그·격리 옵션의 동등성 — 어댑터별 실측 필요.
- 폐쇄망에서 쓸 에이전트 CLI·모델·사내 프록시, 프로젝트 의존 도구 반입 가능 여부, 설치 대상 OS/아키텍처·코드 서명 절차.
- 수리엔 GitLab 실제 버전·API 권한·사내 CI 유무(사용자도 모름 — 1a probe 로 확인).
- 같은 OS 사용자 권한의 악성 프로세스까지 막아야 하는지(OS 계정 분리 필요 여부).
- AI 리뷰 모델·프롬프트 고정과 반복 일치율, 지적의 사람 확인 기준, 민감 코드 외부 전송 정책.
- 후보 commit 생성 시 파일 선택·비밀 제외·중단 후 worktree 정리 절차.
- 기존 도구(로컬 CI 러너·gh-signoff·pre-push·caseworker) 대비 사용자 효용 — 1a 에서 측정.
- 공유 bare repo 의 서버 측 훅 강제는 관리자 권한 분리가 전제다 — 1인·폐쇄망 단독 저장소에서는 도구 경로 차단(자기 신고)까지만 약속한다.
