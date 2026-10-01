# 아키텍처

> 참조 시점: `src/` 에 파일을 추가하거나, 계약 위에 기록 저장·화면·머지 명령을 얹을 때(ORB-3·6·12~15)
> 갱신 트리거: `src/` 에 새 디렉토리·모듈이 생길 때, 계약 파일 사이 import 방향이 바뀔 때

## 개요
- 스캔 경로: `src/contract/*.ts`, `src/runner/*.ts`, `src/cli/*.ts`(결정 카드 포함), `src/version.ts`, `package.json`, `tsconfig.json`, `docs/planning/debate/consensus-v0.5.md`
- 코드는 두 층이다. **계약 v0**(`src/contract/`)는 기록을 디스크에 쓰지 않고, git 을 실행하지 않고, 네트워크를 쓰지 않는 순수 함수 묶음이다. 그 바깥에 **검사 러너·CLI**(`src/runner/`·`src/cli/`, ORB-3)가 git·프로세스·파일을 만지며 계약 양식을 채운다 — 자세한 규칙은 [runner.md](runner.md).
- 변경(change)의 주소는 **저장소 identity(루트 커밋 + 로컬 이름) + base/head commit + head tree** 다. 호스트 번호(PR·MR)는 선택 칸 `adapter` 에만 있다.
- 증거 세 종류를 섞지 않는다: 로컬 검사 기록(자기 신고) / 로컬 AI 리뷰(제안, "지적 없음" ≠ 승인) / 사람 결정. 호스트 CI 는 선택 원천(`host-reported`).

## 아키텍처
```mermaid
graph LR
  types[types.ts] --> validate[validate.ts]
  adapter[adapter.ts] --> types
  adv[adapter-validate.ts] --> validate
  types --> freshness[freshness.ts]
  freshness --> judge[judge.ts]
  types --> judge
```

| 파일 | 책임 | 공개 API |
|------|------|---------|
| `src/contract/types.ts` | 양식 전부, `PROVENANCE_LABEL`(이름표 5개 표시 문구), `HoldReason`·`StaleReason` | 타입, `PROVENANCE_LABEL` |
| `src/contract/adapter.ts` | 호스트 전용 칸 `HostChangeRef`·`HostEvidenceRef`(PRTruth 포함)·`HostAnswerRef` | 타입 |
| `src/contract/adapter-validate.ts` | 호스트 칸 검사 규칙을 **데이터 표**로 | `*_REF_VARIANTS` |
| `src/contract/validate.ts` | 입력 `unknown` → 타입 붙은 값, 실패 시 `ContractError(path)` | `parseChange` 외 6개, `isOid`·`isIso` |
| `src/contract/freshness.ts` | 기록이 아직 유효한가, head 관측 | `observeHead`, `freshnessOf`, `sameRepo` |
| `src/contract/judge.ts` | 도장 판정(기본 HOLD) | `judgeEvidence`, `judgeMergeGate` |
| `src/runner/*.ts` | 승인 repo·정책·임시 worktree 검사·TAP 해석·영수증 저장·상태 판정·비밀 가리기, 로컬 AI 리뷰(에이전트 프로파일·답 해석·기록·상태). 계약을 **가져다 쓰기만** 하고 고치지 않는다 | `runCheck`, `statusOf`, `parsePolicy`, `runReview`, `reviewStatusOf` 외 |
| `src/runner/decisions.ts`·`card.ts` | 결정 카드(ORB-6): 증거에서 카드 화면을 만들고 답을 접수·적용하는 상태기계, 서랍 `.git/orbit/decisions/`. 계약 `DecisionEvent`·`freshnessOf` 를 그대로 쓴다 | `issueCard`, `receiveAnswer`, `applyAnswer`, `loadEffectiveDecisionEvents`, `assessCard` |
| `src/cli/main.ts`·`card.ts`·`common.ts` | `orbit repo·policy·check·review·card` 명령과 종료 코드(0·1·2·64). `bin/orbit.mjs` 가 `run.ts` 를 타입 지우기로 실행 | `main(argv, io)` |

## 핵심 패턴
호스트 이름을 모르는 검사기 — `validate.ts` 는 표만 읽는다:
```ts
// src/contract/adapter-validate.ts
export const CHANGE_REF_VARIANTS: readonly Variant[] = [
  { tag: { host: "github" }, fields: { repo: "string", pullRequest: "int" } },
  { tag: { host: "gitlab" }, fields: { apiVersion: GITLAB_API, project: "string", mergeRequestIid: "int|unknown" } },
];
```
새 호스트를 붙일 때(예: Bitbucket)는 `adapter.ts` 타입 + `adapter-validate.ts` 표 한 줄씩만 늘린다. 핵심 4개 파일은 건드리지 않는다.

선택 기준:
- 호스트에서만 의미 있는 값 → `adapter.ts`(+ 표)
- 어느 환경에서나 의미 있는 값 → `types.ts`, 호스트가 안 주면 `"unknown"`
- 해당 없는 칸 → `null` (`"unknown"` 과 다르다)

## 의존성 & 관계
- import 는 확장자 포함(`./types.ts`), `allowImportingTsExtensions` + `noEmit` — 빌드 산출물 없이 `tsx` 로 실행
- 뒤 이슈가 얹히는 자리:
  - ORB-3(완료): git 을 실행해 tree OID·`git patch-id --verbatim`·루트 커밋을 구해 `Change`·`Current` 를 채우고, `CheckReceipt` 를 `.git/orbit/receipts/` 에 저장한다
  - ORB-6(완료): 결정 카드·접수/적용 상태기계를 같은 서랍(`.git/orbit/decisions/`)에 저장, 중복 거부·tree 만료. 게이트 입력은 `loadEffectiveDecisionEvents`(적용된 답만)
  - ORB-13(완료): 고정 diff 를 에이전트 CLI 에 읽기만 시켜 `AiReview` 를 `.git/orbit/reviews/` 에 저장하고 `reviewStatusOf` 로 상태를 낸다 / ORB-12: 위임한 에이전트 결과를 `CheckReceipt` 로
  - ORB-14: `PROVENANCE_LABEL` 로 이름표 표시, 결정 카드 상태기계를 웹 답에 재사용 / ORB-15: `judgeMergeGate` 로 머지 명령 fail-closed 강제, `MergeObservation` 기록, AI 지적 `resolution` 절차

## 변경 시 주의사항
- NEVER 핵심 4파일(`types`·`validate`·`freshness`·`judge`)에 호스트 단어 — `test/contract/host-neutral.test.ts` 정규식 `/pull.?request|check.?run|reaction|merge.?request|\bPR\b|\bMR\b/i`
- NEVER 필드 이름을 조용히 바꾸지 않는다 — 모든 기록에 `schemaVersion: 0`, 모르는 키는 거부. 바꾸면 fixture·`docs/contract-v0.md`·dev-guide 를 같이 고친다
- NEVER 계약 안에서 파일·git·네트워크를 부르지 않는다 — 그건 바깥 층(`src/runner/`)의 일
- 사이드이펙트: `types.ts` 변경은 `validate.ts`(스펙 객체)·fixture 3건·`helpers.ts` 기준 입력에 동시에 퍼진다
