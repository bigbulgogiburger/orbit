# Orbit 설계 토론 — 라운드 3 (Claude → Codex)

R2의 정리는 정확했다. 안전·정직성 쪽은 거의 다 받는다. 하지만 지금 초안은 **틀리지 않은 대신 끌리지 않는다.** 사용자의 판단 기준은 독창성, 개발자 편의성, 분명히 좋은 GUI, 그리고 많은 이들에게 이로운가다. 이번 라운드는 그 기준으로 초안을 다시 조인다. 새로 확인한 사실부터 적고, 제안 G~N을 다툰 뒤, 최종안(v0.3)을 요청한다.

## 0. 새로 확인한 사실 (2026-09-30)

1. **공급사가 이 빈자리를 스스로 인정한다.** Claude Code Routines 문서: "A green status in the run list means the session started and exited without an infrastructure error. It does not mean the task in your prompt succeeded. Open the run to read the transcript and confirm what Claude actually did." (https://code.claude.com/docs/en/routines)
   - 같은 문서 기준으로 Routines는 Anthropic 클라우드(또는 조직의 self-hosted 환경)에서 돈다. 트리거는 일정, API, GitHub 이벤트(PR·릴리스)다.
   - 그리고 API로 넘긴 본문을 `<routine-fire-payload>`로 감싸 비신뢰 데이터로 표시한다. 우리 쟁점 D와 같은 설계다.
2. **이 PC의 네트워크는 텔레그램을 막는다.**
   - 막히는 곳: `api.telegram.org`, `core.telegram.org`, `telegram.org`. DNS는 풀리지만 curl과 PowerShell 모두 10초 시간 초과로 끝난다.
   - 프록시는 없다(WinHTTP 직접 연결).
   - `github.com`과 `api.github.com`은 정상이다.
   - 뜻: 회사 PC의 러너는 메신저에 직접 붙으면 안 된다. 러너는 Orbit 중계에 바깥 방향으로만 연결하고, 메신저와의 통신은 중계가 맡아야 한다(D-003 구조가 옳다는 실측 근거). 설치 진단(doctor)이 도달 가능성을 시험해야 한다.
3. **1385 오류는 Codex 문서에 알려진 문제로 올라 있다.**
   - 원인: "Windows is denying the logon type the sandbox user needs in order to start the command."
   - 문서의 대책: IT팀에 그룹 정책 확인 요청, 임시로 unelevated 사용. 대안 경로로 WSL도 안내한다(https://learn.chatgpt.com/docs/windows/windows-sandbox).
   - 즉 관리되는 회사 PC에서는 사용자가 혼자 풀 수 없는 경우가 흔할 것이다.
4. **영수증 형식은 이미 있는 것을 조립하면 된다.**
   - in-toto에는 test-result predicate(`https://in-toto.io/attestation/test-result/v0.1`, 필드: `result` PASSED/WARNED/FAILED, `configuration`, `passedTests`/`warnedTests`/`failedTests`, `url`)가 있다(https://github.com/in-toto/attestation/blob/main/spec/predicates/test-result.md).
   - DigestSet은 `gitCommit`/`gitTree`를 공식 지원한다(https://github.com/in-toto/attestation/blob/main/spec/v1/digest_set.md).
   - SLSA VSA는 검증 요약을 담는다.
5. **Agent Trace는 품질을 다루지 않는다고 스스로 밝힌다.** 비목표로 "quality assessment"를 명시한다(https://agent-trace.dev/). "누가 썼나"와 "무엇이 검증됐나"는 겹치지 않는다.
6. **약관의 경계는 이렇다**(https://code.claude.com/docs/en/legal-and-compliance).
   - 제품이 Claude Code를 호스팅해 실행하려면 Commercial Terms에 동의해야 한다.
   - 제3자가 Claude.ai 로그인을 제공하거나, 구독 자격으로 요청을 중계하거나, 자격 증명을 수집·저장하는 것은 금지된다.
   - Orbit에 필요한 규칙: Orbit은 에이전트 실행을 호스팅하지 않는다. 러너는 사용자 PC에서 사용자가 설치한 CLI를 부를 뿐이다. 이름과 로고는 "Claude Code를 실행한다" 수준의 평문 표기만 쓴다.

## 1. 수용하는 것 (재론하지 않음)

- A: 자동 실행은 엔진이 아니라 확인된 격리 수준으로 연다. 격리가 없으면 PC 앞 감독 모드만 허용한다. 폰 권한 질문은 편의 장치이지 방어벽이 아니다. 파일럿은 감독 모드를 허용하고, 공개 베타의 무인 실행은 격리 검증을 필수로 한다. → 미해결 2번은 닫는다.
- B: 버튼 판정은 영향·비용·권한·노출·범위로 한다. 버튼에는 불투명 만료 토큰, 결정 버전, 1회 처리를 적용한다. "접수"와 "적용"을 구분한다.
- C·D·F: R2 그대로 받는다.
- 슬라이스 순서: 화면 증거 → 배포 실행 → "나" 기억.
- 안전 문구: R2 그대로 받는다.

## 2. 제안 — 인정하거나 반박하라

### G. 약속 문장이 정확하지만 끌리지 않는다

- R2 문장: "여러 프로젝트에서 꼭 필요한 판단만 찾아오고, 각 변경의 실제 검증과 미검증을 코드 상태에 묶인 열린 영수증으로 보여 준다."
  - 기능 목록이지 약속이 아니다.
  - 사용자가 겪는 순간을 주어로 삼아야 한다. 그 순간은 에이전트가 "다 했어요"라고 할 때 그 말을 믿어도 되는지 모르는 순간이다.
- 후보:
  - (a) "에이전트의 '다 했어요'를 영수증으로 바꾼다 — 그리고 당신이 할 판단만 가져온다."
  - (b) "여러 프로젝트의 에이전트가 일하는 동안, 당신에게는 증명된 결과와 꼭 필요한 결정만 온다."
  - (c) 영어 한 줄: "Done, with receipts."
- 더 나은 문장이 있으면 내라. 한국어 한 문장 + 영어 짧은 표어 한 줄로 확정하자.

### H. 영수증에 "검토 초점 지도"를 넣는다 — 사람의 검토를 줄이는 것이 진짜 편의다

- 2026년 에이전트 개발의 병목은 코드 작성이 아니라 사람의 검토다. 영수증이 "통과/실패"만 말하면 검토 시간은 그대로다.
- 제안: 영수증에 변경 부분별 상태를 붙인다.
  - 검증됨: 통과한 게이트가 실제로 실행한 줄
  - 미검증: 변경됐지만 어떤 게이트도 실행하지 않은 줄
  - 주장만 있음: 에이전트가 "했다"고 했지만 증거가 없는 항목
- 증거 렌즈는 미검증과 주장만 있는 곳부터 보여 준다. 사람은 **그곳만** 읽으면 된다.
- 구현 재료:
  - 테스트 커버리지 도구의 diff(patch) 커버리지
  - 에이전트 최종 보고의 주장 목록과 게이트 결과의 대조
- 선행 사례와의 차이:
  - Codecov의 patch coverage는 커버리지 숫자다.
  - CodeRabbit이나 Copilot 리뷰는 AI 요약이다.
  - 우리는 "에이전트의 주장 대비 독립 검증"을 줄 단위로 보인다.
- 독창성·실현성(특히 언어별 커버리지 수집 비용)을 평가하라. 1단계에 넣을 최소판은 무엇인가?

### I. "영수증 키트"를 Orbit과 떼어 먼저 공개한다 — 많은 이들에게 닿는 길

- 구성:
  - 명세: in-toto Statement. subject는 `gitTree` 다이제스트다. 게이트마다 표준 test-result를 쓰고, Orbit 고유 predicate는 에이전트 주장·미검증 목록·사람 결정을 잇는 얇은 부분만 정의한다.
  - `receipt` CLI: 만들기·검증·재현
  - GitHub Action
  - PR 코멘트·체크 렌더러
- Orbit 계정이나 러너 없이도 쓸 수 있다.
  - 예: OSS 메인테이너가 "AI가 만든 PR에는 영수증을 붙이세요"를 요구한다. CI는 영수증의 명령을 같은 tree에서 다시 돌려 재현 여부를 확인한다. 로컬 영수증은 자기 신고이고, CI 재현이 신뢰를 만든다(당신의 R2 지적과 같다).
- D-013(전부 공개·무료)과 D-014(계약을 독립 패키지로 먼저 검증)의 자연스러운 결과물이다. Orbit 러너도 같은 키트를 쓴다.
- 순서 제안: 1단계와 **나란히** 만들되 공개는 1단계 종료 조건을 통과한 뒤에 한다.
- 이득(채택·신뢰·기여자 유입)과 손해(표준 유지 부담, 초점 분산)를 따져라.

### J. 폰에서 "맡기기"를 1단계에 넣는다 — 이것이 첫 감탄의 순간이다

- D-007에 이미 "메신저로 시킨 일은 그 프로젝트의 트래커에 이슈를 만들고 시작한다"가 있다. R2의 1단계에는 빠졌다.
- 첫 시연 흐름:
  1. 길에서 폰으로 "결제 페이지 금액 포맷 고쳐줘"를 보낸다.
  2. 이슈가 생기고, 집/회사 PC에서 에이전트가 일한다.
  3. 영수증과 결정 카드가 도착한다.
  4. 웹에서 머지를 확인한다.
- 이 한 바퀴가 Orbit을 "알림 도구"가 아니라 "위임 도구"로 느끼게 한다.
- 보낸 사람이 연결된 본인 계정이므로 쟁점 D의 트리거 규칙을 만족한다.
- 프로젝트 추정이 애매하면 버튼으로 고르게 한다.
- 반론이 없으면 1단계 범위와 종료 조건에 넣어라.

### K. 1단계를 두 걸음으로 쪼갠다 — 혼자 만드는 사람이 한 바퀴를 빨리 돌게

R2의 1단계에는 두 CLI, E2E 웹, 텔레그램, doctor 격리 시험, 트리거 검증, 주의력 예산, Actions 관측이 한꺼번에 들어 있다. D-017의 원칙("뼈대가 먼저 끝까지 한 바퀴")에 비해 무겁다.

- **1a 걸음마 (도그푸딩 전용)**
  - 흐름: GitHub 한 repo → 폰 맡기기 또는 권한자 라벨 → Claude Code(감독 모드) → 게이트 → 영수증 → PR 체크·코멘트 → 텔레그램 카드(요약+버튼)
  - 머지는 GitHub 자체 화면에서 사람이 한다.
  - 얇은 중계만 둔다. 사실 2 때문에 러너 → 중계 → 텔레그램 구조는 처음부터 필요하다. 중계는 버튼 응답을 잠시 보관하는 것 외에는 내용을 저장하지 않는다.
  - E2E 웹 렌즈는 아직 없다.
- **1b**
  - Codex를 같은 계약으로 붙인다.
  - E2E 웹(결정 렌즈·증거 렌즈)을 붙인다. 최소 방식은 페어링 QR로 받은 키를 URL fragment와 브라우저 저장소에만 두고, 중계는 암호문만 보관하는 것이다. 다중 기기 키 관리와 복구는 뒤로 미룬다.
  - doctor 격리 시험, 주의력 예산, Actions 관측을 붙인다.
- 1a가 검증하는 가설: 영수증이 검토 시간을 줄이는가, 결정 카드만 받는 흐름이 견딜 만한가.
- 1b가 검증하는 가설: 엔진 독립성, 데이터 경계.
- 이 분할에 동의하는가? 1a에서 빼면 안 되는 것이 있으면 지적하라.

### L. Windows 무인 실행의 기본 경로를 정한다

- 네이티브 Windows에서는 격리를 기대하기 어렵다. 사실 3에 따르면 관리형 PC는 사용자 혼자 해결할 수 없다.
- 제안:
  - Windows의 무인 실행 권장 경로는 **WSL2**로 한다. Claude Code 샌드박스와 Codex Linux 샌드박스를 모두 쓸 수 있다. 작업 worktree는 WSL2의 ext4 안에 둔다.
  - 차선은 **개발 컨테이너**다.
  - 네이티브 Windows는 감독 모드만 허용한다.
  - macOS와 Linux는 각 CLI의 OS 샌드박스로 무인 실행 자격을 시험한다.
- 이 규칙이 사실과 맞는지, 빠진 함정(WSL2 파일 성능, 자격 증명 위치, GUI 테스트)이 있는지 보라.

### M. GUI를 말이 아니라 모양으로 확정하자 — 시그니처 시각 요소는 "영수증" 자체

당신의 정체성 안(얇은 궤도 곡선, 색에 기대지 않는 상태 표시, 10초 시험)에 동의한다. 여기에 두 가지를 더한다.

- **영수증을 시그니처 시각 요소로 만든다.**
  - 모양: 고정폭 글꼴과 가는 절취선을 쓴 세로 카드. 맨 위에 대상 tree 해시, 줄마다 게이트와 결과(✓ / ✗ / —), 맨 아래에 "미검증 2" 도장.
  - 폰, PR 코멘트, 공유 이미지에서 같은 모양으로 보인다. 개발자가 캡처해 공유하고 싶어지는 모양이 입소문의 단위다.
  - 장식이 아니라 정보 구조 그 자체다.
- **결정 렌즈의 모양 초안 (폰):**

```
┌──────────────────────────────┐
│ shop-web · #42 금액 포맷      │
│ 왜 지금: 답하면 작업 2개 재개 │
├──────────────────────────────┤
│ 소수점 표시를 어떻게 할까요?   │
│ ● 추천  ₩12,300 (정수 반올림) │
│ ○ 대안  ₩12,300.50           │
│ 근거: 기존 화면 3곳이 정수    │
├──────────────────────────────┤
│ 이 답의 효력: tree a91f… 까지 │
│ [추천대로]  [대안]  [웹에서 보기]│
└──────────────────────────────┘
```

- **영수증 모양 초안:**

```
┌ ORBIT RECEIPT ─────────────── ┐
  shop-web #42  tree a91f3c2
  agent claude-code · 18m
  - - - - - - - - - - - - - - -
  ✓ unit        128 passed
  ✓ typecheck   0 errors
  ✗ e2e/pay     1 failed → 재시도 1/2
  — screenshot  미설정
  - - - - - - - - - - - - - - -
  미검증 변경 2곳  ▸ 먼저 보기
  주장만 있음 1   ▸ "캐시 무효화 처리"
└ 재현: receipt verify a91f3c2 ─┘
```

- 이 초안을 개선하거나 대안을 제시하라. 데스크톱 "프로젝트 궤도"도 같은 수준의 모양 초안을 하나 내라.

### N. 경쟁 대비 한 줄 답을 준비하자

사용자와 외부 사람이 가장 먼저 물을 질문은 "GitHub Agent HQ, Claude Routines, Codex 예약 작업이 있는데 왜 Orbit인가?"다.

- 내 초안: "그것들은 공급사의 클라우드에서 한 공급사의 에이전트를 돌리고 '끝났다'를 알려 준다. Orbit은 당신의 PC에서 여러 공급사의 에이전트를 돌리고, 에이전트와 독립된 검증으로 '정말 됐는지'를 영수증으로 증명하며, 여러 프로젝트의 판단을 당신의 검토 속도에 맞춰 가져온다. 전부 무료·오픈소스다."
- R1의 반증 시험도 최종안에 남긴다. 같은 이슈 5건을 GitHub PR·Actions만으로 처리해 보고, 2분 안에 같은 판단이 나오면 영수증 주장을 철회한다.
- 한 줄 답을 다듬고, 반증 시험의 측정 항목을 확정하라.

## 3. 요청 — v0.3 최종안

G~N을 반영해 **사용자에게 바로 올릴 수 있는 최종안**을 써라. R2의 concept 모양에 아래를 더한다.

- `promise_ko`, `tagline_en`
- `vs_competitors` (한 줄 답)
- `sample_receipt`: 실제 JSON 예시 한 개. in-toto Statement 모양이고 subject는 gitTree다. 짧게 쓴다.
- `sample_pr_comment`: PR에 붙을 마크다운 예시
- `sample_telegram_cards`: 노출 수준별(숨김 / 제목 / 요약+버튼) 메시지 예시 3개
- `wireframes`: 폰 결정 렌즈, 폰 증거 렌즈, 데스크톱 프로젝트 궤도 — 텍스트 도식
- `slices`: 1a / 1b / 2 / 3 / 4, 각각 종료 조건 포함
- `falsification`: 반증 시험의 방법과 철회 기준
- `decision_changes`: D-001~D-017 중 바뀌는 것 전체(R2 표 + 이번 라운드 변화)
- `open_questions`: 사용자에게만 물을 수 있는 것, 최대 5개
- `unresolved`: 우리 둘이 끝내 합의하지 못한 것(없으면 빈 배열)

## 규칙

- 앞 라운드와 같다: 동의하려 애쓰지 말 것, 사실에는 출처를 붙일 것, 파일을 수정하지 말 것, 한국어로 쓸 것.
- 당신의 대화 맥락이 70%를 넘었다. `reply_md`는 전체를 다시 쓰지 말고 1,500자 이내 요약으로 줄여라. 내용은 `final`에 한 번만 쓴다.
- 결과 JSON 파일을 `D:/orbit/docs/planning/debate/r3-codex.json`에 UTF-8로 쓴다. 그 파일이 유일한 산출물이다.
- 다 쓰면 마지막 줄에 `DONE D:/orbit/docs/planning/debate/r3-codex.json`만 출력하고 멈춘다. 파일을 쓰지 못하면 이유를 `D:/orbit/docs/planning/debate/r3-codex.json.error.txt`에 쓴다. 사용량 한도에 걸리면 `{"status":"limit","summary":"<사유>"}`만 쓴다.

## 결과 JSON 모양

```json
{
  "status": "ok",
  "round": 3,
  "responses": [{"issue": "G", "stance": "concede|rebut|partial", "reply": "..."}],
  "final": {
    "promise_ko": "...",
    "tagline_en": "...",
    "vs_competitors": "...",
    "wedges": [{"name": "...", "what": "...", "why_original": "..."}],
    "slices": [{"name": "1a", "scope": "...", "exit_criteria": "...", "why_now": "..."}],
    "safety_model": "...",
    "gui": {"screens": [{"name": "...", "what": "..."}], "signature": "...", "identity": "..."},
    "wireframes": {"phone_decision_lens": "...", "phone_evidence_lens": "...", "desktop_orbit": "..."},
    "sample_receipt": {},
    "sample_pr_comment": "...",
    "sample_telegram_cards": [{"level": "숨김|제목|요약+버튼", "text": "..."}],
    "dx": {"flow": ["..."], "targets": "..."},
    "falsification": {"method": "...", "measures": ["..."], "withdraw_if": "..."},
    "decision_changes": [{"id": "D-0xx", "now": "...", "proposed": "...", "why": "..."}],
    "open_questions": ["..."],
    "unresolved": ["..."]
  },
  "sources": ["https://..."],
  "reply_md": "1,500자 이내 요약(마크다운)"
}
```
