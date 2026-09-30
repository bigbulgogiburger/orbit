# ORB-11 개발 가이드 — [0a-2] git 객체 중심 계약에 실행 기록·AI 리뷰·결정 출처/만료 분리

> **한 줄로(ELI5)**: 우리는 "누가 무엇을 확인했고, 그게 어느 코드에 대한 확인인지" 적는 **빈칸 양식**을 만든다. 양식의 이름표는 GitHub 말(PR·check run·reaction)이 아니라 git 말(커밋·tree)로 쓴다. 모르는 칸은 비워 두지 않고 `"unknown"` 이라고 적는다. 그리고 "모르면 절대 통과 도장을 찍지 않는다"는 규칙 9개를 테스트로 못 박는다.
>
> 이 이슈는 **양식(타입)·검사기(직접 쓴 검증)·판정 함수(순수 함수)·예제·문서**까지만 만든다. 기록을 디스크에 쌓는 일, 웹·CLI 화면, 실제 머지 명령은 뒤 이슈(ORB-3·6·12·13·14·15)가 이 양식 위에서 한다.

## 요구

쉽게 말해: 아래 문장이 전부 "예"가 되면 끝이다. 각 문장은 DoD id 로 잰다.

| # | 요구(검증 가능한 문장) | 근거 | DoD |
|---|---|---|---|
| R1 | 변경(change)을 가리키는 주소는 **저장소 identity + base/head commit + head tree** 다. 호스트·PR/MR 번호는 `adapter` 칸(없으면 `null`)에만 있다. | ORB-11 작업 범위 · consensus-v0.5 2장·12장 마지막 행 | D2, D6 |
| R2 | 저장소 identity 는 **등록 때 잡은 루트 커밋 OID 1개 + 로컬 이름**이고, 호스트 주소는 선택 참고값(`string \| null`)이다. | 확정 결정 2 | D4, D5 |
| R3 | 검사 기록(실행 기록)은 **실제로 검사한 commit·tree**, 결과, 출처 이름표, 실행 범위, 명령·도구 버전·종료 코드, 보고 형식·파싱 성공·실행/통과/실패/건너뜀 수, 가려진 실패 수, 작업 트리 깨끗함을 담는다. | ORB-11 작업 범위 · consensus-v0.5 2장 3·4항 · D-006 | D2, D5 |
| R4 | 정책은 **fingerprint·읽어 온 곳(보호된 base / 사용자 고정 / head / 모름)·보호 단계**를 담는다. | ORB-11 작업 범위 · consensus-v0.5 2장 4항·4장 표 | D2, D3 |
| R5 | 결정은 카드 ID·버전·대상·답·**접수 이벤트와 적용 이벤트(따로)**·만료 이벤트로 기록한다. 카드와 답은 이 결정 기록의 투영·입력이며 원본은 Orbit 결정 기록이다. | ORB-11 작업 범위 · D-020 · 4차 판정 조건 4 | D3, D9 |
| R6 | 머지 관측(어느 ref 가 어떤 OID 에서 어떤 OID 로, 합쳐진 tree, 어떤 경로로)을 기록한다. | ORB-11 작업 범위 | D4, D5 |
| R7 | 로컬 AI 리뷰 기록과 사람 검토 기록(AI 미실행일 때의 대체 경로)은 서로 다른 타입이다. 사람 검토 기록은 검토자·self-review 표시·시각·대상·확인 범위·검사 영수증 ID·발견 사항과 해결/수용 사유·승인/거절을 담는다. | v0.5 재해석 · consensus-v0.5 4장·5장 | D2, D5 |
| R8 | 출처 이름표는 5개뿐이다: 직접 실행·자기 신고 / 호스트 보고 / AI 제안·확인 필요 / 사람 결정 / 미확인. 점수·등급 칸은 없다(있으면 검사기가 거부). | 확정 결정 3 · D-022 | D4 |
| R9 | 만료는 **내용(tree) 기준**이다. head tree·기준 상태가 같으면 커밋만 새로 생겨도(amend 등) 검사·리뷰·결정이 유지되고, 새 커밋 OID 는 목록에 이어 붙는다. | 확정 결정 1 | D3 |
| R10 | base 가 움직여도 변경 diff 의 patch-id 가 같으면 **사람 승인은 유지**, 하지만 머지 게이트는 **합친 결과 tree 로 검사를 다시** 요구한다. patch-id 가 바뀌면 승인이 만료된다. "승인 만료"와 "재검사 필요"는 다른 값이다. | 확정 결정 5 | D3 |
| R11 | 초록(PASS) 승격 금지 9종이 테스트로 고정된다: ① 증거 부재 ② 다른 tree/SHA 에서 돈 검사 ③ 정책 미보호 ④ 신원·권한 확인 실패 ⑤ 보고 부재·실행 0건 ⑥ continue-on-error 등으로 가려진 실패 ⑦ AI "지적 없음" ⑧ 미커밋·미추적 파일 혼입 ⑨ 오래된 기록. `"unknown"` 이 PASS 로 가는 길은 없다. | 4차 판정 조건 2 · v0.5 재해석 · D-006·D-018 | D2, D7 |
| R12 | 호스트가 주지 않는 값은 `"unknown"` 으로 적는다. | ORB-11 작업 범위 | D5 |
| R13 | 핵심 계약 파일에는 GitHub/GitLab 이름(pull request·PR·check run·reaction·merge request·MR)이 없다. 그런 이름은 어댑터 파일에만 있다. | ORB-11 인수조건 1 | D6 |
| R14 | 예제 3건이 검사기를 통과한다: GitHub 1건(0a-1 C1 실측값 + PR·검사·결정 세 가지를 모두 담음, 결정은 예시값) · 구버전 GitLab 1건(8.11 미만, git 범위만, 결손은 unknown) · git만·폐쇄망 1건(같은 데이터 모양). | ORB-11 인수조건 2 · v0.5 재해석 | D5 |
| R15 | PRTruth 는 GitHub 전용 **선택** 증거 원천으로만 어댑터에 들어가고, 문서에 그렇게 적힌다. | ORB-11 작업 범위 · D-014 · 4차 판정 조건 3 | D9 |
| R16 | 런타임 의존성 0, JSON Schema 파일 없음(TS 타입 + 직접 쓴 검증). | 확정 결정 4 | D1, D8 |

## 범위 밖

쉽게 말해: 양식만 만들고, 양식을 쓰는 기계는 안 만든다.

- 기록 저장(로컬 이벤트 로그·파일 쓰기·가져오기/내보내기) — ORB-6.
- 로컬 웹 GUI·CLI 화면, 이름표를 화면에 그리는 일 — ORB-6·12·13·14.
- 실제 머지 명령·훅 설치·ref 갱신(머지 게이트 **강제**) — ORB-6·신설 머지 게이트 이슈. 여기서는 판정에 들어갈 **입력 모양과 순수 판정 함수**까지만.
- git 을 실행해 값을 구하는 일: tree OID·patch-id 계산, 루트 커밋이 이력에 남아 있는지 확인, TAP/JUnit 파싱 — ORB-3·6. 계약은 그 결과 **값을 담는 칸**만 둔다.
- 호스트 API 호출(GitHub Checks·GitLab pipelines·버전 probe) — 1a 어댑터 이슈.
- JSON Schema 작성 — D-018 공개 키트 때(확정 결정 4).
- Jira+Jenkins+Bitbucket 예제 — v0.5 에서 네 환경으로 줄었다.
- 점수·신뢰 등급 — 확정 결정 3.
- `docs/planning/decisions.md` 수정 — 확정 결정 5건은 이슈 상태 JSON 에 있다. decisions.md 반영 여부는 사용자가 정한다.

## 설계

쉽게 말해: 새 폴더 `src/contract/` 에 파일 5개를 만든다. "양식(types)", "호스트 전용 메모 칸(adapter)", "양식 검사기(validate)", "아직 유효한가(freshness)", "도장 찍어도 되나(judge)". 이 repo 는 거의 빈 상자라 따라 할 코드가 `src/version.ts` 한 줄뿐이다. 그래서 스타일만 따른다.

### 따르는 패턴 / 벗어나는 점

- **따른다**: `test/version.test.ts` 모양(`node:test` 의 `test()` + `node:assert/strict`, `../../src/contract/x.ts` 처럼 확장자 붙여 import). `tsconfig.json` 의 strict·`noUncheckedIndexedAccess`(배열 인덱스는 `undefined` 가능 전제). 0a-1 `score.mjs` 의 "외부 라이브러리 없이 직접 검증"(전용 Error 클래스 + `isHex40` 같은 작은 검사 함수).
- **따른다**: 코드·테스트는 `src/`·`test/` 아래 — `.claude/harness.json` 이 `docs/**`·`**/*.md` 를 docs-only 로 보므로 여기 둬야 게이트(`npm run typecheck`·`npm run test`)가 돈다.
- **새로 정하는 것**: 타입은 `type` 별칭·리터럴 유니온·평범한 객체만 쓴다(클래스·enum 금지 — 나중 JSON Schema 로 기계적으로 옮기기 위해). 예외는 검사 실패용 `ContractError` 하나. 예제는 `.json` fixture(데이터 그대로) + 테스트에서 `fs.readFileSync` 로 읽는다(`resolveJsonModule` 안 켬).
- **새로 정하는 것**: 모든 기록에 `schemaVersion: 0` 을 둔다. 뒤 이슈가 저장한 기록과 양식이 어긋날 때 알아보기 위해서다.

### 파일과 할 일

| 파일 | 내용 |
|---|---|
| `src/contract/types.ts` | 핵심 양식. 아래 "양식 모양" 전부 + `PROVENANCE_LABEL`(5개 이름표의 한국어 표시 문구). GitHub/GitLab 단어 금지 |
| `src/contract/adapter.ts` | 호스트 전용 칸: `HostChangeRef`(GitHub PR 번호·GitLab MR iid), `HostEvidenceRef`(GitHub check run·app id, GitLab pipeline/commit status, **PRTruth**), `HostAnswerRef`(GitHub 코멘트·리액션, GitLab note). 호스트 단어는 여기에만 |
| `src/contract/validate.ts` | `ContractError`(칸 경로 포함) + `parseChange`·`parseCheckReceipt`·`parseAiReview`·`parseHumanReview`·`parseDecisionEvent`·`parseMergeGateInput`·`parseMergeObservation`. 입력은 `unknown`, 성공하면 타입이 붙은 값 반환, 실패하면 throw. **모르는 키는 거부**(그래서 `score`·`grade` 같은 칸이 들어오면 거부된다) |
| `src/contract/freshness.ts` | `observeHead(change, commit, tree)` — tree 같으면 `head.commits` 에 이어 붙인 새 change, 다르면 새 head. `freshnessOf(record, current)` — 기록 종류별로 비교 기준을 달리해 `{ fresh: true }` 또는 `{ fresh: false, reason }` |
| `src/contract/judge.ts` | `judgeEvidence(receipt, current)` · `judgeMergeGate(input)` → `{ verdict: "PASS" \| "HOLD"; reasons: HoldReason[] }`. 기본값은 `"HOLD"`, 모든 조건이 **명시적으로** 참일 때만 `"PASS"` |

### 양식 모양(필드 이름을 이대로 쓴다 — 예제 레인과의 약속)

```ts
type Oid = string;                       // 40자(SHA-1) 또는 64자(SHA-256) 소문자 hex
type Unknown = "unknown";
type OrUnknown<T> = T | Unknown;

type Provenance = "self-reported" | "host-reported" | "ai-suggested" | "human-decision" | "unverified";
// 표시: 직접 실행·자기 신고 / 호스트 보고 / AI 제안·확인 필요 / 사람 결정 / 미확인

type RepoIdentity = { rootCommit: Oid; localName: string; hostUrl: string | null };

type Change = {
  schemaVersion: 0; id: string; repo: RepoIdentity;
  kind: "local-review-request" | "host-change";
  base: { commit: Oid; tree: Oid };
  head: { tree: Oid; commits: Oid[] };   // 같은 tree 로 관측한 커밋들, 마지막이 최신 (결정 1)
  patchId: OrUnknown<string>;            // base..head diff 의 patch-id (결정 5)
  adapter: HostChangeRef | null;
};

type Subject = { repo: RepoIdentity; commit: Oid; tree: OrUnknown<Oid> };   // "실제로 검사한 것"
type Policy = {
  fingerprint: OrUnknown<string>;
  source: "protected-base" | "user-pinned" | "head" | Unknown;
  protection: "host-enforced" | "server-hook" | "tool-path" | "none" | Unknown;  // 보호 단계(표시용)
  minRun: number; maxSkipped: number;
};

type CheckReceipt = {
  schemaVersion: 0; id: string; changeId: string; provenance: "self-reported" | "host-reported";
  subject: Subject; policy: Policy; scope: string[];          // 실행 범위(검사 이름·경로)
  commands: { cmd: string; toolVersion: OrUnknown<string>; exitCode: OrUnknown<number> }[];
  report: { format: "tap" | "junit" | "none" | Unknown; parsed: OrUnknown<boolean>; sha256: string | null;
            counts: OrUnknown<{ run: number; passed: number; failed: number; skipped: number }> };
  maskedFailures: OrUnknown<number>;                          // continue-on-error 등
  worktree: { clean: OrUnknown<boolean>; strayPaths: string[] };  // 미커밋·미추적 혼입
  runner: { identityVerified: OrUnknown<boolean> };
  result: "passed" | "failed" | "not-run" | Unknown; at: string;
  adapter: HostEvidenceRef | null;
};

type AiReview = {
  schemaVersion: 0; id: string; changeId: string; provenance: "ai-suggested";
  subject: { repo: RepoIdentity; baseCommit: Oid; headCommit: Oid; tree: Oid; diffFingerprint: string; instructionsFingerprint: string };
  agent: { cli: string; model: OrUnknown<string> } | null;
  status: "succeeded" | "failed" | "aborted" | "not-run"; notRunReason: string | null;
  findings: { id: string; required: boolean; text: string; resolution: null | { kind: "fixed" | "accepted"; reason: string } }[];
  at: string;
};

type HumanReview = {
  schemaVersion: 0; id: string; changeId: string; provenance: "human-decision";
  reviewer: { name: string; selfReview: boolean; identityVerified: OrUnknown<boolean> };
  subject: { repo: RepoIdentity; baseCommit: Oid; headCommit: Oid; tree: Oid; patchId: string; policyFingerprint: string };
  checkedScope: string; checkReceiptIds: string[];
  findings: { text: string; resolution: { kind: "fixed" | "accepted"; reason: string } }[];
  verdict: "approve" | "reject"; at: string;
};

type DecisionTarget = { repo: RepoIdentity; baseCommit: Oid; headCommit: Oid; tree: Oid; patchId: string; policyFingerprint: string };
type DecisionEvent =
  | { schemaVersion: 0; type: "card-issued"; cardId: string; cardVersion: number; target: DecisionTarget; question: string; options: string[]; at: string }
  | { schemaVersion: 0; type: "answer-received"; cardId: string; cardVersion: number; target: DecisionTarget; answer: string;
      by: { name: string; identityVerified: OrUnknown<boolean> }; channel: "web" | "cli" | "host"; at: string; adapter: HostAnswerRef | null }
  | { schemaVersion: 0; type: "answer-applied"; cardId: string; cardVersion: number; target: DecisionTarget; at: string }
  | { schemaVersion: 0; type: "expired"; cardId: string; cardVersion: number; reason: StaleReason; at: string };

type Current = { repo: RepoIdentity; baseCommit: Oid; headTree: Oid; headCommits: Oid[]; resultTree: Oid;
                 patchId: string; policyFingerprint: string; diffFingerprint: string; instructionsFingerprint: string };

type MergeGateInput = {
  schemaVersion: 0; change: Change; current: Current; targetRef: string; expectedTargetOid: Oid;
  requiredScopes: string[]; checks: CheckReceipt[]; aiReviews: AiReview[]; humanReviews: HumanReview[]; decisions: DecisionEvent[];
};

type MergeObservation = {
  schemaVersion: 0; changeId: string; repo: RepoIdentity; targetRef: string; oldOid: Oid; newOid: Oid;
  mergedTree: OrUnknown<Oid>; via: "orbit-merge" | "direct-git" | "host" | Unknown; provenance: Provenance; at: string;
  adapter: HostChangeRef | null;
};
```

`adapter.ts` 는 `host: "github" | "gitlab"` 판별 유니온이다. GitLab 칸은 `apiVersion: "v3" | "v4" | "unknown"` 과 번호 `number | "unknown"` 을 쓴다. PRTruth 는 `HostEvidenceRef` 의 `{ host: "github"; tool: "prtruth"; version: string; verdict: "PROVEN" | "FAILED" | "UNPROVEN" }` 한 갈래뿐이고, 이 증거는 늘 `provenance: "host-reported"` 라 혼자서는 PASS 가 되지 않는다.

### 유효기간 — 무엇이 바뀌면 무엇이 무효인가 (`freshness.ts`)

쉽게 말해: 도장마다 "이게 바뀌면 다시 찍어라" 목록이 다르다.

| 기록 | 이게 같으면 유효 | 바뀌면 | 결정 |
|---|---|---|---|
| 검사 기록 | `subject.tree` = `current.resultTree`, 정책 fingerprint | `STALE_TREE` / `STALE_POLICY` → 재검사 필요 | 1 · 5 |
| AI 리뷰 | tree, diff·지침 fingerprint | `STALE_TREE` / `STALE_DIFF` / `STALE_INSTRUCTIONS` | 1 · D-018 |
| 사람 검토 · 결정 답 | **patch-id**, 정책 fingerprint, 카드 버전 | `STALE_PATCH` / `STALE_POLICY` / `STALE_CARD` → 승인 만료 | 5 · D-020 |

- 커밋 OID 만 바뀌고 tree 가 같으면(amend 등) 어느 것도 만료되지 않는다. `observeHead` 가 새 OID 를 `head.commits` 끝에 붙인다(결정 1).
- base 만 움직이고 patch-id 가 같으면: 사람 승인 **유지**, 그러나 `resultTree` 가 바뀌었으므로 검사 기록은 `STALE_TREE` → 게이트는 `RECHECK_REQUIRED` 로 HOLD(결정 5). 두 이유 코드는 서로 다르다.
- 비교할 값 중 하나라도 `"unknown"` 이면 fresh 가 아니다.

### 도장 규칙 — 초록 승격 금지 9종 (`judge.ts`)

쉽게 말해: 아래 중 하나라도 걸리면 `HOLD`. "모름"도 걸린 것으로 친다.

| # | `HoldReason` | 데이터로는 |
|---|---|---|
| ① | `NO_EVIDENCE` | `requiredScopes` 중 하나에 맞는 검사 기록이 없음, 또는 `result` 가 `"passed"` 가 아님 |
| ② | `OTHER_TREE` | 검사 기록 `subject.tree` ≠ `current.resultTree`, 또는 `"unknown"`(호스트 CI 가 다른 SHA 에서 돈 경우 포함) |
| ③ | `POLICY_UNPROTECTED` | `policy.source` 가 `"head"` 또는 `"unknown"` |
| ④ | `IDENTITY_UNVERIFIED` | 검사 러너·검토자·답한 사람의 `identityVerified !== true` |
| ⑤ | `NO_REPORT_OR_ZERO_RUN` | `report.parsed !== true`, `counts` 가 `"unknown"`, `run === 0`, `run < minRun`, `skipped > maxSkipped` (0a-1 E1) |
| ⑥ | `MASKED_FAILURE` | `maskedFailures` 가 `"unknown"` 또는 1 이상, 또는 `commands` 중 `exitCode ≠ 0`/`"unknown"` 인데 `result: "passed"` (0a-1 E2) |
| ⑦ | `AI_NOT_APPROVAL` | AI 리뷰만 있고(지적 0건 포함) `approve` 인 사람 검토·`answer-received` 가 없음. AI 기록은 `judgeEvidence` 로 넣어도 늘 HOLD |
| ⑧ | `DIRTY_WORKTREE` | `worktree.clean !== true` 또는 `strayPaths` 가 비어 있지 않음 |
| ⑨ | `STALE` | `freshnessOf` 가 fresh 가 아님(위 표) |

그 밖의 게이트 이유(consensus-v0.5 4장 그대로): `AI_REVIEW_FAILED`(실패·중단은 성공 아님, 사람 검토 기록도 없을 때), `REQUIRED_FINDING_OPEN`(필수 지적 미해결), `REJECTED`(거절 결정), `RECHECK_REQUIRED`(결정 5), `TARGET_MOVED`(`expectedTargetOid` 불일치 여부는 호출자가 재조회해 `current` 로 넘긴 값 기준). 게이트 PASS 조건: 필수 검사 전부 PASS + (성공 AI 리뷰 또는 사람 검토 기록) + 필수 지적 해결/수용 + 최신 `approve`/`answer-received`.

### 예제 3건 (`test/contract/fixtures/*.json`)

쉽게 말해: 같은 양식을 네 동네에서 채워 본다. 폐쇄망은 git만과 모양이 똑같아 한 장으로 둘 다 보인다.

파일 모양: `{ "env": "...", "note": "...", "records": { "change": …, "checks": […], "aiReviews": […], "humanReviews": […], "decisions": […], "gate": …, "observation": MergeObservation | null }, "expect": { "gate": "PASS" | "HOLD", "reasons": [...] } }`. `note`·`env`·`expect` 는 fixture 겉봉 칸이고 계약 기록 안에는 없다.

| 파일 | 채우는 값 | 기대 |
|---|---|---|
| `github-c1.json` | 0a-1 C1 **실측값**: 루트 커밋 `b8c613de37abba9c9bd1c714e60b345754fa988b`, base `37e52a79aa203c7ed6edb1a5a25d347c49924f3f`(tree `805eb80460e46ff18f11f83e6c44816965fa2a55`), head `3ad19f39403ddbf58eb9568c929b7ed2776d91de`(tree `269805fedb31a249a62f6265b409b5ff0b3bfa0f`), patch-id `5d6c7916636892f56156cf8f40fa67e5cc44e45b`, `adapter` 에 PR 15, **결정 이벤트 1건**(`answer-received`, `adapter` 에 GitHub 코멘트 `HostAnswerRef` — 0a-1 에는 사람 결정이 없었으므로 **예시값**이며 `note` 에 그렇게 적는다), `observation: null`(PR 은 머지 없이 닫힘), 검사 기록은 `docs/experiments/0a-1/runs/C1/checks.json` 의 test check run(`109761270706`, app `15368`, 완료 시각 `2026-09-30T06:01:16Z`)을 `provenance: "host-reported"` 로. 호스트가 주지 않는 `report.counts`·`maskedFailures` 는 `"unknown"` | `HOLD` — 이유에 `NO_REPORT_OR_ZERO_RUN`·`MASKED_FAILURE` (GitHub 초록 check 하나로는 Orbit 도장이 안 찍힌다는 걸 보인다) |
| `gitlab-legacy.json` | GitLab 8.11 미만: `kind: "local-review-request"`, `adapter` 는 `{ host: "gitlab", apiVersion: "unknown", mergeRequestIid: "unknown", … }`, 호스트 CI 결과 없음. 로컬 검사 기록(`self-reported`, TAP 파싱·건너뜀 0)·AI 리뷰 `not-run`·사람 검토 `approve`·답 접수·**머지 관측 1건**(로컬 목표 브랜치 fast-forward, 경로 `orbit-merge`) | `PASS` |
| `git-only-airgap.json` | `hostUrl: null`, `adapter: null`, 로컬 검사·로컬 AI 리뷰(지적 0건)·사람 답 접수·**머지 관측 1건**(로컬 병합 커밋, 합쳐진 tree 포함). 두 환경(git만·폐쇄망) 이름을 `env` 에 함께 적는다 | `PASS`. 같은 파일에서 사람 답을 뺀 변형은 테스트 안에서 만들어 `HOLD`(`AI_NOT_APPROVAL`) |

gitlab-legacy·git-only-airgap 의 OID 는 실측이 아닌 예시값(40자 hex)이며 `note` 에 그렇다고 적는다. 시각이 필요하면 `2026-09-30T11:00:00Z`.

### 문서 (`docs/contract-v0.md`)

계약 해설 한 장. 절마다 표식을 단다: `<!-- sec:unknown -->`(unknown 과 null 의 차이: `"unknown"` = 호스트·도구가 알려 주지 않음, `null` = 그 칸이 해당 없음), `<!-- sec:provenance -->`(이름표 5개와 표시 문구, 점수 없음), `<!-- sec:prtruth -->`(PRTruth 는 GitHub 전용 선택 증거), `<!-- sec:projection -->`(카드·답은 결정 기록의 투영·입력, 원본은 Orbit 결정 이벤트), `<!-- sec:environments -->`(네 환경 예제와 결손 칸 표 — consensus-v0.5 7장 인용).

### 테스트 (`test/contract/*.test.ts`)

| 파일 | 담는 것 | 테스트 수 하한 |
|---|---|---|
| `invariants.test.ts` | 9종마다 1개 이상: 나머지는 모두 PASS 조건인 기준 입력에서 하나만 깨뜨려 `HOLD` + 해당 `HoldReason` 을 단언. 기준 입력이 PASS 인 것도 1개 | 10 |
| `freshness.test.ts` | amend(같은 tree 새 커밋) 유지·커밋 목록 이어 붙음 / tree 변경 → 검사·AI·결정 만료 / base 이동 + 같은 patch-id → 승인 유지·`RECHECK_REQUIRED` / patch-id 변경 → 승인 만료 / 정책 변경 → 전부 만료 / unknown 비교 → not fresh | 6 |
| `validate.test.ts` | 이름이 `reject:` 로 시작하는 거부 케이스: 짧은/대문자 OID, 이름표 5개 밖 값, `score` 같은 모르는 키, `schemaVersion` 누락, `answer-received` 에 `target` 누락, `adapter` 에 없는 host, 머지 관측의 짧은 OID·목록 밖 경로 값. 통과 케이스 몇 개(머지 관측 통과 1개 포함) | reject 7 |
| `host-neutral.test.ts` | `types.ts`·`validate.ts`·`freshness.ts`·`judge.ts` 원문에 `/pull.?request\|check.?run\|reaction\|merge.?request\|\bPR\b\|\bMR\b/i` 가 0건, `adapter.ts` 에는 있음 | 2 |
| `examples.test.ts` | fixture 3개를 `parse*` 로 통과시키고(`observation` 이 있으면 `parseMergeObservation`) `judgeMergeGate` 결과가 `expect` 와 같음 + git-only 변형 HOLD + github-c1 에 결정 이벤트(GitHub `HostAnswerRef`)가 1건 이상 있고 `observation` 은 null + gitlab-legacy·git-only 의 머지 관측 통과 | 6 |

## 작업 항목

레인 2개. 파일 소유는 겹치지 않는다.

### 레인 `core` (opus) — 소유 `src/contract/**`, `test/contract/invariants.test.ts`, `test/contract/freshness.test.ts`, `test/contract/validate.test.ts`, `test/contract/host-neutral.test.ts`
1. `types.ts`·`adapter.ts` 를 위 "양식 모양" 그대로 쓴다(필드 이름 변경 금지 — 바꿔야 하면 예제 레인과 이 가이드를 같이 고친다).
2. `validate.ts`: 작은 검사 함수(`isOid`, `isIso`, `isOrUnknown` …) + 기록별 `parse*`. 모르는 키 거부.
3. `freshness.ts`·`judge.ts`: 기본 `HOLD`, 조건이 모두 명시적으로 참일 때만 `PASS`. 문자열 `"HOLD"` 는 판정 기본값으로 `judge.ts` 에 그대로 쓴다(D7 주입 프로브가 이 글자를 찾는다).
4. 네 테스트 파일.

### 레인 `examples` (sonnet) — 소유 `test/contract/fixtures/**`, `test/contract/examples.test.ts`, `docs/contract-v0.md`
1. fixture 3개를 "양식 모양" 필드 이름으로 채운다. GitHub 값은 위 표의 실측값과 `runs/C1/checks.json` 에서만 가져온다(지어내지 않는다).
2. `docs/contract-v0.md` 5개 절.
3. `core` 가 끝난 뒤 `examples.test.ts` 를 쓰고 돌린다.

### 레인 경계
- `examples` 가 부르고 `core` 가 받는 지점: `src/contract/validate.ts` 의 `parseChange`·`parseCheckReceipt`·`parseAiReview`·`parseHumanReview`·`parseDecisionEvent`·`parseMergeGateInput`·`parseMergeObservation`, `src/contract/judge.ts` 의 `judgeMergeGate`.
- 데이터 약속: 이 가이드의 "양식 모양" 코드 블록이 두 레인의 공통 원본이다.
- 순서: fixture·문서는 `core` 와 병렬, `examples.test.ts` 실행은 `core` 완료 뒤.

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|---|---|---|---|---|
| D1 | 타입 검사가 통과한다 | `node -e "const r=require('child_process').spawnSync('npx',['tsc'],{shell:true,stdio:'inherit'});console.log(r.status===0?'TYPECHECK_OK':'TYPECHECK_FAIL')"` | `TYPECHECK_OK` | 아니오 |
| D2 | 초록 승격 금지 9종 + 기준 PASS 가 실제로 돈다 | `npx tsx --test --test-reporter=tap test/contract/invariants.test.ts` | `# pass N`(N≥10), `# fail 0`, `# skipped 0` | 아니오 |
| D3 | 유효기간 규칙(tree 기준·patch-id 승인 유지·재검사 분리)이 돈다 | `npx tsx --test --test-reporter=tap test/contract/freshness.test.ts` | `# pass N`(N≥6), `# fail 0` | 아니오 |
| D4 | **거부**: 잘못된 OID·이름표 밖 값·점수 칸·필수 칸 누락·잘못된 머지 관측이 거부된다 | `npx tsx --test --test-reporter=tap --test-name-pattern=reject test/contract/validate.test.ts` | `# pass N`(N≥7), `# fail 0` | 아니오 |
| D5 | 예제 3건(GitHub·구버전 GitLab·git만/폐쇄망)이 검사기를 통과하고 판정이 기대와 같다, GitHub 예제에 결정 이벤트가 있고 구버전 GitLab·git만 예제의 머지 관측도 검사기를 통과한다 | `npx tsx --test --test-reporter=tap test/contract/examples.test.ts` | `# pass N`(N≥6), `# fail 0` | 아니오 |
| D6 | 핵심 파일에 GitHub/GitLab 이름이 없다 | `npx tsx --test --test-reporter=tap test/contract/host-neutral.test.ts` | `# pass N`(N≥2), `# fail 0` | 아니오 |
| D7 | **위반 주입**: 판정 기본값 `"HOLD"` 를 `"PASS"` 로 바꾸면 불변식 테스트가 실패한다(사본 복구) | 사이드카 probe 원문(`judge.ts` 를 `.bak` 로 복사 → 치환 → 테스트 → `.bak` 를 되돌림, 토큰 없으면 종료 코드 2) | `INJECTION_FIRED` | 아니오 |
| D8 | 런타임 의존성 0, JSON Schema 파일 없음 | `node -e` 로 `package.json` 의 `dependencies` 와 `src/contract/*.schema.json` 확인 | `NO_RUNTIME_DEPS` | 아니오 |
| D9 | 계약 문서에 필수 절 5개가 있다 | `node -e` 로 `docs/contract-v0.md` 의 표식 5개 확인 | `DOC_SECTIONS 5/5` | 아니오 |
| D10 | 전체 테스트가 함께 돈다 | `npx tsx --test --test-reporter=tap "test/**/*.test.ts"` | `# pass N`(N≥32), `# fail 0` | 아니오 |
| D11 | 뒤 이슈(ORB-3·6·12·13·14)가 얹힐 필드 이름·필수/선택 구분을 사용자가 읽고 승인했다 | — | 사용자 확인 | 예 |

> 구현 중 보정: 테스트 프로브(D2~D6·D10)는 게이트가 실행 건수를 읽을 수 있게 TAP 요약 `# tests N` 을 `tests=N` 한 줄로도 찍는 `node -e` 래퍼로 감쌌다(기대값·하한은 그대로). 정본은 상태 JSON 의 DoD probe 원문이다.

## 리스크

쉽게 말해: 이 양식은 뒤에 오는 모든 이슈의 바닥이라, 한번 굳으면 고치기 비싸다.

| 되돌리기 비싼 결정 | 영향 | 완화 |
|---|---|---|
| 필드 이름·필수/선택 구분 | ORB-3·6·12·13·14 와 저장된 기록이 모두 이 모양에 얹힘 | 모든 기록에 `schemaVersion: 0`, 모르는 키 거부로 조용한 드리프트 차단, D11 사용자 검토 뒤 확정 |
| 호스트 이름이 핵심 칸으로 샘 | 인수조건 1 위반, GitHub 전제 재발 | 호스트 칸을 `adapter.ts` 한 파일로 격리, D6 원문 스캔 테스트 |
| tree 기준 만료(결정 1)·patch-id 승인 유지(결정 5) | 틀리면 오래된 승인이 새 코드에 적용됨 | "승인 만료"(`STALE_PATCH`)와 "재검사 필요"(`RECHECK_REQUIRED`)를 다른 코드로 분리, 비교값에 `"unknown"` 이 있으면 not fresh, D3 |
| fail-closed 판정 | 한 곳이라도 기본값이 PASS 면 게이트가 뚫림 | 기본 `"HOLD"`, 9종 각각 단독 테스트(D2), 주입 프로브로 테스트가 실제로 잡는지 확인(D7) |
| 루트 커밋 1개로 저장소 식별(결정 2) | 루트가 여럿인 repo 에서 다른 저장소로 오인 | 계약은 등록 때 고정한 `rootCommit` 하나만 담고, "그 루트가 이력에 남아 있는지" 확인은 git 을 부르는 ORB-3·6 에 넘긴다(범위 밖에 명시) |
| 이름표 5개(결정 3) | 바꾸면 화면(D-022)·판정이 함께 깨짐 | 리터럴 유니온 + 검사기 거부(D4), 점수 칸 거부 |
| 나중 JSON Schema 전환(결정 4) | 클래스·함수형 값이 섞이면 옮기기 어려움 | 타입은 별칭·리터럴 유니온·평범한 객체만, 예제는 JSON |
| GitHub 예제의 host CI 가 HOLD 로 나옴 | "GitHub 초록인데 왜 막히냐"는 오해 | 의도된 결과(0a-1 E1·E2 교훈)임을 `docs/contract-v0.md` `sec:environments` 에 적는다. 호스트 초록은 `호스트 보고` 이름표로 보이되 도장은 로컬 검사가 찍는다 |
