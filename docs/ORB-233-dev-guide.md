# ORB-233 — 기본 배포 대상

## 요구
2026-11-15 맥 종단 시험 F단계에서 사용자 요청: "배포 대상을 default 로 설정할 수 있어야 겠는데". 지금 "배포 카드 받기"는 켜진 대상 중 목록 첫 번째를 말없이 고른다(`RequestCard` — `usable[0]`). 대상이 여럿이면 어느 것이 골라질지 사람이 정한 적이 없다.

## 결정 (무인 — 권장안, `(unattended)`)
1. **기반 가지**: `feat/ORB-221-222` 위에 쌓는다. 기본 대상을 끄면 빠지는 일이 #222 끄기(`archived`)·완전 삭제에 기대기 때문이다. 221-222 가 머지되면 main 위로 옮긴다.
2. **저장**: 대상 칸이 아니라 새 표 `deploy_defaults(project_id PRIMARY KEY, target_id)`(deploy 이주에 단계를 덧붙임). 대상 칸에 두면 `targetHash` 가 바뀌어 이미 낸 카드가 낡는다.
3. **정하기·풀기**: `PUT /api/deploy/default {projectId, targetId|null}` 전체 owner. 같은 프로젝트의 켜지고 확인된 대상만(`enabled`·`configHash`·끄지 않음·지우는 중 아님) — 아니면 `TARGET_NOT_READY`. 값이 바뀔 때만 감사 `deploy.target.default {targetId, previous}`.
4. **빠지는 때**: 끄기(`archived`)·완전 삭제 때는 저장된 기본을 지우고 감사에 `reason: archived|deleted`(다시 켜도 돌아오지 않음). 확인이 필요해진 경우(금고 바꿈 등 `enabled=false`)는 저장은 두고 목록 응답의 `defaultTargetId` 에서만 뺀다 — 다시 확인하면 돌아온다(사람이 기본을 바꾼 적이 없으므로).
5. **카드 받기 폼**(`pickTarget`): 사람이 고른 것 → 기본 → 쓸 수 있는 대상이 하나뿐이면 그것 → 그 밖엔 비움. 비면 카드 받기 버튼이 잠기고 "고르거나 기본을 정하라"는 안내. 목록에 "(기본)" 표시.
6. **카드 본문**: `대상: <이름> — <주소> · job <job>` — 제목에만 있던 이름을 본문에도 고정했다.
7. 설정 목록: 기본 대상에 "기본" 표시, owner 에게 켜지고 확인된 대상마다 "기본으로", 기본이면 "기본 해제".

## 손댄 파일
- `src/deploy/store.ts`(이주 단계·`defaultable`·`defaultTarget`·`setDefaultTarget`·`dropDefault`) · `operations.ts`(삭제 때 빼기) · `card.ts`(본문 이름) · `src/web/api/deploy.ts`(`PUT /api/deploy/default`·목록 `defaultTargetId`·끄기 때 빼기)
- `ui/src/lib/deploy-guide.ts`(`pickTarget`·`DEFAULT_PICK_HINT`) · `deploy-text.ts`(`TARGET_NOT_READY`) · `ui/src/components/deploy.tsx`(`DefaultButton`·`RequestCard`) + 다시 빌드한 `web/`
- 시험: `test/deploy/orb233-default-target.test.ts`(5) · `test/web/orb233-ui.test.ts`(3) · `test/web/orb221-222-ui.test.ts` 한 줄(쓸 수 있는 대상에서 지우는 중도 뺌)

## DoD
- [x] 기본을 정하면 카드 받기에서 미리 골라진다(`pickTarget`·목록 `defaultTargetId`)
- [x] 켜진 대상이 둘 이상이고 기본이 없으면 비고 카드 받기 버튼이 잠긴다
- [x] 기본 대상을 끄면(·지우면) 기본 표시가 사라진다, 다시 켜도 돌아오지 않음
- [x] 정하기·바꾸기·풀기·빠짐이 감사에 남는다(이전 값·이유)
- [x] 확인 전·꺼진·다른 프로젝트 대상 거절, 전체 owner 아님 403
- [ ] 전량 게이트 — 지휘자 'ORB-233 차례' 때(221-222 머지 뒤 main 위로)
