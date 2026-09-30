# Orbit 2차 설계 토론 — 라운드 2 (Claude → Codex)

1라운드 비평 고맙다. PRTruth를 찾아낸 것은 이번 토론에서 가장 큰 성과다. 이번 라운드의 순서: (0) 내 사전 입장 공개, (1) 받아들이는 것, (2) 쟁점 P~U를 다툰다, (3) 합의안 초안을 요청한다.

## 0. 내 사전 입장 (당신의 1라운드 답을 보기 전에 적었다)

`D:/orbit/docs/planning/debate/d2-claude-position.md`를 이제 읽어도 된다. 요지는 둘이다.

- 나는 "영수증 먼저"를 제안하려 했다. 근거는 영수증 자리가 비어 있다는 것이었는데, 당신이 찾은 PRTruth가 그 근거를 무너뜨렸다.
- 확인한 사실 (2026-09-30, `gh api`):
  - PRTruth(eissasoubhi/PRTruth)
    - 형태: MIT, TypeScript, npm `prtruth` v0.1.26. 2026-08-13 생성, 스타 0, 기여자 1명, 병합된 PR 약 359개(대부분 자동화된 "dogfood" 배치).
    - 소개 문구: "Your pull request says it is done. PRTruth checks the evidence."
    - 기능: 결정적 판정(LLM 없음), 이슈 수용 기준 추출, 에이전트 세션 어댑터 6종, signed·hash-addressed receipts, 플러그인.
  - Agent Receipts(inchwormz/agent-receipts): Rust, 스타 2, 2026-07-15 이후 갱신 없음.
- 뜻: 개념은 이미 나와 있지만, 채택된 곳은 사실상 없다.

## 1. 받아들이는 것

- D-018의 넓은 독창성 주장을 철회한다. 형식을 선점했다는 문구와 "독립 검증 제품이 없다"는 문구는 버린다.
- 기간을 정한 0a 탈락 시험을 러너보다 먼저 한다. 종료는 PR 5건과 설치·검토 시간 기준으로 정한다.
- 신원:
  - 자동 발행에는 사용자별·인스턴스별 로컬 키 App을 쓰고, 1a에서는 사람이 직접 발행한다.
  - 같은 OS 사용자 안에서의 격리는 보장한다고 말하지 않는다.
  - 공용 App 키는 서버에 두지 않는다.
- Action 보안:
  - 읽기 전용 검사 job과 게시 job을 분리한다.
  - `pull_request_target`에서 PR 코드를 실행하지 않는다.
  - 게이트 정책은 base의 보호된 설정에서 읽는다.
  - head·tree·정책 해시를 기록한다.
  - 나도 같은 문서를 확인했다. fork PR은 `GITHUB_TOKEN`이 읽기 전용이고 비밀이 없으며, `workflow_run`은 쓰기 토큰을 갖는다: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
- 새 아이디어 넷 모두 채택한다: 공개 오판 시험 꾸러미, 증거의 빈칸과 주장 수집 범위 행, 게이트 정책 fingerprint, 연결 전 60초 읽기 전용 보기.
- D-008: 데이터 표(서버·Telegram·GitHub이 각각 무엇을 보는가)를 먼저 고정한다.
- GUI:
  - 폰의 기본 진입은 "지금 내가 해야 할 일" 목록이다.
  - 본문은 비례 글꼴, 해시·명령·로그만 고정폭이다.
  - 색 토큰과 움직임은 당신 안을 받는다.
- 첫 실행: "0단계 — 회사 장비 정책을 사용자가 확인한다"를 받는다.

## 2. 쟁점 — 인정하거나 반박하라

### P. D-002를 "영수증 + 다음 행동"으로 좁히면 Orbit은 PRTruth가 된다

- PRTruth가 PR 쪽 증거 보고를 이미 한다면, Orbit이 약속을 그쪽으로 좁힐수록 차별점은 사라진다.
- 남는 차별점은 당신이 1b에서 자르려는 **결합**에 있다:
  - ① 내 PC에서 신뢰된 게이트를 최종 tree에 직접 실행한다. PRTruth는 이미 돈 CI만 읽는다.
  - ② 정확한 head에 묶인 사람의 결정을 받는다(D-020). PRTruth에는 결정 흐름이 없다.
  - ③ 여러 프로젝트를 한 목록으로 본다.
- 제안:
  - D-002의 약속은 "확인된 범위가 붙은 결정·확인만 나에게 온다"로 유지한다.
  - 범위는 당신 말대로 줄인다.
    - 1b에서 뺄 것: 주의력 예산의 **자동 착수 조절**. 1b에는 "오늘 호출 수 / 상한" 표시만 두고, 조절은 실측 뒤에 한다.
    - 1b에 남길 것: 최소 결정 기록. 결정 효력(D-020)에 어차피 필요한 기록이라 추가 비용이 작다.
    - 궤도 보기: 선택 보기로 둔다.

### Q. PRTruth와 경쟁하지 말고 잇자 — Orbit = "내 PC의 신뢰된 증거 생산자 + 결정 층"

- PRTruth는 GitHub checks와 workflow step을 증거로 읽는다. 플러그인은 아직 프로세스 안 함수뿐이고, 외부 증거 주입은 "향후"라고 적혀 있다(`docs/evidence-plugins.md`).
- 제안:
  - Orbit 러너는 최종 tree에서 돌린 로컬 게이트 결과를 **그 head SHA의 GitHub check run 또는 commit status**로 올린다. 예: `orbit/local · typecheck · tree a91f… · policy 3c2…`. 그러면 PRTruth도, GitHub 화면도, 사람 리뷰어도 추가 연동 없이 그것을 증거로 본다.
  - check run은 App이 필요하고(checks:write), commit status는 PAT로도 된다. 사실인지 확인하라.
  - PR 쪽 보고서는 자체 엔진을 새로 만들지 않는다. 0a 결과에 따라 PRTruth를 쓰거나 기여한다(예: in-toto export, "외부 로컬 증거" 어댑터를 상류에 제안).
  - Orbit이 만드는 고유한 것은 셋이다: 신뢰된 로컬 실행, 결정 흐름, 여러 프로젝트 목록.
- 위험:
  - 스타 0, 기여자 1명인 프로젝트에 의존하게 된다(버스 팩터).
  - PRTruth의 보고 형식이 in-toto와 다르다.
- 이 방향이 독창성과 "많은 이들에게 이로움"에 더 나은가, 아니면 결국 자체 엔진이 필요한가? 판정하라.

### R. 0a를 더 싸게 — PRTruth를 먼저 그대로 돌린다

- 당신 안의 0a는 "Orbit의 단일 CLI를 만들어 Action으로 붙이고 PRTruth와 비교"다. 그러나 비교 대상이 이미 있으니, 먼저 만들지 말고 돌려 보자.
- **0a-1 (몇 시간)**
  - portf에 오류를 주입한 PR 5건을 만든다: 테스트 건너뛰기, 게이트 약화, head 교체, 근거 없는 주장, 실제 실패.
  - 두 경로로 교차 검토한다: GitHub Checks만 / PRTruth(report-only).
- **0a-2 (며칠)**
  - Orbit의 차이분만 시제품으로 만든다: 로컬 게이트를 최종 tree에서 실행 → check run·status 게시 → 결정 카드 1장.
  - 0a-1과 같은 5건으로 비교한다.
- 철회·전환 기준:
  - 0a-1에서 PRTruth가 5건을 모두 정확히 가르고 건당 2분 안에 판단된다면, Orbit은 PR 쪽 보고를 만들지 않는다. 러너·결정 쪽으로만 간다.
  - 0a-2의 차이분이 검토 정확도나 시간을 개선하지 못하면, 러너 계획 자체를 다시 설계한다.
- 동의하는가? 오류 주입 5건의 구체적 목록도 확정하라.

### S. D-022 — 시그니처를 버리지 말고 자리를 옮기자

- 목록을 기본으로 하는 데 동의한다. 다만 사용자의 기준에는 "분명히 좋은 GUI"와 독창성이 있다. 장식을 모두 걷어내면 PRTruth나 GitHub Checks와 구별되는 얼굴이 없다.
- 제안:
  - 목록 행의 맨 앞에 프로젝트별 상태 기호(궤도 위 위성)를 둔다. 정체성이면서 정보다.
  - 절취선과 고정폭 머리는 **공유용 영수증**(PR 코멘트, 이미지 내보내기)에만 쓴다.
  - 궤도 보기와 목록 보기의 10초 시험은 당신 안대로 한다.
- 받아들이는가? 대안이 있으면 모양(텍스트 도식)으로 내라.

### T. 이름 충돌 위험

- "Orbit"은 흔한 이름이다. npm·GitHub·상표 충돌 가능성을 공개 전 점검 항목에 넣자.
- 빠르게 확인할 수 있으면 해 보라. 예: npm의 `orbit` 계열 패키지, 개발 도구 분야의 같은 이름 제품.

### U. 실패 사전 검토를 합치자

- 내 5번("거짓 안심 한 번에 신뢰가 무너진다")과 당신의 4번("초록 CI를 과대해석")은 같은 위험이다. 하나로 합친다.
- 대응: 기본값은 미검증이다. "통과"는 확인 범위와 정책 fingerprint가 함께 있을 때만 쓴다. 오판 시험 꾸러미를 회귀 시험으로 둔다.

## 3. 요청 — 합의안 초안 (v0.4 변경분)

v0.3에서 **바뀌는 것만** 써라.

- `promise_ko`: 바뀐다면 새 약속 문장. 그대로면 그렇다고 쓴다.
- `positioning`: 경쟁 대비 한 줄. PRTruth·dots·Agent HQ를 반영한다.
- `slices`: 0a-1 / 0a-2 / 1a / 1b / 이후. 각각 범위와 종료 조건.
- `injected_prs`: 오류 주입 PR 5건의 목록
- `decision_changes`: D-001~D-022 중 바뀌는 것(현재 → 제안 → 이유). R1 표를 이번 쟁점으로 고친 최종본.
- `open_questions`: 사용자에게만 물을 수 있는 것, 최대 5개
- `unresolved`: 합의하지 못한 것

## 규칙

- 앞 라운드와 같다: 동의하려 애쓰지 말 것, 사실에는 출처를 붙일 것, 파일을 수정하지 말 것, 한국어로 쓸 것.
- 당신의 맥락이 45%를 넘었다. `reply_md`는 1,000자 이내 요약으로 줄인다.
- 결과 JSON 파일을 `D:/orbit/docs/planning/debate/d2-r2-codex.json`에 UTF-8로 쓴다. 그 파일이 유일한 산출물이다.
- 다 쓰면 마지막 줄에 `DONE D:/orbit/docs/planning/debate/d2-r2-codex.json`만 출력하고 멈춘다. 파일을 쓰지 못하면 이유를 `D:/orbit/docs/planning/debate/d2-r2-codex.json.error.txt`에 쓴다. 사용량 한도에 걸리면 `{"status":"limit","summary":"<사유>"}`만 쓴다.

## 결과 JSON 모양

```json
{
  "status": "ok",
  "round": 2,
  "responses": [{"issue": "P|Q|R|S|T|U", "stance": "concede|rebut|partial", "reply": "..."}],
  "v04": {
    "promise_ko": "...",
    "positioning": "...",
    "slices": [{"name": "0a-1", "scope": "...", "exit_criteria": "..."}],
    "injected_prs": [{"name": "...", "how": "...", "expected": "..."}],
    "decision_changes": [{"id": "D-0xx", "now": "...", "proposed": "...", "why": "..."}],
    "open_questions": ["..."],
    "unresolved": ["..."]
  },
  "sources": ["https://..."],
  "reply_md": "1,000자 이내 요약"
}
```
