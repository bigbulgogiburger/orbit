# ORB-183 · ORB-186 · ORB-187 개발 가이드 (초안)

UAT41 에서 나온 화면 결함 세 묶음을 한 브랜치(`feat/ORB-183-186-187`)에서 고친다.
- ORB-183: 알림 색이 뜻과 어긋남(접수·보류가 초록)
- ORB-186: 좁은 폭·긴 이름에서 글자가 세로로 쌓이거나 잘림
- ORB-187: 사람에게 보이는 글·권한 단추·표시 규칙·동작 묶음(Minor)

**결정 출처.** 계획 입력의 "확정 결정 1~10" 은 값이 비어(`undefined`) 도착했다. 같은 브랜치의 상태 파일(`.claude/runtime/issues/feat-ORB-183-186-187.json` 의 `decisions`, 키가 `q`/`a`)에 무인 grill 로 기록된 8건을 확정 결정으로 쓴다. 아래 **결정 1~8** 이 그것이다.

| # | 주제 | 확정 |
|---|------|------|
| 1 | 접수·적용 토스트 색 | 접수는 주황(warn). 적용은 답별로: 승인 초록, 보류·거절 주황 + 효력 없다는 문구. 요청 받기는 SLA 를 계산했을 때만 성공 문구 |
| 2 | 본문 글자 크기 | `text-sm` 토큰을 15px 로, `text-xs` 메타는 그대로 |
| 3 | 좁은 화면·긴 이름 | 공통 Section 머리와 머지 게이트 머리를 좁은 폭에서 줄바꿈, 그리드·flex 자식에 `min-w-0`, 긴 이름 truncate + title, 라우트 변경 시 대화상자 닫기 |
| 4 | 라이트 배지 대비 | 라이트 토큰을 조정해 배지·탭 글자 대비 4.5:1 이상 |
| 5 | 권한 없는 단추 | 숨기거나 비활성 + 이유로 통일. 서버 403 은 그대로 |
| 6 | 내부 코드·문구 | 카드 종류 코드값은 한국어 이름으로, 내부 코드·영문 원문은 쉬운 문장으로, 조사·말투(-요) 통일. 서버 비밀 경계는 건드리지 않음 |
| 7 | 홈 비긴급 호출 수 | D-019 대로 홈에 오늘 비긴급 호출 수/상한을 보인다 |
| 8 | 궤도·마스코트 기본 애니메이션 | 코드 건드리지 않음(사용자 결정 대기) |

**요구 재료의 오독 두 건을 이슈 본문으로 바로잡았다.** "두뇌 배지·예산 칩 기호 없음, 이름에 고정폭"은 결함 목록이다(기호가 **없어서** 문제, 이름에 고정폭을 **쓰고 있어서** 문제 — 명세 §5.12 "고정폭은 숫자/해시만, 색+글자+기호"). "홈에 비긴급 호출 수 없음"도 결함이다(결정 7).

## 요구

### 알림 색 (ORB-183, 명세 §5.12)
| id | 확인 가능한 문장 | 근거 |
|----|------------------|------|
| R1 | 접수 토스트는 warn 톤이고 효력이 없다는 말이 들어 있다(승인 카드·저장소 카드 둘 다) | ORB-183 B-03, 결정 1 |
| R2 | 적용 토스트는 승인일 때만 ok, 보류·거절·모르는 답은 warn + "승인 효력은 없어요". "이제 효력이 있어요"는 승인에서만 나온다 | B-05, 결정 1 |
| R3 | 요청 받기에서 SLA 를 계산했을 때만 "SLA 기한을 계산했어요" ok, 아니면 info "요청을 받았어요" + 경고 warn. 초록과 주황이 같은 사실을 두고 동시에 나오지 않는다 | J-07, 결정 1 |
| R4 | 시험 발송 결과가 "모름"이면 warn, 실패로 확정된 것만 bad | J-05 |
| R5 | 이미 답이 접수된 옛 공수 카드를 다시 열면 info 안내이고 "카드를 받았어요" ok 가 나오지 않는다 | ORB-183 본문 |
| R6 | 적용됨 안내는 카드 폭 전체 초록 면이 아니라 배지 + 글이다. 승인이 아니면 초록 배지도 아니다 | K-03, §8 |
| R7 | 적용 안내 끝에 내용 없는 `·` 이 남지 않는다 | K-03 |
| R8 | 접수·적용 문구는 누른 선택지 낱말('시작'·'켜기'·'확정')을 쓴다. 고정 '승인'으로 바꿔 쓰지 않는다 | ORB-183 본문 |

### 레이아웃 (ORB-186)
| id | 확인 가능한 문장 | 근거 |
|----|------------------|------|
| R9 | 공통 Section 머리가 줄바꿈되어 action 이 제목 폭을 빼앗지 못한다 — `#/budget` '이번 달 합계'·'비용 원장' 세로 꺾임 없음 | ORB-186, 결정 3 |
| R10 | 머지 게이트 머리 제목·설명이 360 폭에서 세로로 쌓이지 않는다 | K-02 |
| R11 | 80자 프로젝트 이름에도 홈·프로젝트·승인 카드가 화면 폭을 넘어 늘어나지 않고 오른쪽 배지·단추가 보인다 | ORB-186 |
| R12 | `#/exec` 긴 이름이 select·바꾸기와 겹치지 않는다 | ORB-186 |
| R13 | 정책 카드 제목·하트비트 run 칩·승인 상세 ID 칩·`#/sism` 탭·스킬 파일 나무 크기가 잘리거나 꺾이지 않는다 | ORB-186 Minor |
| R14 | 대화상자를 연 채 해시 이동하면 닫힌다(Dialog·AlertDialog 전부) | ORB-186, 결정 3 |
| R15 | 동적 글자를 말줄임한 곳에는 전체 글자가 든 title 이 있다 | ORB-186 |

### 글 · 권한 · 표시 · 동작 (ORB-187)
| id | 확인 가능한 문장 | 근거 |
|----|------------------|------|
| R16 | 권한 거절 문구에 이름 중복·틀린 조사가 없다('viewer 은 …(viewer)', '실행 장소 만들기은', 'hermes 을') — 변수 뒤에 조사를 바로 붙이지 않는 문장으로 쓴다 | ORB-187, 결정 6 |
| R17 | 화면에 내부 코드가 안 보인다: 카드 종류 코드값(B-02), `NOT_INSTALLED:`, CP949 8진 이스케이프, `spawnSync git ENOENT`(C-14), `id 모양이 아니다`, `없는 API`, '실측 대기예요'(H-01·J-01), SLA 알림 ISO 원문 | ORB-187, 결정 6 |
| R18 | '지적 없음은 승인이 아니에요'는 실제로 지적이 없을 때만 보인다 | ORB-187 |
| R19 | 화면 소스의 말투는 -요로 통일. 서버 문구는 권한·입력 거절부터 -요로 고치고 남은 줄 수와 사유를 남긴다 | 결정 6, ORB-187 "고치지 못한 것" |
| R20 | 닫기 단추는 '닫기', 스킬 초안 탭에 제목이 있다, 7일 기한은 '7일 뒤'로 보인다 | ORB-187 |
| R21 | 검사 상태 표기가 한 가지다('오래됨'/'미실행', 대괄호 없이). 다른 tree 옛 답은 STALE 로 안내한다 | ORB-187 |
| R22 | 보고서의 SLA 표기가 웹과 같다 | K-04 |
| R23 | viewer 에게 모두 멈춤·지금 한 바퀴·두뇌 더하기·승인 답이, approver 에게 전체 무제한·설정 카드 답이 눌러서 403 나는 상태로 보이지 않는다(숨김 또는 비활성 + 이유). 서버 403 은 그대로 | I-12·Z-01, 결정 5 |
| R24 | viewer·비구성원의 저장소 화면에서 deploy 403 콘솔 오류가 없고, 트래커를 뗀 직후 404 가 없다 | ORB-187 |
| R25 | 두뇌 배지·예산 칩에 기호가 있다(색+글자+기호) | E-20·C-13·F-11, §5.12 |
| R26 | 이름에는 고정폭을 쓰지 않는다 — 고정폭은 숫자·해시만 | E-20·C-13·F-11, §5.12 |
| R27 | 라이트 배지·탭 글자 대비가 4.5:1 이상 | 결정 4 |
| R28 | 본문 `text-sm` 은 15px | K-10, 결정 2 |
| R29 | 세션이 끝난 탭은 '다시 연결 중'에 멈추지 않고 로그인 화면으로 간다 | ORB-187 |
| R30 | 고르지 않은 프로젝트 기본값이 새 프로젝트 생성으로 저절로 바뀌지 않는다 | ORB-187 |
| R31 | 홈에 오늘 비긴급 호출 수/상한이 보인다 | B-01, D-019, 결정 7 |
| R32 | 실패 기억 제목에 일감 제목이 들어간다 | ORB-187 |
| R33 | 이미 병합한 변경에는 새 카드 버전을 발급하지 않고 거절한다 | ORB-187 |
| R34 | fake 위임 뒤 `skill-summary` 내부 문구가 사람에게 보이지 않는다 | ORB-187 |
| R35 | 없는 SSH 원천 id 를 배포 연결로 저장하면 거절한다 | ORB-187 |
| R36 | 배포 연결 설정 PATCH 가 감사에 남는다(필드 이름만, 값 없음) | ORB-187, D-003 |
| R37 | 고치지 못한 항목은 사유와 함께 PR 본문 `## 남김` 표에 남긴다 | ORB-187 |

## 범위 밖

- `docs/planning/decisions.md`·명세 원문·`docs/data-boundary/boundary-table.md` 수정(사용자 승인 사항).
- 궤도·마스코트 기본 애니메이션(결정 8, D-022 와 §13 충돌 — 사용자 결정 대기).
- 서버 403·효력 판정(`isEffective`, `loadEffectiveDecisionEvents`)·판정 기본값 HOLD 변경. 이번 일은 **보이는 모양**을 고치며, 권한은 여전히 서버가 정한다.
- 이미 저장된 잘못된 SSH 원천 배포 연결 정리. 새 저장만 막고, 옛 줄은 기존 `SSH_SOURCE_UNVERIFIED` 가 계속 막는다.
- 새 화면·새 기능 추가.

## 설계

### A. 토스트 색 (R1~R5) — 기존 패턴을 따른다
`ActionButton` 의 `ok` 는 ORB-124 때 이미 `{text, tone}` 함수 형태를 지원한다. **기본 톤을 바꾸지 않고 호출부가 함수로 톤을 준다**(다른 ok 문자열 수십 곳이 영향받지 않게).

`ui/src/lib/decision.ts` 에 순수 함수를 더해 시험이 직접 읽게 한다.
- `const RECEIPT_TONE = "warn"` — 위반 주입 프로브가 이 글자를 찾는다.
- `receiptToast(label)` → `{ text: "'<label>'(으)로 접수했어요 — 적용해야 효력이 생겨요", tone: RECEIPT_TONE }`
- `applyToast(answer, label)` → 승인: `{tone:"ok", text:"'<label>' 적용했어요 — 이제 효력이 있어요"}` / 그 밖(보류·거절·모르는 값): `{tone:"warn", text:"… 적용했어요 — 승인 효력은 없어요"}` — 모르는 값을 ok 로 보내지 않는다(fail-closed). `already` 면 info "이미 적용돼 있었어요".
- `chosenLabel(a)` → `a.options` 에서 `a.answer` 의 label, 없으면 `ANSWER` 사전.

호출부: `ui/src/pages/approvals.tsx`(접수 L200, 적용 L219, 접수·적용 안내 L166·L172), `ui/src/pages/repo.tsx`(L178, L214).

요청 받기 `ui/src/pages/sism.tsx:227`: 서버가 응답에 `slaComputed: boolean` 을 더하고(`src/sism/sla.ts`, 실제 기한을 계산했는지), 화면은 그 값으로 가른다. **경고 문구를 글자로 맞춰 판단하지 않는다**(문구는 결정 6 으로 바뀐다).

시험 발송 `ui/src/pages/channels.tsx:411`: `DELIVERY` 표에서 실패로 확정된 값만 bad, sent 는 ok, 나머지는 warn.

옛 공수 카드 `ui/src/pages/sism.tsx:612`: `ok` 를 함수로 — 돌아온 카드가 `open` 이면 지금 문구, 아니면 info "이미 답이 접수된 카드예요".

### B. 적용됨 표시 (R6·R7·R8) — `ui/src/pages/approvals.tsx:171`
`Notice tone="ok"` 대신 흐름 글 한 줄: 승인이면 `StateBadge k="APPLIED"`, 아니면 `Tone tone="muted"` 의 "적용됨", 뒤에 `chosenLabel(a)`, `a.applyResult` 는 있을 때만 ` · ` 와 함께 붙인다.

### C. 레이아웃 (R9~R13) — 기존 Tailwind 패턴을 따른다(`flex-wrap`·`min-w-0`·`truncate`)
- `ui/src/components/common.tsx` Section 머리: `flex flex-wrap items-start justify-between gap-x-3 gap-y-2`, 제목 칸 `min-w-0 flex-[1_1_14rem]`, action 칸 `flex min-w-0 max-w-full flex-wrap items-center gap-2`(`shrink-0` 제거). `budget.tsx` 의 `SumLine` 은 action 이라 고칠 곳이 이 한 군데다.
- `ui/src/components/merge-gate.tsx:58~` 제목 칸 `flex-[1_1_16rem]`, 대상 가지 `label` 은 `max-w-full`, select `min-w-0 max-w-full`.
- `ui/src/pages/home.tsx:336` aside·L272 그리드 자식, `ui/src/pages/projects.tsx:242` 카드, `ui/src/pages/approvals.tsx:19` 카드에 `min-w-0`, 이름은 `truncate` + `title`.
- `ui/src/pages/exec.tsx:158~200`: 줄 `flex-wrap`, 이름 `min-w-0 truncate` + `title`, select `min-w-0 max-w-full`.
- `ui/src/pages/budget.tsx` 정책 카드 머리, `ui/src/pages/heartbeat.tsx` 최근 깨움 칩, `ui/src/pages/approvals.tsx:133` ID 칩 줄: `flex-wrap`·`min-w-0`.
- `ui/src/pages/sism.tsx:183` 탭: `flex-nowrap overflow-x-auto`, 탭 하나는 `shrink-0 whitespace-nowrap`.
- `ui/src/pages/skills.tsx:80` 크기는 `whitespace-nowrap`, 경로는 `min-w-0 truncate` + `title`.
- `ui/src/app.tsx:152` 의 `overflow-x-clip` 은 그대로 둔다. 잘림의 진짜 원인은 자식이 줄어들지 못하는 것이고, 안전망까지 걷으면 다른 화면에서 가로 스크롤이 생길 수 있다.

**측정 방식.** 페이지 스크롤폭만 재면 clip 때문에 0 으로 나온다(이슈 지적). 재측정(D23)은 main 안의 요소별로 `getBoundingClientRect().right` 가 부모·뷰포트를 넘는지와 글자 줄 높이 대비 세로 쌓임을 잰다.

### D. 대화상자 (R14) — `ui/src/components/ui/dialog.tsx`, `alert-dialog.tsx`
루트 래퍼에서 `hashchange` 를 듣는다. 제어형이 열려 있으면 `onOpenChange(false)`, 항상 `key` 를 올려 비제어형도 닫는다. 호출부(`common.tsx`·`create-dialogs.tsx`·`sism.tsx`·`observe.tsx`)를 고치지 않는다. shadcn 생성 파일을 고치는 것은 패턴에서 벗어나지만, 호출부 네 곳에 흩어 놓으면 다음 대화상자에서 또 빠진다.

### E. 글 (R16~R22)
- 화면: `ui/src/lib/labels.ts` 에 `APPROVAL_KIND` 사전을 두고(모든 `registerApprovalKind` 종류, 모르는 값은 "다른 종류 카드" — 코드값을 그대로 보이지 않는다) `approvals.tsx:30·88·133` 이 쓴다. `ui/src/pages/brains.tsx:97·106` 의 `{c.code}:` 를 없앤다. `ui/src/components/deploy.tsx:87` '실측 대기예요' 문장을 뺀다. `ui/src/components/ui/dialog.tsx:79·118`, `sheet.tsx:80` 의 Close → 닫기. `ui/src/app.tsx` 해시 길 제목에 스킬 초안. `ui/src/lib/format.ts:12` 미래 일수는 `Math.round`(분·시 분기는 그대로). `ui/src/pages/repo.tsx`·`org.tsx` 의 '지적 없음' 문구는 실제 상태가 `NO_FINDINGS` 일 때만. 서버 `label` 을 그대로 그린 곳은 `STATE` 표를 거치게 해 대괄호를 없앤다.
- 서버 조사: `${person.name} 은` → `${person.name} 님은`, `${what}은 owner 만` → `${what} — owner 만 할 수 있어요`, `${cli} 를 PATH 에서` → `PATH 에서 ${cli} 실행 파일을 찾지 못했어요` 처럼 **변수 바로 뒤 조사를 없앤다**. 조사 판별 함수는 만들지 않는다(필요 없게 쓰면 된다).
- 서버 문구: `src/web/server.ts:205`("보기만 할 수 있는 계정이에요"), `:191`("없는 주소예요"), `src/core/errors.ts:66`("`${what}` 주소가 올바르지 않아요"), `src/merge/merge.ts:36`, `src/web/api/{core,budget,delegate}.ts`, `src/approvals/approvals.ts:305·306`, `src/brains/{claude,codex,hermes}.ts`, `src/exec/doctor.ts:49`.
- `src/runner/git.ts:116`: `r.error.code === "ENOENT"` 이면 "git 실행 파일을 찾지 못했어요". `String(r.error)` 는 다른 오류에서만.
- CP949: `src/exec/doctor.ts` 의 `firstLine` 을 지나는 stderr 에 `\ddd` 8진 묶음이 있으면 그 줄은 버리고 종료 코드 문구만 보인다. 재현이 안 되면 `## 남김` 으로.
- `src/sism/sla.ts:292`: `deadline` 을 `YYYY-MM-DD HH:mm (UTC)` 로(같은 폴더 `report.ts` 의 `utc()` 재사용, `dedupeKey` 는 원문 그대로 — 바꾸면 알림이 중복된다).
- 말투 범위(R19): 서버 `OrbitError` 의 -다 체 문구는 약 307건이고 기계적으로 바꿀 수 없다. 이번에는 위 목록과 UAT41 이 지적한 줄을 고치고, 남은 수는 `## 남김` 에 적는다.
- 보고서 `src/sism/report.ts:246`: `SLA_TEXT` 를 웹 `SLA` 표(`ui/src/pages/sism.tsx:114` 가 쓰는 것)의 글자와 맞춘다.

### F. 권한 단추 (R23·R24) — 기존 `session.person.role` 패턴 + 서버 값 하나
- 역할로 충분한 것은 화면에서: `ui/src/pages/heartbeat.tsx`(ESTOP·지금 한 바퀴, 서버 `mustApprove(null)` 과 같은 조건), `ui/src/pages/brains.tsx:166`·`ui/src/components/command-palette.tsx:76`(두뇌 더하기, owner), `ui/src/pages/budget.tsx`(전체 무제한은 `canEdit` 가 아니라 `role === "owner"`), `ui/src/pages/repo.tsx`(viewer 면 답 단추 비활성 + 이유).
- **프로젝트 범위·카드 종류에 따라 갈리는 답 권한은 화면이 추측하지 않는다.** `src/approvals/approvals.ts` 에 `canAnswerApproval(app, personId, a)`(기존 `canApprove` + `mayManage`)를 두고 `/api/approvals` 응답에 `canAnswer` 를 더한다. 화면은 `a.canAnswer === true` 일 때만 단추를 살린다(값이 없으면 비활성 — fail-closed).
- deploy 403: `ui/src/components/deploy.tsx:81·82` 는 owner 이거나 이 프로젝트 구성원일 때만 경로를 넘긴다(아니면 `useApi(null)`, 패널 숨김). 구성원 정보는 `dir` 또는 `ProjectDetail.members`.
- 트래커 404: `ui/src/pages/trackers.tsx:292` 지우기를 누르면 먼저 그 칸의 하위 읽기를 내리고 `del` 한다.

### G. 표시 규칙 (R25~R28)
- 기호: `ui/src/pages/brains.tsx:38~41,58,76`, `ui/src/pages/budget.tsx:165~168,406`(`Tone` 안에 `aria-hidden` 기호).
- 고정폭: `ui/src/pages/exec.tsx:101,176`, `ui/src/pages/brains.tsx:55`, 그 밖 이름에 붙은 `font-mono`(버전·해시·숫자는 유지).
- 대비: `ui/src/index.css` 라이트 블록만 — `--ok:#08755a`(4.98)·`--warn:#945600`(5.20)·`--bad:#b81335`(5.47)·`--info:#1266ad`(5.12), 괄호는 각 soft 배경 대비 계산값이다. 어두운 모드는 건드리지 않는다.
- 글자: `@theme inline` 에 `--text-sm: 0.9375rem` 과 줄 높이.

### H. 동작 (R29~R36)
- `ui/src/main.tsx:34`: SSE `error` 때 5초 간격으로 `/api/session` 을 한 번 확인, 401 이면 기존 `showLogin`. 데몬이 꺼진 네트워크 오류는 지금처럼 '다시 연결 중'.
- `ui/src/lib/project-pick.ts`(신규, 순수 함수) `keepDefaultProject(prev, ids)`: 이전 기본값이 아직 있으면 유지, 없으면 `ids[0]`. `ui/src/pages/{memory,skills,skill-draft,sism}.tsx` 의 `projects[0]` 기본값이 `useRef` 로 이것을 쓴다. 사용자가 고른 값 우선은 그대로.
- 홈 비긴급(R31): 서버를 고치지 않는다. `GET /api/channels` 는 모든 역할이 읽을 수 있고(비owner 는 주소를 가린 응답) 창구마다 `today.nonUrgentSent`·`today.cap` 을 준다. `ui/src/pages/home.tsx` 가 켜진 창구를 합쳐 '오늘 비긴급 n/상한'을 보이고, 켜진 창구가 없으면 표시하지 않는다.
- 실패 기억(R32): `src/memory/memory.ts:575` 제목에 일감 제목(80자로 자름, 기억 저장의 기존 가림을 거침).
- 병합 재발급(R33): `/api/projects/:id/repos/:root/card/issue` 가 부르는 `issueGitCardOff` 에서, `loadMergeObservations` 에 이 변경의 head 가 있으면 `CONFLICT` "이미 합친 변경이에요". **발급을 막기만 하므로 통과로 가는 길이 생기지 않는다.**
- skill-summary(R34): `src/skills/summary.ts` 쪽에서 fake 위임을 한 번 돌려 사람이 보는 문구를 찾아 사람 문장으로. 위치를 못 찾으면 `## 남김`.
- SSH 원천(R35): `src/deploy/store.ts` `createTarget` 과 `src/web/api/deploy.ts:23` PATCH 에서 `deployTunnelProvider()?.snapshot(...)` 이 없으면 `BAD_INPUT`. 제공자가 없어도 거절(fail-closed).
- 감사(R36): `src/web/api/deploy.ts` PATCH 가 `audit(c.app, c.actor, "deploy.target.update", t.id, { version, fields })`. `fields` 는 **필드 이름만** — 값·토큰을 넣지 않는다(D-003).

## 작업 항목

두 레인. 화면 파일이 많지만 `web/` 빌드 산출물은 한 번만 만들어야 하므로 화면은 한 레인으로 묶는다.

**레인 `server`** — `src/**`, 서버 시험
- 설계 E 서버 줄, F 의 `canAnswer`, A 의 `slaComputed`, H 의 실패 기억·병합 재발급·skill-summary·SSH 원천·감사
- 시험 `test/web/orb187-server.test.ts`(이름 머리표 `ORB-187-server-text`·`ORB-187-server-refuse`·`ORB-187-server-field`). 기존 시험이 옛 문구를 단정하면 새 문구로 갱신한다(단정을 없애지 않는다).

**레인 `ui`** — `ui/src/**`, `web/**`, 화면 시험
- 설계 A~H 의 화면 쪽, `ui/src/lib/types.ts` 형
- 시험 `test/web/orb183-186-187-ui.test.ts`(머리표 `ORB-183-tone`·`ORB-183-wiring`·`ORB-186-layout`·`ORB-186-title`·`ORB-186-dialog`·`ORB-187-text`·`ORB-187-role`·`ORB-187-look`·`ORB-187-behavior`). `grep -rl "ui/src" test` 로 소스 글자를 읽는 시험을 먼저 찾는다.
- 마지막에 깨끗한 사본에서 `npm --prefix ui run build`.

**레인 경계 (서버가 내고 화면이 받는 지점)** — 셋뿐이다. 먼저 이 모양을 맞춘다.
| 필드 | 내는 곳 | 받는 곳 | 없을 때 화면 |
|------|---------|---------|--------------|
| `Approval.canAnswer: boolean` | `/api/approvals`, `/api/approvals/:id` | `approvals.tsx` | 답 단추 비활성 |
| `POST /api/sism/requests` 응답 `slaComputed: boolean` | `src/sism/sla.ts` | `sism.tsx:227` | 성공 문구 안 냄 |
| 서버 오류 문구 | 서버 레인 | 화면은 그대로 토스트 | — |

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|----|-----------|-------------|------|-----------|
| D1 | 서버·시험 타입 검사 | `npm run typecheck && echo TYPECHECK_OK` | `TYPECHECK_OK` | 아니오 |
| D2 | 화면 타입 검사 | `npm --prefix ui run typecheck && echo UI_TYPECHECK_OK` | `UI_TYPECHECK_OK` | 아니오 |
| D3 | 접수 warn, 적용은 승인만 ok, 보류·거절·모르는 답은 warn + 효력 없음 문구 | `--test-name-pattern=ORB-183-tone` | pass≥6, fail 0 | 아니오 |
| D4 | (주입) 접수 톤을 ok 로 바꾸면 시험이 깨진다 | `RECEIPT_TONE` 사본 복구 주입 | `INJECTION_FIRED` | 아니오 |
| D5 | 화면 배선: 접수·적용 함수형 ok, 선택지 낱말, J-07·J-05·옛 카드, 초록 면 없음, 빈 `·` 없음 | `--test-name-pattern=ORB-183-wiring` | pass≥8, fail 0 | 아니오 |
| D6 | Section·머지 게이트·카드·탭 등 줄바꿈·`min-w-0` | `--test-name-pattern=ORB-186-layout` | pass≥8, fail 0 | 아니오 |
| D7 | (주입) Section 머리 `flex-wrap` 을 빼면 시험이 깨진다 | Section 머리 사본 복구 주입 | `INJECTION_FIRED` | 아니오 |
| D8 | 동적 말줄임에 title | `--test-name-pattern=ORB-186-title` | pass≥1, fail 0 | 아니오 |
| D9 | 해시 이동으로 Dialog·AlertDialog 닫힘 | `--test-name-pattern=ORB-186-dialog` | pass≥2, fail 0 | 아니오 |
| D10 | 화면 글: 카드 종류 이름(모르는 값은 코드 안 보임), 코드 접두 없음, 닫기, 7일 표기, 지적 없음 조건, 검사 상태 | `--test-name-pattern=ORB-187-text` | pass≥7, fail 0 | 아니오 |
| D11 | 권한 단추, `canAnswer` 없음은 비활성, deploy 호출 안 함 | `--test-name-pattern=ORB-187-role` | pass≥6, fail 0 | 아니오 |
| D12 | 대비 ≥4.5, `text-sm` 15px, 이름 고정폭 없음, 기호 있음 | `--test-name-pattern=ORB-187-look` | pass≥4, fail 0 | 아니오 |
| D13 | 세션 끝 → 로그인, 기본 프로젝트 유지, 홈 호출 수 | `--test-name-pattern=ORB-187-behavior` | pass≥4, fail 0 | 아니오 |
| D14 | 서버 문구(조사·내부 코드·ENOENT·ISO·보고서 SLA) | `--test-name-pattern=ORB-187-server-text` | pass≥6, fail 0 | 아니오 |
| D15 | **거부 케이스**: 없는 SSH 원천 거절, 병합한 변경 새 카드 거절, approver 의 설정 카드 답 403 유지, viewer 변경 403 유지 | `--test-name-pattern=ORB-187-server-refuse` | pass≥4, fail 0 | 아니오 |
| D16 | `canAnswer`·`slaComputed`·감사(필드 이름만, 값 없음)·실패 기억 제목 | `--test-name-pattern=ORB-187-server-field` | pass≥4, fail 0 | 아니오 |
| D17 | 문구를 단정하던 기존 시험이 초록(약화 없음) | action-button·repo-actions·merge ui·authz·gitcards | pass≥1, fail 0 | 아니오 |
| D18 | 다시 빌드한 `web/` 이 소스와 맞음 | `test/web/ui-bundle.test.ts` | pass≥1, fail 0 | 아니오 |
| D19 | 빌드 CSS 에 15px 토큰 | `grep -l 0.9375rem web/assets/*.css` | `CSS_15PX_OK` | 아니오 |
| D20 | decisions·경계표를 고치지 않음 | `git diff main --quiet -- docs/planning/decisions.md docs/data-boundary/` | `BOUNDARY_UNTOUCHED` | 아니오 |
| D21 | `## 남김` 표(항목·사유)가 PR 본문에 있다 | — | — | 예 |
| D22 | 실제 빌드에서 B-03·B-05·J-05·J-07·K-03 P | — | — | 예 |
| D23 | 27화면 × 360·768·1024·1440 요소별 재측정: 세로 쌓임·잘림 없음(K-02·K-09·C-13·E-20), 80자 이름에서 배지·단추 보임, 대화상자 해시 이동 | — | — | 예 |
| D24 | 실제 화면: I-12·Z-01 권한 단추, viewer·비구성원 콘솔 오류 0, 트래커 뗀 뒤 404 없음, B-01·H-01·J-01·K-04·K-10 P | — | — | 예 |

프로브 전문은 사이드카 JSON 에 있다.

## 리스크

| 리스크 | 왜 비싼가 | 완화 |
|--------|-----------|------|
| `text-sm` 전역 15px | 거의 모든 본문이 커져 좁은 카드에서 줄바꿈이 늘 수 있다 | ORB-186 수정 **뒤** D23 재측정. 문제 생긴 곳만 국소 조정, 토큰은 되돌리지 않는다(결정 2) |
| 라이트 토큰 어둡게 | `bg-ok` 막대 등 표면까지 색이 바뀐다 | 값은 soft 배경 대비로 계산, D12 가 CSS 에서 다시 계산. 어두운 모드 불변 |
| 화면 숨김이 권한처럼 오해됨 | 서버 검사가 약해지면 되돌리기 어렵다 | 서버 403 불변, D15 가 거부를 직접 시험. `canAnswer` 는 서버 계산이고 없으면 비활성 |
| 접수·적용 문구 변경이 효력 규칙과 얽힘 | 효력 판정을 건드리면 계약 위반 | `decision.ts` 는 알림 글·색만 더하고 `isEffective` 등은 건드리지 않는다. 승인 외에 ok 가 나오면 D3·D4 가 잡는다 |
| 병합 재발급 거절 | head 비교가 틀리면 정상 변경의 카드가 막힌다 | 거절 조건은 **head 가 병합 관측에 있을 때만**. 정상 변경 발급을 D15 에 짝으로 넣는다. 계약 변경이 필요해지면 `## 남김` |
| `dialog.tsx` 생성 파일 수정 | shadcn 재생성 때 덮인다 | D9 가 소스를 시험하므로 덮이면 빨강이 된다 |
| 서버 말투 일부만 통일 | -다/-요 혼용이 일부 남는다 | 약 307건을 기계적으로 못 바꿔 범위를 정했다. 남은 수와 사유를 `## 남김` 에 적어 후속 판단에 맡긴다 |
| 시험이 옛 문구를 단정 | 약화 없이 갱신해야 한다 | 단정을 지우지 않고 새 문구로 바꾼다. D17 |
| `web/` 도장 어긋남 | CI 빨강 · 무시된 잡파일까지 해시 | 깨끗한 사본에서 빌드하고 같은 커밋에 넣는다. D18 |


## 계획 검증 뒤 확정(메인)

- **고침**: 스킬 초안 화면 탭 제목(R26) — `titleOf` 가 `skillDraft` 에 한국어 화면 이름을 내고, D10(ORB-187-text)에서 시험으로 확인한다.
- **남김(이번 범위 밖, Minor, 사유)**: R29 다른 tree 옛 답의 STALE 안내(게이트 explain 문구의 의미가 걸려 있어 재측정 뒤 별도 판단) · R23 ssh CP949 8진 이스케이프(OS 메시지 자체, 위치 확인 필요) · R41 fake 위임 뒤 skill-summary 내부 문구(시험용 fake 두뇌에서만 보임).
- D8(ORB-186-title)은 시험 2건 이상(허용 목록 통과 + 위반 주입 reject).
