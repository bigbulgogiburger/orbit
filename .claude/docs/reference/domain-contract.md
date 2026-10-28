# 도메인: 계약 v0 규칙 (유효기간·도장 판정·검사기)

> 참조 시점: `freshness.ts`·`judge.ts`·`validate.ts` 를 고치거나, 계약 기록을 만들어 넣는 코드(ORB-3·6·12~15)를 쓸 때
> 갱신 트리거: 판정·유효기간 규칙이 바뀔 때, Codex 검토가 새 반례를 찾았을 때, 확정 결정(이슈 상태·decisions.md)이 바뀔 때

- 스캔 경로: `src/contract/*.ts`, `test/contract/*.test.ts`·`helpers.ts`·`fixtures/*.json`, `docs/contract-v0.md`(사람용 해설), `docs/ORB-2·11-dev-guide.md`
- 판정을 부르는 쪽: `runner/status.ts`·`review-status.ts`(`judgeEvidence`·`freshnessOf`), `merge/gate.ts`(`judgeMergeGate`) — 계약은 아무것도 import 하지 않는다

## 목차
1. 확정 결정 5건 · 2. 이름표 · 3. 유효기간 · 4. 도장 규칙 · 5. 승인·거절 · 6. 검사기 · 7. NEVER

## 1. 확정 결정 (ORB-11 grill, 2026-09-30)
| # | 결정 |
|---|------|
| 1 | 만료는 **내용(tree) 기준**. amend 로 커밋만 바뀌면 유지하고 새 OID 를 `head.commits` 끝에 붙인다 |
| 2 | 저장소 identity = 등록 때의 **루트 커밋 OID + 로컬 이름**, 호스트 URL 은 선택 |
| 3 | 출처 이름표 5종, 점수·등급 없음 |
| 4 | TS 타입 + 직접 쓴 검증, JSON Schema 는 D-018 공개 키트 때 |
| 5 | base 이동 + 같은 patch-id → 사람 승인 유지, 게이트는 합친 결과로 재검사(`RECHECK_REQUIRED`). patch-id 바뀌면 승인 만료 |

## 2. 출처 이름표 (`types.ts` `PROVENANCE_LABEL`)
`self-reported` 직접 실행·자기 신고 / `host-reported` 호스트 보고 / `ai-suggested` AI 제안·확인 필요 / `human-decision` 사람 결정 / `unverified` 미확인.
`"unknown"` = 호스트·도구가 알려 주지 않음, `null` = 해당 없음. 둘 다 PASS 로 가지 않는다.

## 3. 유효기간 (`src/contract/freshness.ts`)
| 기록 | 같아야 유효 | 이유 코드 |
|------|------------|----------|
| 검사 기록 | `subject.tree` = `current.resultTree`, 정책 fingerprint | `STALE_TREE` / `STALE_POLICY` |
| AI 리뷰 | tree = `current.headTree`, diff·지침 fingerprint | `STALE_TREE` / `STALE_DIFF` / `STALE_INSTRUCTIONS` |
| 사람 검토·결정 답 | patch-id, 정책 fingerprint, 카드 버전 + **base 가 그대로면 tree 도** | `STALE_PATCH` / `STALE_POLICY` / `STALE_CARD` / `STALE_TREE` |

- 순서: 저장소 다름(`sameRepo` = rootCommit **와** localName) → `STALE_TREE`, 비교값에 `"unknown"` → `STALE_UNKNOWN`, 그 뒤 표 순서
- 사람 승인이 patch-id 로 이어지는 건 **base 가 움직였을 때뿐**(`approvalPairs`). patch-id 는 `git patch-id --verbatim` — 기본 모드는 공백을 지워 Python 들여쓰기 변경을 같은 변경으로 본다(Codex R1 반례)
- `observeHead(change, commit, tree)`: tree 같으면 커밋을 끝으로 옮겨 붙이고(A→B→A 면 A 가 최신), 다르면 head 를 새로 잡는다. 원본 불변

## 4. 도장 규칙 (`src/contract/judge.ts`)
초록 승격 금지 9종 — 하나라도 걸리면 `HOLD`:
| # | HoldReason | 조건 |
|---|-----------|------|
| ① | `NO_EVIDENCE` | 필수 scope 의 검사 없음, `result ≠ passed`, `requiredScopes` 비어 있음 |
| ② | `OTHER_TREE` | 검사 tree ≠ `resultTree` 또는 unknown |
| ③ | `POLICY_UNPROTECTED` | `policy.source` 가 `head`·`unknown` |
| ④ | `IDENTITY_UNVERIFIED` | 러너·검토자·답한 사람 `identityVerified !== true` |
| ⑤ | `NO_REPORT_OR_ZERO_RUN` | format ≠ tap/junit, parsed ≠ true, commands 0개, counts unknown, `passed+failed+skipped ≠ run`, `run-skipped` 가 0 또는 `minRun` 미만, `skipped > maxSkipped` |
| ⑥ | `MASKED_FAILURE` | maskedFailures unknown·≥1, passed 인데 exitCode≠0 또는 failed>0 |
| ⑦ | `AI_NOT_APPROVAL` | 성공 AI 리뷰만 있고 사람 승인 없음 |
| ⑧ | `DIRTY_WORKTREE` | clean ≠ true 또는 strayPaths 있음 |
| ⑨ | `STALE` | freshness 실패, change 의 head tree·마지막 커밋·patchId 가 `current` 와 다름, patchId unknown |

그 밖: `AI_REVIEW_FAILED` `REQUIRED_FINDING_OPEN` `REJECTED` `RECHECK_REQUIRED` `TARGET_MOVED`(`expectedTargetOid ≠ current.baseCommit`) `NO_REVIEW` `NO_APPROVAL`.
PASS = 필수 검사 전부 통과 + (성공·유효 AI 리뷰 또는 유효 사람 검토) + 필수 지적 해결 + 유효 승인 + 이유 0개.
```ts
// src/contract/judge.ts — D7 위반 주입이 이 "HOLD" 를 "PASS" 로 바꿔 불변식 테스트가 깨지는지 본다
function verdictOf(found: ReadonlySet<HoldReason>): Verdict {
  let verdict: Verdict["verdict"] = "HOLD";
  if (found.size === 0) verdict = "PASS";
```

## 5. 승인·거절 (Codex 반례로 굳은 규칙)
- 답 문구는 `"approve"`·`"reject"` 만 안다. 자유 문구는 승인이 아니다
- 카드 최신 버전은 **`card-issued` 로만** 정한다. 답은 발급된 그 버전·같은 대상(`sameTarget`)·만료 안 됨일 때만 유효
- 승인에 쓰는 답은 **카드별 가장 늦은 유효 답 하나**
- 사람 검토는 `checkReceiptIds` 가 비어 있지 않고 **이 변경의 검사 기록을 모두 가리킬 때만** 리뷰·승인으로 쓴다(`reviewHumans`). 거절은 참조 없이도 막는다
- 유효한 거절은 **같은 이름의, 더 늦은, 신원 확인된** 유효 승인(사람 검토 또는 카드 최신 답)만 뒤집는다
- 검사·리뷰는 `changeId === change.id` 인 것만 쓴다

## 6. 검사기 (`src/contract/validate.ts`)
- `obj(spec)`: 모르는 키·빠진 칸 모두 거부. `ContractError.path` 에 `checks[0].subject.tree` 같은 경로
- OID = 40·64자 소문자 hex, 시각 = ISO 8601, 개수 = 0 이상 정수, `checkedScope`·id·이름 = 빈 문자열 거부
- `adapter` 가 있는 `CheckReceipt` 는 `host-reported` 여야 한다

## 7. NEVER
- NEVER 판정 기본값을 PASS 로, 또는 `"unknown"` 을 통과로 해석
- NEVER 시각만 보고 최신 기록을 고르기(신원·유효성 먼저) — R2 BLOCKER 재발
- NEVER 답·기록이 스스로 선언한 값(카드 버전 등)을 기준으로 쓰기 — 발급 기록에서 읽는다
- NEVER 결정 5 예외(patch-id 로 승인 유지)를 base 가 안 움직인 경우까지 넓히기
