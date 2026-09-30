# Orbit 계약 v0 — 한 장 해설

> **한 줄로(ELI5)**: 우리는 "누가 무엇을 확인했고, 그게 어느 코드에 대한 확인인지" 적는 **빈칸 양식**을 만든다. 양식의 이름표는 GitHub 말이 아니라 git 말(커밋·tree)로 쓴다. 모르는 칸은 비워 두지 않고 `"unknown"` 이라고 적는다. 그리고 **모르면 절대 통과 도장을 찍지 않는다.**

- 양식 원본: `src/contract/types.ts`(핵심 양식) · `src/contract/adapter.ts`(호스트 전용 메모 칸). 설계 근거는 `docs/ORB-11-dev-guide.md`.
- 이 문서는 다섯 가지만 설명한다: unknown, 이름표, PRTruth, 카드와 답, 네 환경.
- 핵심 양식 파일에는 GitHub/GitLab 이름(PR·check run·MR 등)이 없다. 그런 이름은 `adapter.ts` 에만 있다.

<!-- sec:unknown -->
## 1. `"unknown"` 과 `null` 은 다르다

쉽게 말해: 시험지의 "채점 안 됨"과 "해당 없음"은 다른 말이다.

| 값 | 뜻 | 예 |
|---|---|---|
| `"unknown"` | 물어봤는데 호스트·도구가 **알려 주지 않았다** | 호스트 check(CI 한 줄의 결과 기록)가 주지 않는 `report.counts`(실행·통과·실패·건너뜀 수)·`maskedFailures`(가려진 실패 수) |
| `null` | 그 칸이 이 환경에서는 **해당 없다** | 호스트가 없는 환경의 `adapter`, `repo.hostUrl` |

- `"unknown"` 을 쓸 수 있는 칸은 타입이 `OrUnknown` 인 칸뿐이다. 아무 칸에나 쓰는 게 아니다.
- **`"unknown"` 이 통과(PASS)로 가는 길은 없다.** `counts` 가 `"unknown"` 이면 `NO_REPORT_OR_ZERO_RUN`, `maskedFailures` 가 `"unknown"` 이면 `MASKED_FAILURE` 로 막힌다. 유효기간을 비교할 값 중 하나라도 `"unknown"` 이면 "최신"이라고 말할 수 없다.
- 모르는 값을 `0` 이나 `null` 로 적으면 거짓말이 된다. `0` 은 "0건 실행"으로, `null` 은 "해당 없음"으로 읽히기 때문이다.

<!-- sec:provenance -->
## 2. 출처 이름표는 5개, 점수는 없다

쉽게 말해: 모든 증거에는 "누가 말해 준 거냐"는 이름표가 붙는다. 이름표는 딱 5개이고, 화면에는 아래 문구 그대로 보인다(`types.ts` 의 `PROVENANCE_LABEL`).

| 값(`provenance`) | 표시 문구 | 누가 붙이나 | 붙는 기록 |
|---|---|---|---|
| `self-reported` | 직접 실행·자기 신고 | Orbit 러너가 깨끗한 checkout 에서 직접 돌린 로컬 검사. 같은 사용자 권한으로 바꿀 수 있어서 "자기 신고"다 | 검사 기록 · 머지 관측 |
| `host-reported` | 호스트 보고 | 호스트(GitHub 등)가 알려 준 것을 어댑터가 읽어 옴 | 검사 기록 |
| `ai-suggested` | AI 제안·확인 필요 | 로컬 AI 리뷰. 늘 **제안**이고, "지적 없음"도 통과가 아니다 | AI 리뷰(항상 이 이름표) |
| `human-decision` | 사람 결정 | 사람이 검토해 승인·거절 | 사람 검토 기록(항상 이 이름표) |
| `unverified` | 미확인 | 출처를 확인하지 못한 기록 | 이름표 5개를 모두 받는 칸(머지 관측) |

- **점수·신뢰 등급 칸은 없다.** 검사기는 모르는 키를 거부하므로 `score`·`grade` 같은 칸을 넣으면 그 기록이 통째로 거부된다. 점수는 "어디가 비었는지"를 숫자 하나로 뭉개 버린다. Orbit 은 이름표와 `"unknown"` 표시로 빈틈을 그대로 보여 준다.
- 검사 기록의 이름표는 `self-reported` 와 `host-reported` 둘 중 하나뿐이다. 호스트 초록불은 `host-reported` 로 보이고, 그것만으로 PASS 가 되지는 않는다.

<!-- sec:prtruth -->
## 3. PRTruth 는 GitHub 전용 "선택" 증거 원천이다

쉽게 말해: PRTruth 는 "GitHub PR 이 내세운 주장이 CI 결과로 뒷받침되나"를 `PROVEN`·`FAILED`·`UNPROVEN` 으로 알려 주는 외부 도구다. Orbit 은 이걸 **있으면 참고하는 증거 하나**로만 받는다.

- 자리: `adapter.ts` 의 `HostEvidenceRef` 한 갈래(`{ host: "github", tool: "prtruth", version, verdict }`)뿐이다. 핵심 계약 파일에는 PRTruth 도 GitHub 도 나오지 않는다.
- 이 증거는 늘 `provenance: "host-reported"` 로만 들어온다. **혼자서는 PASS 가 되지 않는다.**
- 필수 경로에 없다. consensus-v0.5 9장이 "뺀다"에 "GitHub Action·App·**PRTruth**·호스트 AI 에 기대는 필수 판정"을, "나중"에 "PRTruth 선택 연결"을 적었다. GitLab·git만·폐쇄망에는 애초에 없는 도구다.
- 왜 선택인가: 0a-1 실험에서 PRTruth 는 5/7, Checks만 읽는 방식은 4/7 로 둘 다 불합격이었다. 둘 다 E1(테스트 전부 건너뜀)·E2(`continue-on-error` 로 가려진 실패)를 초록으로 봤다. PRTruth 가 나은 곳은 E4(근거 없는 주장) 하나였다.

<!-- sec:projection -->
## 4. 카드와 답은 결정 기록의 "그림자"다

쉽게 말해: 진짜 장부는 Orbit 의 **결정 기록**(이벤트 목록)이고, 카드와 답은 그 장부를 비추거나 장부로 들어오는 것이다.

- **원본**은 Orbit 결정 이벤트 네 가지다: `card-issued`(카드 발행) · `answer-received`(답 접수) · `answer-applied`(답 적용) · `expired`(만료).
- **카드**는 결정 기록을 화면·코멘트로 **비춘 것**(투영)이고, **답**은 그 기록에 **들어오는 입력**이다. GitHub 코멘트·리액션이나 GitLab note 에 사람이 답해도, 그건 `adapter`(`HostAnswerRef`)에 "어디서 왔는지" 참조만 남기고 Orbit 결정 기록에 `answer-received` 로 옮겨 적는다. 코멘트를 지워도 고쳐도 장부가 진짜다.
- 머지 게이트가 알아듣는 답은 `"approve"`(승인)와 `"reject"`(거절) 두 가지뿐이다. 그 밖의 답("좋아요" 같은 자유 문구)은 승인으로 치지 않는다. 한 카드에 답이 여럿이면 가장 늦게 받은 답만 본다.
- **접수와 적용은 따로**다. 답을 받은 순간과 그 답을 실제로 반영한 순간은 다른 이벤트이고, 그 사이에 코드가 바뀌면 적용 전에 `expired` 가 된다.
- 무엇이 바뀌면 무엇이 무효인가:

| 기록 | 이게 같으면 유효 | 바뀌면 |
|---|---|---|
| 검사 기록 | `subject.tree`(검사한 tree)가 합친 결과 tree 와 같고, 정책 fingerprint(정책 내용 지문)가 같다 | `STALE_TREE` / `STALE_POLICY` → 재검사 필요 |
| AI 리뷰 | tree, diff·지침 fingerprint | `STALE_TREE` / `STALE_DIFF` / `STALE_INSTRUCTIONS` |
| 사람 검토 · 결정 답 | patch-id(변경 내용만의 지문), 정책 fingerprint, 카드 버전 | `STALE_PATCH` / `STALE_POLICY` / `STALE_CARD` → 승인 만료 |

- 사람 승인이 tree 대신 patch-id 로 이어지는 것은 **base 가 움직였을 때뿐**이다. base 가 그대로인데 head tree 가 바뀌면 patch-id 가 같아도 승인은 만료다. patch-id 는 공백 차이를 지우지 않는 `git patch-id --verbatim` 으로 구한다 — 들여쓰기만 바뀌어도 뜻이 달라지는 언어(Python 등)가 있어서다.
- 기준은 **내용(tree)** 이다. 커밋만 새로 생겨도(amend 등) tree 가 같으면 기록은 유지되고 새 커밋 번호가 목록에 이어 붙는다. base 만 움직이고 patch-id 가 같으면 사람 승인은 **유지**되지만, 합친 결과 tree 가 달라졌으니 검사는 다시 해야 한다(`RECHECK_REQUIRED`). "승인 만료"와 "재검사 필요"는 다른 값이다.

<!-- sec:environments -->
## 5. 네 환경에서 같은 양식을 채워 보기

쉽게 말해: 같은 빈칸 양식을 GitHub · 구버전 GitLab · git만 · 폐쇄망 네 동네에서 채워 본다. **호스트가 알려 주는 게 적을수록 `"unknown"`·`null` 칸이 늘고, 양식의 모양은 그대로다.** git만과 폐쇄망은 모양이 같아 예제 한 장으로 둘 다 보인다.

### 환경별 성립표 (consensus-v0.5 7장 요약)

consensus-v0.5 7장은 이 표가 **설계 목표**이고 실제 버전·권한·오프라인 설치는 unverified(아직 실측 전)라서 1a·1b 에서 실증한다고 못박는다.

| 기능 | GitHub | 구버전 GitLab | git만 | 폐쇄망 |
|---|---|---|---|---|
| 변경 단위 찾기 | ok | partial (MR API 8.11 문서 확인, MR 이 없으면 git 범위) | ok | ok |
| 러너 실행 기록·테스트 보고 | ok | ok (버전 무관) | ok | ok |
| 호스트 CI 결과 읽기 | partial | partial (pipelines API 8.11 이상, CI 가 없거나 권한이 없으면 미검증) | no | partial |
| commit status 읽기·선택적 게시 | partial | partial (8.1 이상) | no | partial |
| 결정 화면: 로컬 웹 GUI + CLI | ok | ok | ok | ok |
| 결정 기록·중복 거부·만료 | ok | ok | ok | ok |
| 호스트 카드 투영(코멘트·note) | partial | partial | no | partial |
| 로컬 결과 투영(종료 코드·JSON 내보내기) | ok | ok | ok | ok |
| 오프라인 설치·진단 | ok | ok | ok | ok |

- **8.11 미만 GitLab 은 git 범위 경로만 약속한다.** pipeline API 가 없으니 호스트 CI 결과 칸은 비고, 실제 버전은 1a 의 capability probe(`/version`)로 확인한다.

### 예제 3건 (`test/contract/fixtures/*.json`)

| 파일 | 환경 | 판정 | 한 줄 요약 |
|---|---|---|---|
| `github-c1.json` | GitHub | **HOLD** | 0a-1 C1 실측값(PR 15). 호스트 check 초록 1건뿐이라 막힌다. 결정 2건은 예시값 |
| `gitlab-legacy.json` | 구버전 GitLab(8.11 미만) | PASS | 호스트 CI 없이 로컬 검사 + 사람 검토 + fast-forward 머지 관측. OID 는 예시값 |
| `git-only-airgap.json` | git만 · 폐쇄망 | PASS | 호스트 칸이 전부 `null`. 로컬 검사 + 로컬 AI 리뷰 + 사람 답 + 병합 커밋 관측. OID 는 예시값 |

### 결손 칸 표 — 무엇이 `"unknown"` 이고 무엇이 `null` 인가

| 칸 | GitHub | 구버전 GitLab | git만 · 폐쇄망 |
|---|---|---|---|
| `repo.hostUrl` | 저장소 주소 | 사내 주소(예시) | `null` |
| `change.kind` | `host-change` | `local-review-request` | `local-review-request` |
| `change.adapter` | PR 번호 | `apiVersion`·`project`·`mergeRequestIid` 가 `"unknown"` | `null` |
| 검사 기록 이름표 | `host-reported` | `self-reported` | `self-reported` |
| 검사 기록 `adapter` | check run 참조 | `null` | `null` |
| `report.counts`·`maskedFailures` | `"unknown"` | 채워짐(12건 중 12건 통과, 가려진 실패 0) | 채워짐 |
| `policy.source`·`worktree.clean`·`runner.identityVerified` | 전부 `"unknown"` | `protected-base`·`true`·`true` | 같음 |
| 호스트 CI 결과 | 있음(초록 1건) | 없음 | 없음 |
| AI 리뷰 | 없음 | `not-run`(로컬 AI 에이전트 없음) | `succeeded`, 지적 0건 |
| 사람 검토 | 없음 | `approve` | 없음(사람 답으로 대신) |
| 답의 `adapter` | 코멘트 참조(예시) | `null`(CLI 로 답함) | `null`(CLI 로 답함) |
| 머지 관측 | `null`(PR 은 머지 없이 닫힘) | fast-forward | 로컬 병합 커밋 |
| 합친 결과 tree | head tree 로 둠(합친 결과는 모름) | head tree(fast-forward 라 같음) | 병합 결과 tree(head 와 다름) |

### GitHub 예제가 HOLD 인 이유 (0a-1 E1·E2 교훈)

쉽게 말해: GitHub 가 "성공(success)"이라고 한 단어만 알려 주면, Orbit 은 그 뒤에 무엇이 있는지 모르니 도장을 못 찍는다.

- 0a-1 E1 은 테스트를 전부 건너뛰었는데 check 가 초록이었고, E2 는 `continue-on-error` 로 실패를 가렸는데 check 가 초록이었다. 호스트 check 는 "몇 개 돌았나"와 "가려진 실패가 있나"를 알려 주지 않는다. 그래서 이 예제의 `report.counts`·`maskedFailures` 는 `"unknown"` 이고, 모르면 통과가 아니므로 `NO_REPORT_OR_ZERO_RUN`·`MASKED_FAILURE` 로 막힌다. 정책 출처·러너 신원·작업 트리 깨끗함도 `"unknown"` 이라 `POLICY_UNPROTECTED`·`IDENTITY_UNVERIFIED`·`DIRTY_WORKTREE` 도 함께 걸린다.
- **호스트 초록은 지우지 않는다.** `호스트 보고` 이름표를 달고 그대로 보인다. 다만 통과 **도장**은 로컬 검사(`직접 실행·자기 신고`)가 찍는다.
- C1 은 0a-1 에서 코드가 멀쩡한 정상 대조군이었다. 그래서 이 HOLD 는 "코드가 나쁘다"가 아니라 "**증명할 칸이 비었다**"는 뜻이다. 같은 변경에 로컬 검사 기록과 검토(AI 리뷰 또는 사람 검토)를 갖추면 PASS 가 가능해진다.
- 의도된 결과다. 이 예제의 결정 이벤트(카드 발행·답 접수)는 0a-1 에 사람 결정이 없었으므로 **예시값**이다.
