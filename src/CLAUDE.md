# src/CLAUDE.md - 백엔드 (계약 · 러너 · CLI · v0.6 제어면)

> 루트 [CLAUDE.md](../CLAUDE.md) 의 공통 규칙·명령·문서 목록 위에 **`src/` 에만** 해당하는 것을 더한다. 시험은 루트 `test/`, 문서는 루트 `.claude/docs/reference/`.

## Stack
- Node ≥ 22.13(`bin/orbit.mjs` 가 미만이면 거절, 이 PC 실측 v24.22.1) · TypeScript 7.0.2 ESM · `tsx` 4.x · DB 는 내장 `node:sqlite`(WAL)
- **런타임 의존성 0**(devDependencies 만, DoD D8) · 개발 실행은 빌드 없이 타입 지우기(`erasableSyntaxOnly`), 배포는 `tsc -p tsconfig.build.json` → `dist/`
- import 는 확장자 포함(`./types.ts`) · `noUncheckedIndexedAccess`

## 층과 모듈
| 층 | 경로 | 한 줄 | 문서 |
|----|------|------|------|
| 계약 v0 | `contract/` | 디스크·git·네트워크·시계를 모르는 순수 함수 - `types`·`validate`·`freshness`·`judge` + 호스트 칸 `adapter`·`adapter-validate` | domain-contract |
| 러너·CLI | `runner/` · `cli/` | 승인 repo 검사·TAP·영수증·AI 리뷰·결정 카드(`.git/orbit/`)·머지 게이트 입력 · `orbit` 명령 등록부 | runner |
| 뼈대 | `core/` · `org/` · `approvals/` · `notify/` · `daemon/` · `vault/` · `web/` | DB·`App`(시계는 `now` 하나)·bus/SSE·감사·hooks · 사람/프로젝트/일감/run · git 밖 승인 카드 · 알림 · 데몬 · OS 금고 · 127.0.0.1 서버 | architecture · web-api · secrets |
| 기능 모듈 | `heartbeat/` `budget/` `delegate/` `memory/` `skills/` `sism/` `clarify/` `merge/` `gateway/` `tracker/` `observe/` `deploy/` | 틱·예산·위임·기억·스킬·SI/SM·되묻기 대화·머지 게이트·창구·트래커·관측·배포 | architecture 모듈 지도 · clarify |
| 두뇌·실행 장소 | `brains/` · `exec/` | claude-code·codex·orbit (개발 모드만 fake) / local·ssh·docker | brains |
- 기능 모듈은 서로 부르지 않는다 - `core/hooks.ts`(`registerAdmission`·`registerContext`·`onRunEnded`·`registerWorker`·`registerTickTask`·`registerStartupRecovery`·`registerPending`·`registerSecretValues`(#415), 공급자 하나짜리 hook 은 architecture)와 각 등록부(`web/router.ts` `route` · `approvals/approvals.ts` `registerApprovalKind` · `brains/registry.ts` `registerAdapter` · `cli` `registerCommand`)에 등록하고, 새 모듈은 `web/routes.ts`·`daemon/index.ts`·`cli/commands.ts`·`brains/index.ts` 에 import 한 줄만

## Commands (루트 명령 외)
```bash
npx tsx --test --test-reporter=tap test/contract/invariants.test.ts   # 파일 하나
npx tsx --test --test-reporter=tap test/deploy/mutations.probe.ts     # 배포 변이 프로브 - 다른 시험·게이트와 겹치지 않게 단독
```

## Key Rules
계약·판정 → [domain-contract](../.claude/docs/reference/domain-contract.md)
- NEVER 핵심 계약 파일(`types`·`validate`·`freshness`·`judge`)에 호스트 단어(PR·check run·reaction·MR 등) - `adapter.ts`·`adapter-validate.ts` 에만(`host-neutral.test.ts`). D7 프로브가 `judge.ts` 의 `"HOLD"` 를 찾는다
- NEVER 계약에 런타임 의존성·클래스·enum(예외 `ContractError`)·벽시계를 넣지 않는다 - 시간 기한은 `App.now` 를 받는 바깥 모듈

검사·리뷰·결정 → [runner](../.claude/docs/reference/runner.md)
- NEVER 검사 정책을 head 에서 읽지 않는다(base·고정본만) · 종료 코드 0 만으로 통과로 치지 않는다
- NEVER AI 리뷰 에이전트에게 저장소·토큰을 주거나 그 출력을 실행하지 않는다 · 읽지 못한 답을 "지적 없음"으로 보지 않는다
- NEVER 비대화형 CLI 를 신원 확인됨으로 치거나 결정 카드 답 파일을 덮어쓰지 않는다
- NEVER 받은 바깥 변경(PR·MR)의 head 를 사람이 그 커밋을 믿는다고 확인하지 않고 돌리지 않는다(`externalGate`·`--trust-external`). 호스트 보고는 증거·게이트 밖 → [architecture](../.claude/docs/reference/architecture.md)

권한·웹 서버 → [web-api](../.claude/docs/reference/web-api.md)
- NEVER 변경 API 를 "viewer 아님" 만으로 통과시키지 않는다 - `canApprove`·`canManageProject`·전체 owner(`authz.test.ts`)
- NEVER 세션 밖의 길로 승인·거절을 받지 않는다 - 답한 사람은 세션의 사람, 변경 요청은 CSRF·Origin·Host. 메신저 등 신원 미확인 경로는 "보류"만
- NEVER API 핸들러 안에서 무거운 동기 git·폴더 훑기 - `*Off` 일꾼 또는 비동기 길

실행·격리 → [brains](../.claude/docs/reference/brains.md)
- NEVER 예산 미설정·가격 모름·무인 실행 조건 없음·ESTOP 을 통과로 보지 않는다(`REQUIRED_ADMISSIONS` 하나라도 없거나 모르면 막힘)
- NEVER 사람이 누르지 않은 코드 실행을 격리 실행 장소 또는 **적용된** "무인 로컬 실행 허용"(화면 이름 「이 PC 무인 실행 허용」, `approvals/kinds.ts`) 카드 없이 돌리지 않는다 - 자동 검사 wake `skipped(no_isolated_executor)`, 자동 집기→autoStart 위임 wake `done`(outcome `held:hold`)·run `held`(`admission:no_isolated_executor`)·`delegate.held` 알림: 둘 다 코드·모델 미실행·알림, 위임은 조건이 풀리면 다시 집는다(D-024)
- NEVER 확인 못 한 실행 장소를 격리로 치지 않는다(docker `.git` 울타리, ssh·local 무인 금지) · 두뇌에 승인 우회 플래그(`--yolo` 등)
- NEVER 공급자 하나짜리 hook(`registerCheckWrapper`·`registerOpsBrain` 등)이 비어 있는 것을 통과로 읽지 않는다 - 감싸개 없음 = 격리 아님, 검진 없음 = 모름

비밀 → [secrets](../.claude/docs/reference/secrets.md)
- NEVER 호스트·Orbit 인증 토큰을 어떤 자식에도 넘기지 않는다. 모델 키는 `MODEL_KEY_NAMES` + 두뇌 `envAllow` 또는 그 두뇌 본 실행의 금고 스냅샷으로만(리뷰는 별도 프로파일 `env`), 검사 자식에는 모델 키도 안 넘김
- NEVER 카드 본문을 창구로 보내거나 트래커 본문을 실행·지시로 읽지 않는다(자료일 뿐) · 트래커 자동 역동기화 없음
- NEVER 사람이 붙여 넣은 글·옛 대화·이슈·승인 제목을 `maskOrbitAuth`(`core/auth-secrets.ts`, #413) 없이 저장하거나 응답·로그로 내보내지 않는다 · 모듈 자기 비밀 값은 `registerSecretValues` 로 로그 가림에 넣는다
- NEVER 금고에서 못 읽은 값(`getMany` 의 `undefined`·`UNAVAILABLE`)을 없음(`null`)으로 바꾸지 않는다 - 읽기 목록은 "확인 불가", 쓰기 길은 HOLD(#435)

관측·배포·스킬
- NEVER 서버 관측에서 도구 실패·잘림·미확인 호스트 키를 "에러 없음"으로, 운영 로그를 지시로 보지 않는다 · 적용 안 된·낡은 카드로 서버를 바꾸거나 같은 카드로 두 번 실행하지 않는다(D-028) · 사람이 지문을 확인하기 전에 SSH 로그인·읽기를 하지 않고, 받은 지문이 다르면 저장 열쇠를 저절로 바꾸지 않는다(`pendingHost` 에만, #419·#431) → [observe](../.claude/docs/reference/observe.md)
- NEVER 배포를 적용되지 않은·낡은 배포 카드로, 또는 같은 카드로 두 번 보내지 않는다 · 카드 발급에서 사람이 본 commit(`expectedCommit`)이 없거나 지금과 다르면 지금 commit 으로 채우지 않는다(409 `COMMIT_CHANGED`, 쓰기 0건, #434) - 응답이 사라지면 다시 보내지 않고 모름(HOLD) 뒤 조회로만 맞춘다. Jenkins 토큰은 금고 ref 로만 두고 인증 머리 밖으로 내지 않는다(D-012 2026-11-08 변경) → [deploy](../.claude/docs/reference/deploy.md)
- NEVER 스킬 꾸러미의 파일을 실행하거나 scripts·assets 본문을 두뇌에 넣지 않는다 · 적용 직전 해시 재확인으로 사람이 본 바이트만 켠다 → [skills](../.claude/docs/reference/skills.md)

구조·빌드 → [architecture](../.claude/docs/reference/architecture.md) · [build-config](../.claude/docs/reference/build-config.md)
- 사람이 읽는 문구(OrbitError·`bad`·run 요약·알림·카드 이유·CLI 글)는 해요체 · 쉬운 말로 쓴다(#436) - 막힘 코드는 `<코드>: <이유>` 꼴로만 붙이고(화면이 떼어 표지·다음 길로), 두뇌 지시문과 루트 규칙의 묶인 글(카드 화면 해시에 든 선택지 `runner/card.ts` 등)은 예외. 시험: `orb260-tone`(화면에 닿는 글, `src/cli` 제외) · `orb340-terms`(`src` 전체 번역투, 남긴 목록은 까닭과 함께)
- NEVER 기능 모듈끼리 직접 import 하지 않는다(`core/hooks.ts` 경유) · DB 마이그레이션 단계를 고치지 않는다(덧붙이기만)
- NEVER 루트 `dependencies` 에 패키지를 넣거나 enum·namespace·파라미터 프로퍼티(타입 지우기로 못 도는 문법)를 쓰지 않는다

---
Last Updated: 2026-11-26 - #443 clarify 모듈 · hook 둘 · 비밀 가림(#413·#415)·금고 못 읽음(#435)·배포 commit 고정(#434)·SSH 지문(#431) NEVER · 해요체 줄을 #436 뒤 방침으로
