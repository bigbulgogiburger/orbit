# 도메인: 계약 v0 규칙 (유효기간·도장 판정·검사기)

> 참조 시점: `freshness.ts`·`judge.ts`·`validate.ts`·`adapter*.ts` 를 고치거나, 계약 기록을 만들어 넣는 코드(ORB-3·6·12~15, 머지 게이트 입력)를 쓸 때
> 갱신 트리거: 판정·유효기간 규칙이 바뀔 때, Codex 검토가 새 반례를 찾았을 때, 확정 결정(이슈 상태·decisions.md)이 바뀔 때, 계약을 부르는 쪽이 늘거나 승인 효력을 거르는 자리가 옮겨질 때

- 스캔 경로: `src/contract/*.ts`(`types`·`validate`·`freshness`·`judge` + 호스트 칸 `adapter`·`adapter-validate`), `test/contract/*.test.ts`·`helpers.ts`·`fixtures/*.json`(`git-only-airgap`·`github-c1`·`gitlab-legacy`), `docs/contract-v0.md`(사람용 해설), `docs/ORB-2·11-dev-guide.md`
- 계약은 `src/contract/` 밖을 import 하지 않는다(안에서는 모두 `types.ts` 를 쓰고, 그 밖에 `types.ts` → `adapter.ts`, `validate.ts` → `adapter-validate.ts`, `judge.ts` → `freshness.ts`). 디스크·git·네트워크·시계를 모르는 순수 함수다
- 판정을 부르는 쪽(2026-11-26 grep):
  - `judgeEvidence`: `runner/check.ts`(영수증 판정)·`runner/status.ts`·`web/provenance.ts`(출처별 근거 - 미입증 이유를 사람 말로)
  - `judgeMergeGate`: `merge/gate.ts` 하나(적용된 답만 거른 입력)
  - `freshnessOf`·`sameRepo`: `runner/status.ts`·`review-status.ts`·`review-profile.ts`·`card.ts`·`decisions.ts`·`merge/gate.ts`·`cli/main.ts`(`sameRepo` 만: `runner/deploy-evidence.ts`)
  - 검사기 `parse*`: `runner/store.ts`·`decisions.ts`·`human-reviews.ts`·`deploy-evidence.ts`·`merge/records.ts`(`parseMergeObservation`)·`tracker/hostchange.ts`, `isIso`: `runner/resolutions.ts`

## 목차
1. 확정 결정 5건 · 2. 이름표 · 3. 유효기간 · 4. 도장 규칙 · 5. 승인·거절 · 6. 검사기 · 7. 고르는 기준 · 8. NEVER

## 1. 확정 결정 (ORB-11 grill, 2026-09-30)
| # | 결정 |
|---|------|
| 1 | 만료는 **내용(tree) 기준**. amend 로 커밋만 바뀌면 유지하고 새 OID 를 `head.commits` 끝에 붙인다 |
| 2 | 저장소 identity = 등록 때의 **루트 커밋 OID + 로컬 이름**, 호스트 URL 은 선택 |
| 3 | 출처 이름표 5종, 점수·등급 없음 |
| 4 | TS 타입 + 직접 쓴 검증, JSON Schema 는 D-018 공개 키트 때 |
| 5 | base 이동 + 같은 patch-id → 사람 승인 유지, 게이트는 합친 결과로 재검사(`RECHECK_REQUIRED`). patch-id 바뀌면 승인 만료 |

## 2. 출처 이름표 (`types.ts:14` `PROVENANCE_LABEL`)
`self-reported` 직접 실행·자기 신고 / `host-reported` 호스트 보고 / `ai-suggested` AI 제안·확인 필요 / `human-decision` 사람 결정 / `unverified` 미확인.
`"unknown"` = 호스트·도구가 알려 주지 않음, `null` = 해당 없음. 둘 다 PASS 로 가지 않는다.

## 3. 유효기간 (`src/contract/freshness.ts`)
| 기록 | 같아야 유효 | 이유 코드 |
|------|------------|----------|
| 검사 기록 | `subject.tree` = `current.resultTree`, 정책 fingerprint | `STALE_TREE` / `STALE_POLICY` |
| AI 리뷰 | tree = `current.headTree`, diff·지침 fingerprint | `STALE_TREE` / `STALE_DIFF` / `STALE_INSTRUCTIONS` |
| 사람 검토·결정 답 | patch-id, 정책 fingerprint, 카드 버전 + **base 가 그대로면 tree 도** | `STALE_PATCH` / `STALE_POLICY` / `STALE_CARD` / `STALE_TREE` |

- 순서: 저장소 다름(`sameRepo` = rootCommit **와** localName, `freshness.ts:20`) → `STALE_TREE`, 비교값에 `"unknown"` → `STALE_UNKNOWN`, 그 뒤 표 순서. 타입 밖 이름표도 `STALE_UNKNOWN`
- `expired` 이벤트 자체는 유효한 승인이 아니다(그 이벤트의 `reason` 을 그대로 돌려줌)
- 사람 승인이 patch-id 로 이어지는 건 **base 가 움직였을 때뿐**(`approvalPairs`, `freshness.ts:62`). patch-id 는 `git patch-id --verbatim` - 기본 모드는 공백을 지워 Python 들여쓰기 변경을 같은 변경으로 본다(Codex R1 반례)
- `observeHead(change, commit, tree)`(`freshness.ts:10`): tree 같으면 커밋을 끝으로 옮겨 붙이고(A→B→A 면 A 가 최신), 다르면 head 를 새로 잡는다. 원본 불변

## 4. 도장 규칙 (`src/contract/judge.ts`)
초록 승격 금지 9종 - 하나라도 걸리면 `HOLD`:
| # | HoldReason | 조건 |
|---|-----------|------|
| ① | `NO_EVIDENCE` | 필수 scope 의 검사 없음, `result ≠ passed`, `requiredScopes` 비어 있음 |
| ② | `OTHER_TREE` | 검사 tree ≠ `resultTree` 또는 unknown |
| ③ | `POLICY_UNPROTECTED` | `policy.source` 가 `protected-base`·`user-pinned` 가 아님(`head`·`unknown`) |
| ④ | `IDENTITY_UNVERIFIED` | 러너·검토자·답한 사람 `identityVerified !== true`(승인이 있어도 신원 확인된 승인이 하나도 없음, AI 리뷰 없이 사람 검토만인데 확인된 검토자 없음) |
| ⑤ | `NO_REPORT_OR_ZERO_RUN` | format ≠ tap/junit, parsed ≠ true, commands 0개, counts unknown, `passed+failed+skipped ≠ run`, `run-skipped` 가 0 또는 `minRun` 미만, `skipped > maxSkipped` |
| ⑥ | `MASKED_FAILURE` | maskedFailures unknown·≥1, passed 인데 exitCode≠0 또는 failed>0 |
| ⑦ | `AI_NOT_APPROVAL` | 성공 AI 리뷰만 있고 사람 승인 없음. 검사 자리에 `ai-suggested` 기록이 들어와도(타입 밖 입력 방어) |
| ⑧ | `DIRTY_WORKTREE` | clean ≠ true 또는 strayPaths 있음 |
| ⑨ | `STALE` | freshness 실패, change 의 head tree·마지막 커밋·patchId 가 `current` 와 다름, patchId unknown, 저장소 다름, 승인·리뷰가 있었지만 모두 오래됨 |

그 밖: `AI_REVIEW_FAILED` `REQUIRED_FINDING_OPEN` `REJECTED` `RECHECK_REQUIRED` `TARGET_MOVED`(`expectedTargetOid ≠ current.baseCommit`) `NO_REVIEW` `NO_APPROVAL`. 이유 출력 순서는 `REASON_ORDER`(= `types.ts` 의 `HoldReason` 순서)로 결정적이다.
PASS = 필수 검사 전부 통과 + (성공·유효 AI 리뷰 또는 유효 사람 검토) + 필수 지적 해결 + 유효 승인 + 이유 0개.
```ts
// src/contract/judge.ts:26 - D7 위반 주입이 이 "HOLD" 를 "PASS" 로 바꿔 불변식 테스트가 깨지는지 본다
function verdictOf(found: ReadonlySet<HoldReason>): Verdict {
  let verdict: Verdict["verdict"] = "HOLD";
  if (found.size === 0) verdict = "PASS";
```
- 필수 scope 마다 이유가 0개인 검사 기록이 하나 있어야 한다. 없으면 가장 가까운(이유가 가장 적은) 기록의 이유를 보인다. 승인은 살아 있는데 합친 결과 tree 가 달라졌으면 `RECHECK_REQUIRED`(결정 5, `judge.ts:212`)
- `judgeEvidence`(`judge.ts:81`)는 검사 기록 하나만 본다 - 여기서 PASS 여도 "이 검사는 믿을 만하다" 일 뿐 리뷰·승인을 안 보므로 머지 승인과 무관하다

## 5. 승인·거절 (Codex 반례로 굳은 규칙)
- 답 문구는 `"approve"`·`"reject"` 만 안다. 자유 문구는 승인이 아니다
- 카드 최신 버전은 **`card-issued` 로만** 정한다. 답은 발급된 그 버전·같은 대상(`sameTarget`: 저장소·base·head·tree·patchId·정책 지문)·만료 안 됨일 때만 유효(`validAnswer`, `judge.ts:133`)
- 승인에 쓰는 답은 **카드별 가장 늦은 유효 답 하나**(`lastAnswer`, `judge.ts:145`)
- 사람 검토는 `checkReceiptIds` 가 비어 있지 않고 **이 변경의 검사 기록을 모두 가리킬 때만** 리뷰·승인으로 쓴다(`reviewHumans`). 거절은 참조 없이도 막는다
- 유효한 거절은 **같은 이름의, 더 늦은, 신원 확인된** 유효 승인(사람 검토 또는 카드 최신 답)만 뒤집는다
- 검사·리뷰는 `changeId === change.id` 인 것만 쓴다
- **효력은 적용된 카드 답만 - 그런데 계약은 그걸 모른다.** `judgeMergeGate` 는 `answer-received` 를 승인 후보로 읽고 `answer-applied` 는 읽지 않는다. 그래서 "접수 ≠ 적용" 은 입력을 만드는 쪽이 지킨다:
  1. `merge/gate.ts:359` 가 `loadEffectiveDecisionEvents`(`runner/decisions.ts:355`)로 **적용된 답만** 넣는다 - `answer-applied` 가 없는 `answer-received` 는 빠지고, 손상 파일이 있는 카드는 통째로 빠진다
  2. `merge/gate.ts:395` 가 검사·리뷰·사람 검토를 비우고(`requiredScopes: []`, 대상은 지금 값) 카드 답만으로 한 번 더 판정한다. 일부러 비운 칸 때문에 늘 나오는 `NO_REVIEW`·`NO_EVIDENCE` 를 뺀 나머지(`cardGap`)가 하나라도 있으면 카드 승인이 없는 것이고, 본 판정이 같은 뜻의 이유를 이미 보이지 않았으면 `NO_APPLIED_APPROVAL`(계약 밖 막힘)을 더한다. 어느 쪽이든 판정은 HOLD 다. 사람 검토 승인은 계약이 승인으로 읽으므로 이 재판정이 막는다
  - 그 밖(카드 화면·이력)은 `loadDecisionEvents` 로 전부 보이되 승인 효력 판단에 쓰지 않는다. 자세한 상태기계는 [runner.md](runner.md) "결정 카드"

## 6. 검사기 (`src/contract/validate.ts`)
- `obj(spec)`: 모르는 키·빠진 칸 모두 거부. `ContractError.path`(`validate.ts:23`)에 `checks[0].subject.tree` 같은 경로(최상위는 `""`)
- OID = 40·64자 소문자 hex(`OID_RE`), 시각 = ISO 8601(`ISO_RE` + `Date.parse` 확인), 개수 = 0 이상 정수, `checkedScope`·id·이름 = 빈 문자열 거부
- `adapter` 가 있는 `CheckReceipt` 는 `host-reported` 여야 한다(`validate.ts:215`)
- 내보내는 검사기: `parseChange`·`parseCheckReceipt`·`parseAiReview`·`parseHumanReview`·`parseDecisionEvent`·`parseMergeGateInput`·`parseMergeObservation`(병합 관측, `via`: `orbit-merge`·`direct-git`·`host`·unknown) + 작은 판별 `isOid`·`isIso`·`isUnknown`·`isOrUnknown`
- 호스트 칸: 타입은 `adapter.ts`(`HostChangeRef`·`HostEvidenceRef`·`HostAnswerRef`, GitLab `apiVersion` v3·v4·unknown), 검사 규칙은 `adapter-validate.ts` 의 데이터 표(`CHANGE_REF_VARIANTS`·`EVIDENCE_REF_VARIANTS`·`ANSWER_REF_VARIANTS`). `validate.ts` 는 이 표를 읽어 호스트 이름을 모른 채로 host·tool/kind 별로 검사한다. 호스트 칸은 늘 선택(`null` 이어도 핵심 기록이 완결)
```bash
npx tsx --test --test-reporter=tap test/contract/invariants.test.ts test/contract/host-neutral.test.ts
```

## 7. 고르는 기준
| 상황 | 쓰는 것 |
|------|--------|
| 검사 기록 하나가 믿을 만한지(영수증 상태·출처 화면) | `judgeEvidence` - 승인과 무관 |
| 병합해도 되는지 | `judgeMergeGate` - 입력은 반드시 `loadEffectiveDecisionEvents` 로 거른 결정 |
| base 가 그대로일 때 사람 승인 유효 | patch-id **와** tree 둘 다 같아야 |
| base 가 움직였을 때 사람 승인 유효 | patch-id·정책만(결정 5), 게이트는 합친 결과 tree 로 `RECHECK_REQUIRED` |
| 호스트·도구가 값을 안 줬을 때 | `"unknown"`(늘 HOLD 쪽) |
| 그 칸이 해당 없을 때 | `null` |
| 새 호스트 칸·호스트 이름이 필요할 때 | `adapter.ts`·`adapter-validate.ts` 에만 - 핵심 네 파일에는 안 넣음 |

## 8. NEVER
- NEVER 판정 기본값을 PASS 로, 또는 `"unknown"` 을 통과로 해석
- NEVER 시각만 보고 최신 기록을 고르기(신원·유효성 먼저) - R2 BLOCKER 재발
- NEVER 답·기록이 스스로 선언한 값(카드 버전 등)을 기준으로 쓰기 - 발급 기록에서 읽는다
- NEVER 결정 5 예외(patch-id 로 승인 유지)를 base 가 안 움직인 경우까지 넓히기
- NEVER `loadDecisionEvents`(접수만 된 답 포함)나 손으로 모은 결정 이벤트를 `judgeMergeGate` 에 넣기 - 계약은 `answer-applied` 를 안 보므로 접수만 된 답이 승인이 된다
- NEVER 핵심 계약 파일(`types`·`validate`·`freshness`·`judge`)에 호스트 단어(PR·check run·reaction·MR 등) - `test/contract/host-neutral.test.ts` 가 막는다
- NEVER `judgeEvidence` 의 PASS 를 머지 승인으로 쓰기 - 검사 한 장의 믿음일 뿐이다(검사 상태 `[통과]` 표시는 `runner/status.ts` 가 이것으로 정한다)
