# ORB-242 — Orbit 으로 원격에 올린 뒤 원격 추적 가지 갱신 · 배포 카드 fetch 안내

이슈 #242 · 가지 `feat/ORB-242` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 요구
| # | 요구 | 근거 |
|---|------|------|
| R1 | Orbit 으로 push 한 직후 같은 커밋으로 배포 카드를 받으면 COMMIT_NOT_ON_REMOTE 가 나지 않는다 | 인수조건 1 |
| R2 | push 사이에 사용자가 원격 추적 가지를 바꿨으면 Orbit 은 덮어쓰지 않는다 | 인수조건 2 |
| R3 | COMMIT_NOT_ON_REMOTE 문구에 fetch 안내가 있다 | 인수조건 3 |

## 설계
- **원격 추적 가지 갱신**(`src/merge/push.ts` `trackingBefore`·`updateTracking`): push 가 `pushed`·`up-to-date`(미리 볼 때 이미 같음 포함)로 끝나면 사용자 저장소의 `refs/remotes/<원격>/<대상 가지>` 를 올린 commit 으로 — 보통 `git push` 가 하는 일. push 직전(네트워크 없는 동기 구간)에 그 ref 의 값을 읽어 두고, 끝난 뒤 `update-ref -m "orbit push" <ref> <새값> <옛값>`(없었으면 0)으로만 바꾼다 → 그 사이 바뀌었으면 덮지 않는다.
- git 처럼 `remote.<원격>.fetch` 가 기본 꼴(`+refs/heads/*:refs/remotes/<원격>/*`)일 때만 쓴다. 결과는 `merge.push` 감사의 `tracking` 칸: `updated`·`unchanged`·`moved`(사이에 바뀜)·`skipped:fetch-refspec`.
- 쓸 때는 빈 훅 폴더(`core.hooksPath`)로 저장소의 `reference-transaction` 훅이 Orbit 권한으로 돌지 않게 하고(머지 게이트와 같은 방법), 원격 추적 가지가 심볼릭 ref 면 건너뛴다(`skipped:symbolic`) + `update-ref --no-deref` — 따라가서 로컬 가지를 바꾸지 않게(Codex 리뷰 MAJOR 2건). push 하는 사이 심볼릭으로 바뀐 경우도 쓰기 직전에 다시 보고 `moved` 로 덮지 않는다(묶음 리뷰 MAJOR — 옛값 비교는 가리키는 commit 으로 통과하기 때문).
- 네트워크 git 은 그대로 깨끗한 임시 저장소에서 돈다(R3 경계). 실제 저장소에 쓰는 것은 이 ref 하나와 그 reflog 뿐 — 시험 `ORB-199-R3 실제 저장소 .git…` 을 "원격 추적 가지와 그 기록만, 올린 commit 으로" 로 좁혔다(나머지 파일은 여전히 같아야 하고, 실패·시간 초과 때는 원격 추적 가지를 만들지 않아야 한다 — 단언을 더함).
- **fetch 안내**(`src/deploy/card.ts` `notOnRemote`): 카드 발급(`gitSnapshot`)·최종 확인(`finalGit`) 문구 `COMMIT_NOT_ON_REMOTE: 원격에 올라가지 않은 커밋일 수 있어요 — 원격에 올렸는데도 이 말이 나오면 터미널에서 \`git fetch <원격>\` 한 뒤 다시 해 주세요`. 배포 상태 화면(`ui/src/components/deploy.tsx`)도 같은 안내. Orbit 이 몰래 fetch 하지 않는다(네트워크·자격).
- 배포 변이 프로브(`test/deploy/mutations.probe.ts` `deploy-remote-ref`)의 `from` 글자를 바뀐 줄로 맞췄다(같은 단언, 약화 아님 — 단독 실행에서 이 항목 통과).

## 시험
- `test/merge/push.test.ts` — Orbit push 직후 원격 추적 가지 = 병합 commit, 배포 `gitSnapshot` 이 통과(전에는 fetch 안내 문구로 막힘), 감사 `tracking:updated` / 원격 pre-receive 훅이 push 도중 사용자 저장소의 원격 추적 가지를 옮기면 `moved`·덮지 않음, 이미 올라감이면 맞춤·다시는 `unchanged`, fetch 규칙이 기본 꼴이 아니면 `skipped:fetch-refspec`·안 건드림 / 저장소 `reference-transaction` 훅이 돌지 않음·심볼릭이면 로컬 가지 그대로(고치기 전 코드로 되돌리면 실패함을 확인)
- `test/merge/push-r3.test.ts` — 위 설명대로 좁힘·더함

## 범위 밖
- 배포 변이 프로브의 다른 두 항목(`deploy-before-io`·`deploy-r2-disable-lock`)은 main 에서도 `from` 글자가 여러 번 나와 실패한다(이 가지가 건드리지 않은 파일) — 후속 정리 후보
- 쓰기 직전 심볼릭 검사와 `update-ref` 는 별개 git 호출이라 그 사이(밀리초)에 심볼릭으로 바뀌면 여전히 일반 ref 로 덮일 수 있다 — 로컬 가지는 `--no-deref` 로 안전하고 `git push` 도 같은 틈을 가져 받아들인 위험(묶음 델타 리뷰, 기각 기록)
- 머지 게이트(`src/merge/merge.ts`)의 대상 가지 `update-ref` 도 훅을 끄지 않은 채 돈다(같은 종류 — 이 이슈 범위 밖, 후속 후보)
- `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md`
