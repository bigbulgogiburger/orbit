# ORB-5 개발 안내 — 바깥 변경(PR·MR) 받기와 출처별 근거

> 이슈 #5 "[1a] git 범위·GitHub PR·구버전 GitLab MR 입력과 로컬 리뷰/검사 출처 구별". 기준: 합의안 v0.5(`docs/planning/debate/consensus-v0.5.md` 2·5·7·9장), 계약 v0(`src/contract/`).

## 무엇을 만드나

사람이 고른 **바깥 변경**(GitHub PR · GitLab MR) 하나를 받아 **git 객체(base·head·tree)에 묶고**, 그 변경을 두고 누가 무엇을 말했는지를 **출처별로** 나눠 보인다.

| 출처(계약 `Provenance`) | 여기서 무엇 | PASS 가 될 수 있나 |
|---|---|---|
| 호스트 보고 `host-reported` | GitHub check run·commit status, GitLab pipeline·commit status (head 커밋 기준, 읽기만) | 혼자서는 아니다 — 실행 수·건너뜀·가려진 실패·실행 주체를 Orbit 이 확인하지 못한다(0a-1 의 E1·E2 교훈) |
| 직접 실행 `self-reported` | 이 PC 의 검사 영수증(같은 tree) | 계약 판정(judgeEvidence)대로 |
| AI 제안 `ai-suggested` | 고정 diff 에 대한 로컬 AI 리뷰 | 아니다 — "지적 없음"도 승인이 아니다 |
| 사람 결정 `human-decision` | git 결정 카드의 **적용된** 답 | 머지 게이트 입력 |

그리고 두 목록을 함께 보인다.
- **미입증 주장**: 호스트가 "성공"이라 했지만 Orbit 이 확인하지 못한 것 — 계약 판정 이유(실행 수 모름·가려진 실패 모름·실행 주체 모름·정책 출처 모름)를 그대로 글로.
- **빠졌을 수 있는 것**: 호스트 검사가 없음·아직 도는 중·결과 모름·필수 검사 목록(보호 규칙)을 읽지 않음·이 PC 직접 검사 없음·AI 리뷰 없음·적용된 사람 결정 없음·head 가 이 PC 에 없음·PR head 가 바뀜.

## 갈림길과 고른 것(독단·권장안 — orbit-autonomy-dev)

1. **어느 저장소의 PR 을 받나** — 그 프로젝트에 붙은 **트래커**(GitHub `owner/name` · GitLab 주소+경로)와 같은 곳의 것만. 주소를 주면 트래커와 맞는지 보고, 다르면 거절("승인되지 않은 저장소"). 숫자만 주면 그 트래커의 번호. 받는 사람은 그 프로젝트의 결정 권한(`canApprove`) — 권한 없는 유입 거절.
2. **head 커밋을 어디서** — Orbit 은 git 네트워크 명령을 쓰지 않는다(ORB-17 무텔레메트리 시험). 사용자가 이미 받아 둔 커밋만 묶는다 — 부분 복제(partial clone)면 `git --no-lazy-fetch` 로 묻는다(그냥 물으면 promisor 에서 받아 온다, Codex r1). 이 PC 의 프로젝트 저장소에 head 가 없으면 "묶지 못함"과 사용자가 직접 칠 명령(글자만, 실행 안 함)을 보인다. base 는 GitLab `diff_refs.base_sha`, GitHub 는 base 가지 끝과 head 의 merge-base(이 PC 에서) — 호스트가 알려 준 base 가 이 PC 에 없으면 묶지 않는다(이 PC 가지로 대신하면 범위가 틀어진다). 호스트가 base 를 아예 안 알려 줄 때만 이 PC 의 base 가지로 구하고 `baseFrom: "local"` 로 적는다. head 가 이름표 다른 저장소 여럿에 있으면 호스트를 원격으로 둔 저장소가 하나일 때만 묶고, 바깥 코드 판별은 그 프로젝트의 어느 저장소든(본 head 기록 repo_root null).
3. **바깥 코드 실행** — 사람이 누른 검사도 바깥 변경의 head 면 **명시적 신뢰**가 있어야 돈다. 신뢰 값은 사람이 본 그 head 커밋(40자) — 화면은 확인 창에 보인 커밋을 `trustExternal` 로, CLI 는 `--trust-external <커밋>` — 이고 검사가 실제로 쓸 커밋과 같을 때만 연다(확인 창을 보는 사이 가지가 움직이면 다시 묻는다, Codex r1). 하트비트 자동 검사·정기 점검 정책 명령은 신뢰를 줄 수 없어 늘 거절(`EXTERNAL_HEAD`·`skipped(external_head)`), 위임은 HOLD. 신뢰는 감사 `hostchange.trust`(head·tree)로 남는다. 판별은 끼우는 지점(`registerExternalHead`)으로 — runner·web 이 tracker 를 직접 부르지 않는다. 받을 때 이 PC 에 없던 head(tree 모름)는 나중에 받아 오면 그때 tree 를 구해 맞춰 본다. 호스트가 머지됐다고 알린 변경의 지금 head 는 검사할 커밋이 이 PC 의 base 가지(원격 추적·로컬)에 이미 들어 있을 때만 바깥에서 뺀다.
4. **받기·다시 읽기만으로는 아무것도 시작하지 않는다** — 알림·창구 배송·검사·리뷰·카드 없음, 틱 작업 없음(사람이 누를 때만). PR 본문·댓글은 읽지 않고, 제목은 자료(글자)로만.
5. **GitLab v3** — 확인(ORB-16) 결과가 v3 판이면 MR 을 읽지 않고 "git 범위 경로로" 안내(가져오기와 같은 규칙). v4 만 읽는다.
6. **GitHub commit status** — 계약 어댑터(`adapter.ts`)에 `github · commit-status` 증거 꼴을 더한다(Jenkins 등 옛 CI 가 이 길로 보고한다). 호스트 단어는 어댑터 파일에만.
7. **저장** — 트래커 모듈의 `host_changes` 표(한 PR/MR 한 줄, 다시 읽으면 덮어씀). 호스트 보고 증거는 계약 `CheckReceipt`(provenance host-reported) 꼴로 검사기를 거쳐 그 줄에 담는다 — 증거 서랍(receipts)에는 넣지 않는다(로컬 머지 게이트가 호스트 보고를 집지 않게).

## 끼우는 곳

- `src/contract/adapter.ts`·`adapter-validate.ts`: github commit-status.
- `src/tracker/hostchange.ts`(새): 주소 해석·트래커 맞춤·호스트 읽기(gh·GitLab REST GET)·이 PC 에 묶기·증거 만들기·표·감사, `registerExternalHead`.
- `src/core/hooks.ts`: `registerExternalHead`·`externalHeadOf`.
- `src/web/gitcards.ts` `checkNow(…, { trustExternal })`: 바깥 head 면 그 커밋을 믿는다는 값(`trustHeadOf` — 40자만) 없이는 거절.
- `src/web/provenance.ts`(새): 범위(head·base) 하나의 출처별 근거(호스트 보고 + 영수증 + AI 리뷰 + 카드) · 미입증 · 빠졌을 수 있는 것.
- API: `GET/POST /api/trackers/:id/changes` · `POST /api/host-changes/:id/refresh` · `DELETE /api/host-changes/:id` · `GET /api/projects/:id/repos/:root/provenance` · 검사 본문 `trustExternal`.
- CLI: `orbit change add|list|show|refresh|remove`.
- 화면: 트래커 줄의 "바깥 변경" 받기·목록, 저장소 변경 화면의 "출처별 근거" 판과 바깥 head 검사 확인 창.

## 시험(DoD)

- 주소·번호 해석과 트래커 맞춤(다른 저장소·다른 GitLab 거절), 권한 없는 유입 거절(API 403·CLI 없음).
- 가짜 gh·모의 GitLab 으로 호스트 보고 읽기 → 출처별 근거·미입증·빠졌을 수 있는 것, head 가 이 PC 에 없을 때·PR head 가 바뀔 때.
- 바깥 head 검사: 신뢰 없으면 거절, 신뢰하면 돈다(감사), 하트비트 자동 검사는 거절.
- 받기·다시 읽기가 알림·창구 배송·검사·두뇌 실행을 하나도 만들지 않는다.
