# ORB-221·ORB-222 — 배포 대상 화면: 처음 연결 안내 · 중복 저장 · 끄기

## 요구
2026-11-14 맥 종단 시험 E단계(배포 대상 추가)에서 나온 두 가지.
- **#221** 처음 쓰는 사람은 화면 어디서도 Jenkins job 조건(파라미터 2개·Git 으로 `ORBIT_COMMIT` 받기·artifact 뜻·토큰 권한)을 알 수 없고, "대상 확인" 오류로 하나씩만 알게 된다.
- **#222** "연결 정보 저장"을 두 번 누르면 같은 이름 대상이 또 생기고, 화면에서 지우거나 숨길 수 없다(있던 "사용 중지"는 확인 안 됨과 같은 상태라 중복 대상에는 효과가 없다).

## 결정 (무인 — 권장안, `(unattended)`)
1. **끄기 = 새 상태 `archived`** — 지우지 않는다(이력 보존). `PATCH {version, archived}` 전체 owner, 진행 중·결과 모름 배포가 있으면 `TARGET_SETTINGS_LOCKED`(잠금 그대로). 끄면 `enabled=false`, 다시 켜도 대상 확인을 새로 해야 쓴다. 꺼진 대상은 확인(`TARGET_ARCHIVED`)·카드를 받지 않는다. 켜진 대상엔 칸을 두지 않는다(옛 대상의 `targetHash` 가 바뀌어 낸 카드가 낡지 않게).
2. **같은 이름 거절** — 같은 프로젝트, 앞뒤 공백·대소문자 무시, 꺼진 대상 포함. 만들기(이름 확인·저장을 한 트랜잭션)와 이름을 바꾸는 PATCH 에서만. 이미 있는 옛 중복은 그대로 두고 "끄기"로 정리한다.
3. **저장 뒤** 새 대상 편집기를 열쇠로 다시 만들어 창을 닫고 값을 비운다(실패하면 그대로).
4. **대상 확인 체크리스트** — 서버 `jobChecks` 가 필수(파라미터 2개)·권장(Git 이 `ORBIT_COMMIT` 을 씀, artifact 칸을 정했으면 보관 단계)을 id·상태로 낸다. 필수가 빠지면 오류 코드는 그대로(`RESERVED_PARAMETER_UNDECLARED`) `detail.checks` 에 빠진 것 **전부**. 성공 응답에도 `checks`. 권장은 확인 실패로 만들지 않는다(경고). 권장은 XML 구조로만 본다 — Freestyle 의 Git Branch Specifier 가 `${ORBIT_COMMIT}`, Archive the artifacts 목록에 artifact 경로 그대로(글롭이면 "못 봄"). **Pipeline 스크립트는 해석하지 않으므로 권장은 "여기서 못 봄"** — 글자 검색은 파라미터 선언·주석을 사용으로 착각해 거짓 "됨"을 냈다(Codex 1차). XML 주석 안 글자는 세지 않는다.
5. **Jenkins 준비 안내** — 배포 대상 추가 창 안 접힘: 필요한 것·토큰 만들기와 권한(Overall/Read·Job/Read·Job/ExtendedRead·Job/Build)·Freestyle 순서·Pipeline 스크립트 예시(복사 버튼)·"Pipeline 은 첫 빌드 뒤에야 파라미터가 job 설정에 들어간다" 함정. artifact 칸 옆 설명(무엇을 확인·비우면 "앱 검증 미설정"·예시 `{"commit":"<40자>"}`).
6. 문장은 화면 한 곳(`ui/src/lib/deploy-guide.ts`), 서버는 id·상태만.
7. **완전 삭제는 한 번도 쓰이지 않은 대상만** (2026-11-15 덧붙임 — 사용자 질문 "삭제하는건 왜 안만들었지?", 지휘자 권장안, `(unattended)`). "쓰임" = 이 대상으로 발급된 배포 카드(`deploy_intents`)나 배포 기록(`deployments`)이 하나라도 있음. `DELETE /api/deploy/targets/:id?version=` 전체 owner·확인 창. 세 단계 — ① 트랜잭션 안에서 판·쓰임을 확인하고 대상을 `deleting`(판 올림·사용 끔)으로 표시: 진행 중이던 카드 발급(대상 해시가 바뀜)·대상 확인·설정 변경·금고 넣기가 이때부터 `TARGET_DELETING`·`SETTINGS_CHANGED` 등으로 막힌다 ② 금고의 사용자 이름·토큰 ref 를 지운다 — 같은 대상의 금고 넣기·지우기와 한 줄(`serialTarget`, 데몬 한 프로세스) ③ 줄을 지운다. 금고가 중간에 실패하면(`VAULT_UNAVAILABLE`) 대상은 "지우는 중"으로 남아 쓸 수 없고, 다시 지우기로 이어 간다. 처음 판은 금고를 먼저 지우고 나중에 다시 확인해, 그 사이 카드가 나가면 자격만 사라지고 대상이 남았다(Codex 델타 MAJOR). 감사 `deploy.target.delete` 에는 id·이름·프로젝트만(비밀 값 없음). 쓰인 대상은 `TARGET_USED` — 지금처럼 끄기만(이력 보존, ORB-168 dev-guide "삭제는 비활성화"). 진행 중·결과 모름 배포가 있는 대상은 쓰인 대상이라 함께 막힌다. 화면은 목록 응답의 `used` 로 쓰인 대상엔 버튼 대신 "이력 보존" 문구를 보인다.

## 손댄 파일
- `src/deploy/types.ts`(`archived`·`JobCheck`) · `store.ts`(`assertNameFree`, 만들기 트랜잭션) · `jenkins.ts`(`jobChecks`·`inspect`) · `operations.ts`(확인 응답 checks·`TARGET_ARCHIVED`) · `src/web/api/deploy.ts`(끄기·다시 켜기·이름 바꾸기 검사)
- `ui/src/lib/deploy-guide.ts`(신규) · `ui/src/lib/deploy-text.ts`(`TARGET_ARCHIVED`) · `ui/src/lib/types.ts` · `ui/src/components/deploy.tsx` + 다시 빌드한 `web/`
- 시험: `test/deploy/orb221-222.test.ts`(15) · `test/web/orb221-222-ui.test.ts`(6)
- 삭제(덧붙임): `store.ts`(`targetUsed`) · `operations.ts`(`deleteTarget`) · `src/web/api/deploy.ts`(`DELETE`·목록 `used`) · `deploy-guide.ts`(확인 창 문구) · `deploy-text.ts`(`TARGET_USED`)

## DoD
- [x] 안내의 Pipeline 예시(첫 빌드 뒤 설정)·Freestyle 순서로 만든 설정이 Orbit job 확인을 통과(모의 config.xml → `Jenkins.inspect`)
- [x] 첫 빌드 전처럼 필수가 둘 다 빠지면 둘 다 한 번에(오류 detail.checks), 고치는 법 붙음
- [x] 권장 조건은 실패로 안 만듦 · Pipeline 은 "못 봄"(선언만·주석만 있는 반례로 거짓 "됨" 없음) · Freestyle 은 Branch Specifier·보관 목록으로만 · XML 주석 무시 · 모양 다른 detail 은 지어내지 않음
- [x] artifact 칸 설명(비우면 무엇을 모르게 되는지·예시 JSON)
- [x] 저장 두 번(동시 POST 둘) → 하나만 생김(200·409) · 이름 바꾸기 충돌 409 · 같은 이름 다른 프로젝트는 됨
- [x] 끄기·다시 켜기, 꺼진 대상은 확인 거절·이름 재사용 거절, 다시 켜도 확인 전엔 못 씀, owner 아님 403
- [x] 진행 중·결과 모름 배포가 있으면 끄기 거절(잠금 그대로)
- [x] 화면: 저장 성공 뒤에만 창 닫기, 끄기 버튼·꺼진 대상 접힘·다시 켜기, 카드 받기는 켜지고 확인된 대상만
- [x] 안 쓰인 대상 완전 삭제(금고 사용자 이름·토큰 ref 없음, 감사엔 id·이름만, 같은 이름 다시 씀) · 카드만 받은 대상·끝난 기록·진행 중 기록이 있는 대상은 `TARGET_USED`(금고 그대로) · 전체 owner 아님(프로젝트 승인자) 403 · 판 다름 409 · 판 없음 400 · 금고 부분 실패면 "지우는 중"(확인·카드·설정·금고 넣기 거절) → 다시 지우기로 끝 · 삭제 도중 카드 발급·금고 넣기 거절, 금고 넣기 도중 삭제는 뒤로 줄 섬 · 화면 버튼·확인 창·쓰인 대상 문구
- [ ] 전량 게이트 — ORB-224 머지 뒤 지휘자 "main 위로" 신호를 받고 돈다
- [ ] (사람) 실제 Jenkins 로 예시 Pipeline 이 그대로 도는지 — 이번엔 모의 설정으로만 확인했다
