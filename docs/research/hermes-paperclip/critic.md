# critic — 레인 보고서 11개 반증·대조 심사

작성 2026-10-13. 대상: `<scratch>/orbit-brief.md`, `spec-v0.6.md`, `reports/{pc-heartbeat,pc-budget,pc-org-goals,pc-adapters,pc-ui,hm-gateway,hm-memory,hm-skills,hm-exec,hm-agentloop,orbit-now}.md`, 보조 `codex-rea-hermes.md`·`feature-flow-notes.md`·`api-mismatch-notes.md`·`process-env-notes.md`(머리만).
방법: 보고서를 끝까지 읽고, 수치·기본값·줄 번호가 붙은 주장은 원본(`ref/paperclip` HEAD 4b958ec, `ref/hermes-agent` HEAD 3b63f7b, `<orbit>` feat/ORB-6 da2b977)을 **읽기만** 해서 대조했다. 설치·빌드·실행은 하지 않았다(유일한 예외: 이 PC 의 `node -e` 로 `node:sqlite` 버전·API 존재만 확인 — Orbit 자체 코드 실행 아님).
표기: **확인** = 원본에서 해당 줄을 직접 봄 · **추론** = 코드 구조에서 끌어낸 판단 · **[모름]** = 원본에서 찾지 못함.

---

## 0. 한 줄 판정

레인 보고서들은 전반적으로 정확하고 보수적이다(과장보다 "모름" 표기가 많다). 그러나 (a) 레인들이 서로 다른 전제를 깔고 있어 **합치면 Orbit 기존 계약과 충돌하는 지점이 12곳** 있고, (b) 어떤 레인도 다루지 않은 **구조적 빈틈이 14곳**(특히 SLA·시간 기반 만료, 비-git 결정 대상, 프로젝트≠repo, 승인자 신원, 자동 검사 = 임의 코드 실행) 있으며, (c) 숫자가 틀리거나 근거를 못 찾은 주장이 **9건**이다. spec v0.6 의 Hermes 호출 플래그는 원본 파서와 일치했다(과대 주장 아님).

---

## 1. 빈틈 (gaps) — 레인이 다루지 않았거나 얕게 지나간 것

| # | 주제 | 왜 중요한가 | 어디를 봐야 하나 |
|---|---|---|---|
| G1 | **시간 기반 기한·SLA 모델이 계약에 없다** | Orbit 만료는 전부 "내용이 바뀌면"(tree·정책·base) 이다. `src/contract/freshness.ts` 에 `Date`·시간 글자가 하나도 없다(확인). SI/SM 첫 시나리오의 핵심(SLA 응답 기한·장애 등급별 시한)은 **시계가 필요한 만료**다. Paperclip 결정의 TTL(7일 기본·30일 상한, `decisions.ts:216-217,653-659`)은 참고가 되지만 어느 레인도 "Orbit freshness 에 시계를 넣을지, 별도 모듈로 둘지"를 묻지 않았다. 잘못 섞으면 `judge.ts` 가 벽시계에 의존해 재현 불가능해진다(D-021 반증 시험 붕괴) | `src/contract/freshness.ts`, `judge.ts:98`(순수 함수 유지), spec v0.6 `src/sism`. 권장: 시계는 `src/core/clock` 한 곳에서 주입, SLA 기한은 `sism` 의 별도 이벤트(`deadline-set`/`deadline-breached`)로 두고 `freshness` 는 손대지 않는다 |
| G2 | **비-git 결정 대상(예산 올리기·스킬 활성·SLA 예외·공수 확정)을 카드로 표현할 수 없다** | `DecisionTarget`·`Subject` 가 전부 git 값(commit·tree·policy digest)이다(orbit-now 확인). 브리프가 요구하는 카드 5종 중 4종이 git 과 무관하다. 레인들은 "카드로 보낸다"고만 쓰고 계약 변경 방식(계약 v1 일반화 vs 별도 이벤트 종류)을 아무도 결정 항목으로 올리지 않았다 | `src/contract/types.ts`(DecisionTarget), `src/runner/decisions.ts`(cardId=sha256(changeId)[:12]). 사용자 결정 필요: ① `target` 을 `{kind:"git",...} \| {kind:"budget",...}` 유니온으로 넓힘(호스트 중립 린트는 통과하지만 types.ts 변경) ② git 카드는 그대로 두고 `src/core/events` 에 비-git 카드 이벤트를 따로 둠(계약 무변경, 머지 게이트와 분리) |
| G3 | **"프로젝트" 가 무엇인지 아무도 정의하지 않았다** | 현재 Orbit 단위는 승인된 repo(`config.json repos[]`)와 `<git common>/orbit/` 서랍이다. 담당 에이전트·기억·예산·SLA 는 "프로젝트" 단위인데, SI/SM 고객사 하나가 repo 여럿(또는 repo 0개 — 운영만 하는 고객)일 수 있다. 기억 격리(브리프의 "프로젝트 간 누설 0")의 경계도 이 정의에 걸린다. 참고: `decisions.md` 에 "누설" 글자가 없다(확인) — 누설 0 은 **번호 있는 결정이 아니라 브리프 원칙**이므로 결정 문서 등재가 필요하다 | spec v0.6 `src/org`(projects 표). 권장: `project = {id, name, repos[]: approvedRepoRoot[], tracker?, customer?}` 를 1급 객체로, repo 없는 프로젝트 허용, 서랍은 repo 별 유지 + `orbit.db` 의 projects 가 묶는다 |
| G4 | **자동 검사·자동 집기 = head 코드를 사용자 권한으로 실행하는 무인 RCE 경로** | `proc.ts:40` 은 `shell:true` 로 base 정책의 명령을 실행하지만, 그 명령(예 `npm test`)이 로드하는 코드는 **head tree** 다(orbit-now RN:114). 지금은 사람이 `orbit check run` 을 칠 때만이라 D-009 "막힌 것만 폰으로" 가 성립했다. 하트비트가 이걸 자동으로 돌리면 "격리 없는 무인 실행"(합의안 9장 **뺀다** 항목, 확인)이 된다. pc-heartbeat 는 wake 프로토콜만, hm-exec 는 Docker/SSH 백엔드만 다루고, **둘을 잇는 "자동 검사는 격리 실행장소에서만" 규칙을 아무도 쓰지 않았다** | `src/runner/proc.ts:40`, `check.ts`, 합의안 9장, D-009. 권장: 자동(하트비트 발) 검사는 `exec` 모듈의 격리 백엔드(Docker/SSH/별도 OS 계정)가 설정된 프로젝트에서만 허용, 아니면 wake 영수증 `skipped(reason: no_isolated_executor)` + 사람에게 알림. 이 PC 에는 Docker·WSL 이 없어(orbit-now DE:433) 첫 시나리오에서 실측 불가 — UAT 항목에 "격리 없음 → 자동 검사 거부" 를 넣어야 한다 |
| G5 | **허용 승인자·역할 모델이 없다(팀 제품인데 신원 = TTY + 이름)** | `check.ts:134-144` 의 identityVerified 는 러너 자신의 TTY 여부다. 웹·메신저로 답이 들어오면 "누가 이 프로젝트의 승인 권한을 갖나" 를 판정할 표가 없다. Paperclip 의 board/agent actor, Hermes 의 allowlist·pairing 은 레인이 소개했지만 Orbit 쪽 **approvers 표 설계**는 비어 있다. D-001 이 "1인" 이라 생긴 공백이고, 브리프는 팀을 전제한다 | spec v0.6 `src/org`, `src/web`(세션). 권장: `project_members {project_id, person_id, role: owner\|approver\|viewer}`, 카드마다 `allowedApprovers` 스냅샷(발급 시점 고정, Paperclip 의 targetSnapshots 서명 방식 차용), 웹 세션의 person_id 로 접수. 메신저 접수는 identityVerified=false 고정 |
| G6 | **구독형 CLI(claude-code·codex)의 비용·사용량을 믿을 근거가 없다** | pc-budget 은 Paperclip 이 어댑터 자기보고를 서버가 확정한다고 했는데, Paperclip 어댑터·서버 어디에도 `max-budget-usd`/`maxBudgetUsd` 가 없다(grep 0건, 확인) — 즉 Paperclip 도 **CLI 에 돈 상한을 넘기지 못한다**. Hermes 도 `agent/`·`run_agent.py` 에 달러 예산 심볼이 없다(확인). 구독 CLI 는 토큰을 보고하되 가격이 없으므로 Orbit 예산은 **runs·wall_ms·tokens 단위가 1급, 돈은 선택** 이어야 하는데 spec v0.6 은 micro-USD 를 앞세운다 | pc-budget 제안 `metric billed_micro_usd\|runs\|wall_ms\|tokens`. 권장: 두뇌 프로파일에 `pricing: "metered"\|"subscription_included"\|"unknown"` 필수, unknown 은 돈 예산에 `unpriced` 로 기록해 기본 차단(Paperclip `unpriced_usage_policy` 기본 `block`, `budget_policies.ts:18` 확인) |
| G7 | **트래커 어댑터가 0개인데 "트래커 일감 집어 위임" 과 SM 입력(장애·변경 요청)이 설계에 들어왔다** | D-007 "업무 원본 = 트래커" 는 유지되나 `src/` 에 네트워크 코드가 0줄이다(확인). GitHub Issues 는 `gh` CLI 로, 구버전 GitLab·Jira 는 어떻게 읽을지 아무 레인도 안 다뤘다. 호스트 독립 제약 때문에 **파일 기반 일감(`.orbit/work/*.json`) 을 기본으로 두고 트래커는 선택 투영**이어야 한다 | 합의안 9장 "GitHub·구버전 GitLab 읽기 어댑터(선택 투영)". 권장: work_items 의 원본은 `orbit.db`, 트래커는 `src/org/trackers/*`(읽기 전용 동기화, 외부 텍스트는 명령이 아님) |
| G8 | **공수(시간) 입력 주체와 신뢰 수준** | SI/SM 월간 보고서의 핵심이 공수인데, "누가 적나"(사람 수동 / 에이전트 run 의 wall_ms 자동 / 둘 다) 와 "자동 공수를 고객 청구 근거로 쓸 수 있나" 를 아무도 묻지 않았다. 영수증 철학상 자동 공수는 `claimed`(주장) 이고 사람이 확정해야 `confirmed` 다 | spec v0.6 `src/sism`. 권장: `time_entries {source: human\|run, confirmed_by?}`, 월간 보고서는 confirmed 만 합산하고 claimed 는 따로 표기 |
| G9 | **메신저 경로의 view hash 문제가 미해결** | `receiveAnswer` 는 `seenViewHash` 가 발급 화면과 다르면 `VIEW_CHANGED` 로 거절한다(`decisions.ts:287` 확인). 메신저에는 "화면" 이 없다. hm-gateway 가 A(알림+딥링크만) / B(요약 해시) 를 제시했지만 결론이 없다 | `src/runner/decisions.ts:249-295`. 권장: 1차는 **A** — 메신저는 알림·딥링크·"보류" 만, approve/reject 는 웹(view hash 있음)에서. B 는 2차 |
| G10 | **node:sqlite 의 지원 수명과 API 공백** | 이 PC 실측: `node v22.23.3`, SQLite 3.51.3, `ExperimentalWarning`, 내보내기 `DatabaseSync·StatementSync·constants·backup`, **progressHandler 없음·interrupt 없음**(확인). 긴 FTS 쿼리를 중단할 수단이 없고, 최소 Node 22.x 버전은 [모름]. Paperclip 은 `node >=24.11.0`(확인) — 코드를 가져오면 Node 24 전제가 묻어온다 | `package.json engines >=22`. 권장: `engines` 를 실측한 22.x 하한으로 좁히고, DB 쿼리는 `LIMIT` 과 statement 단위 타임아웃(앱 레벨)으로 상한 |
| G11 | **ORB-6 가 main 에 없다** | `da2b977` 은 `feat/ORB-6` 에만 있고 PR 이 없다(확인). 결정 카드 위에 다섯 모듈을 얹는 spec 인데 기반이 미머지. `judgeMergeGate` 는 러너·CLI 어디서도 호출되지 않는다(주석 2곳만, 확인) → 머지 게이트(ORB-15)가 사실상 0% | `git branch --contains da2b977`. 권장: 뼈대 단계 첫 일감 = ORB-6 PR·머지, 두 번째 = `judgeMergeGate` 호출부(ORB-15 최소형) |
| G12 | **경계표(`docs/data-boundary`)에 새 행이 필요하다** | LLM API 키(Hermes 두뇌)·메신저 봇 토큰·SSH 키·원격 실행 호스트·프로젝트 기억(고객 데이터 포함 가능)·텔레그램 서버로 나가는 알림 본문. 지금 표는 "로컬 CLI 만" 전제다. 린트가 회사·장비명을 막는다(`boundary-table.test.ts:246` 확인) | `docs/data-boundary/boundary-table.md`. 권장: 통합 판정 전에 행 추가 + 새 태그·sha256 재고정 |
| G13 | **다중 카드 종류의 id·공존 규칙** | cardId 가 changeId 해시이고 changeId 에 base 가 들어 있어, 같은 head 에 base 가 바뀌면 카드가 둘 공존한다(orbit-now 확인). 비-git 카드가 생기면 id 규칙·"열린 카드 상한"(Paperclip 50, `decisions.ts:214` 확인)·만료 이벤트 종류를 다시 정해야 한다 | `src/runner/decisions.ts`. 권장: `cardId = sha256(kind + ":" + subjectKey)[:12]`, kind 별 상한 |
| G14 | **두뇌의 "읽기 전용" 플래그가 실측 안 된 기본값이다** | `agents.ts:31-39` 주석이 스스로 "기본값일 뿐(CLI 버전마다 다를 수 있다)" 이라고 쓴다(확인). Paperclip 은 반대로 **우회를 기본**으로 둔다(Codex `DEFAULT_CODEX_LOCAL_BYPASS_APPROVALS_AND_SANDBOX = true` `index.ts:14`, Claude `dangerouslySkipPermissions` 기본 `true` `execute.ts:440`, Hermes 어댑터 `--yolo` 무조건 `execute.ts:492` — 모두 확인). 두뇌 칸 규격에 **"쓰기 시도 → 거부됨" 음성 시험(프로브)** 이 없으면 읽기 전용은 믿음이지 증거가 아니다 | spec v0.6 `src/brains`. 권장: 프로브 2단계 — hello + "임시 파일 하나 써 보라" 지시 후 tree 불변 확인, 결과를 두뇌 프로파일 지문에 포함 |

---

## 2. 충돌 — 레인 제안 vs Orbit 기존 규칙, 그리고 해결안

| # | 기능(레인 제안) | 걸리는 Orbit 규칙 | 해결안 |
|---|---|---|---|
| C1 | 상주 데몬 `npx orbit up` + 하트비트 자동 검사(pc-heartbeat, spec v0.6) | 합의안 9장 "뺀다: 격리 없는 무인 실행", D-009(격리 선행), D-019(착수 조절 = 사람 속도) | 하트비트는 **무비용 사전검사**(tree 변경 감지·만료 계산·알림)까지는 항상, **코드 실행이 있는 검사**는 격리 실행장소가 있는 프로젝트에서만(G4). D-019 는 "열린 카드 수 상한으로 새 착수 억제" 로 재해석해 유지 |
| C2 | 담당 에이전트가 트래커 일감을 **자동으로 집어** 위임(브리프 ②) | D-007 "외부 텍스트는 실행 명령이 아니다", 합의안 9장 "나중: 자동 이슈 수집·무인 에이전트" | 집기는 자동, **착수는 카드**("이 일감을 두뇌 X 에 맡길까요") 로 사람이 결정. 사용자가 프로젝트별로 `autoStart: true` 를 켜면 격리 실행장소가 있을 때만 자동 착수 |
| C3 | Hermes+아무 LLM 두뇌, Orbit 자체 최소 두뇌(브리프 ①) | D-005 "기존 에이전트를 부리는 지휘자", D-003(v0.3) 토큰 저장 금지 흐름, CLAUDE.md "토큰·자격증명은 Claude 가 만들거나 입력하지 않는다" | D-005 개정안(spec v0.6 D-005′) 승인 필요. LLM API 키는 Orbit 이 **보관하지 않고** 두뇌 프로파일 `env: ["ORBIT_LLM_KEY"]` 이름만 적어 사용자 셸 환경에서 allowlist 로 전달(`review.ts:90-100` 기존 방식 그대로) |
| C4 | 메신저 게이트웨이(텔레그램 long polling)(hm-gateway, brief ④) | D-004/D-016 은 합의안 R2 에서 "MVP 뒤로" 로 수정됨, 회사망 텔레그램 차단(orbit-now DE:118), 계약 `channel: "web"\|"cli"\|"host"`(`types.ts:159`, `validate.ts:282` 확인) | 1차 채널은 **발신 전용**(ntfy/webhook/텔레그램 알림), 접수는 웹. `channel` 에 `"messenger"` 를 넣는 것은 계약 변경이므로 G2 결정과 함께 처리. 메신저 접수가 생겨도 `identityVerified:false` 고정 |
| C5 | 프로젝트별 기억 = node:sqlite FTS(hm-memory) | D-011 "프로젝트별 위키" + 합의안 R1 "MVP 기억은 결정 이벤트까지만", D-008 "로컬에 둔다" | D-011 개정(위키 → 검색 가능한 기록 서랍). 기억 원본은 **파일(마크다운/JSONL)**, FTS 는 재생성 가능한 색인(hm-memory 의 "정본/파생 분리" 그대로). 회상 주입은 프롬프트 끝 펜스 + 프로젝트 필터 강제 |
| C6 | 스킬 자동 생성 → 승인 후 활성(hm-skills) | "AI 출력 자동 실행 금지"(합의안 9장 뺀다, CLAUDE.md) | 스킬은 **텍스트 자산**으로만 다룬다. 생성 → `quarantine/` → 카드(diff 첨부) → 적용 시 `base_blob_sha` 재확인(Hermes 는 base pin 이 없다, `skill_manager_tool.py:676-690` 확인 — Orbit 이 더 엄격해야 함) → 활성. 스킬 본문을 Orbit 이 실행하는 경로는 만들지 않는다 |
| C7 | `orbit.db` 를 원본(authoritative)으로(spec v0.6) | 기존 서랍(영수증·리뷰·카드 `v<N>.*`)은 **append-only 파일 + 배타 생성(`.claim`)** 으로 fail-closed 성질을 얻는다(`fsx.ts:22`, `decisions.ts:98,295,339` 확인), D-018 "열린 형식 영수증" | **영수증·리뷰·카드 = 파일 원본 유지**, `orbit.db` = 제어면(projects·agents·work_items·wakes·runs·budgets·cost_events·notifications) + 서랍의 재생성 가능한 색인. 두 저장소 사이 교차 참조는 해시로 |
| C8 | WebSocket 실시간(pc-ui 관찰), croniter, YAML frontmatter, acpx(각 레인 참고 구현) | "런타임 의존성 0"(CLAUDE.md, `package.json` 에 dependencies 없음 확인). Paperclip 은 `ws ^8.22.0` 의존(확인), Node 24 전제 | 웹은 **SSE + Last-Event-ID**(node:http 만으로 가능), cron 은 5필드 자체 파서(hm-exec 제안대로), 스킬 메타는 JSON frontmatter, ACP 는 2차 |
| C9 | Paperclip 식 "decide = apply", Hermes 식 "승인 탭 = 즉시 resolve"(pc-org-goals, hm-gateway) | "접수만으로 승인 아님 — 머지 게이트 입력은 적용된 답만(`loadEffectiveDecisionEvents`)"(CLAUDE.md). Paperclip 은 `deliverContinuation(result,"decided")` 로 결정 즉시 후속 실행(`decisions.ts:634` 확인) | 비-git 카드(예산 올리기·스킬 활성)도 **접수 → 최신성 재확인 → 적용** 2단계 유지. 예산은 pc-budget 의 `raise_budget_and_resume` 3조건 재검증을 "적용" 단계에 둔다 |
| C10 | 두뇌 자식에 자격증명 상속(Hermes ACP·Paperclip CLI 레인 env 전체 상속 `server-utils.ts:4719-4722` 확인) | "검사 자식 프로세스에 토큰류 환경변수를 넘기지 않는다", `secrets.ts` ENV_ALLOW 27개(확인) | 모든 실행장소(local·Docker·SSH)에 **단일 env 팩토리**(hm-exec 교훈) — allowlist 27 + 프로파일 이름 명시만. 리뷰 에이전트에 HOME/USERPROFILE/APPDATA 를 주는 현재 예외는 두뇌 종류별로 재검토(claude/codex 는 설정 폴더 필요, Hermes 는 `--profile` 로 대체 가능) |
| C11 | 예산 0 = 무제한(Paperclip `amount <= 0 → "ok"`, `policyBlocks → false`, `budgets.ts:76-86,222-232` 확인) | fail-closed 기본값 | Orbit `judgeBudget` 은 **정책 없음 = HOLD 가 아니라 "예산 미설정" 경고 + 무제한 명시 플래그 `unlimited: true` 가 있어야 통과**. 0 은 "0원" 이지 무제한이 아니다 |
| C12 | 하트비트 거처: `orbit web serve` 안 vs 별도 데몬(orbit-now 열린 질문) | 상주 프로세스 0(현재), Windows 서비스 수명·재시작 복원 | 단일 프로세스 `orbit up` 안의 **단일 `reconcile()` 틱**(Paperclip 은 setInterval 중첩 가능 — `feature-flow-notes` 추론). 재시작 복원은 Hermes `pending_slot` 1회 복원(`occurrences.py:64-78` 확인) 방식 |

---

## 3. 과대 주장·오류 (원본 대조 결과)

### 3-A. 확인된 오류·과장

| # | 레인 | 주장 | 원본 대조 |
|---|---|---|---|
| O1 | hm-agentloop | "루프 상한 500/50" | `run_agent.py:241` 생성자 기본 `max_iterations = sys.maxsize`(무제한), `config_defaults.py:1361` 기본 250, `delegate_tool.py:105` `DEFAULT_MAX_ITERATIONS = 250`. **500·50 은 어디에도 없다** |
| O2 | hm-exec | "cron grace [120s, 2h]" | `cron/executions.py:34` `HANDOFF_ADOPTION_GRACE_SECONDS = 30.0`, `scheduler.py:1389-1390` claim heartbeat 60s×3 = 180s. 120s·2h 는 **찾지 못함**. `HERMES_CRON_TIMEOUT` 0=무제한·잘못된 값=600(`scheduler.py:1197-1200`) |
| O3 | hm-memory | "WAL 취약 3.7.0~3.51.2" | `hermes_cli/sqlite_runtime.py:24-31`: 3.44.6~3.44.x 와 3.50.7~3.50.x 는 **패치된 예외 구간**. 범위 서술이 과도하게 넓다(Node 내장 3.51.3 은 안전 — 결론은 변하지 않음) |
| O4 | hm-skills | "넛지 10회(문서 15/턴 vs 코드 도구호출)" 의 "문서 15" | `agent_init.py:1380` `_skill_nudge_interval = 10` 은 확인. 문서 쪽 "15" 는 `website/docs/.../skills.md` grep 0건 — **문서 불일치 주장 자체의 근거를 못 찾음** |
| O5 | hm-exec | "YOLO import 시 동결(`_YOLO_MODE_FROZEN`)" | `tools/approval.py` 에 그 이름 없음. 동작은 있을 수 있으나 **심볼명이 틀림** → 줄 번호 인용 불가 |
| O6 | pc-adapters | "Hermes 어댑터 `-Q` 사용" (codex-rea-hermes 는 "quiet:true 일 때만 -Q, 기본 false") | `hermes/src/server/execute.ts:458` 는 `["chat","-q",prompt]` 이고 `--yolo` 는 **무조건** push(`:492`). Paperclip 은 stream-json 을 안 쓰고 정규식(`:229-239`)에 의존 — codex-rea-hermes 가 맞고 pc-adapters 의 플래그 서술이 느슨하다 |
| O7 | pc-ui | "서명 키 0700 Windows 무의미" 등은 맞으나, "WS Origin/Host 검사 없음" 을 **단정** | `realtime/live-events-ws.ts` 안에는 origin 검사가 없다(확인). 그러나 `server/src/index.ts:1057` 에 "verified HTTPS origin (PAP-17158)" 주석이 있어 **업그레이드 앞단 미들웨어가 있을 가능성** — 파일 하나만 보고 전체 서버 결론을 내린 셈. "이 모듈 안에서는 없음" 으로 좁혀야 한다 |
| O8 | pc-org-goals | "decide = apply" 를 "Paperclip 에 적용 단계가 전무" 로 읽히게 서술 | `decisions.ts:614-647` 은 `decided` 상태 + idempotencyKey 재결정 멱등 + `deliverContinuation`. 적용 **단계**는 없지만 **멱등 재결정 보호**는 있다 — Orbit 이 가져갈 부분을 놓치게 한다 |
| O9 | orbit-now(요약 인용) | "291 테스트" | `test/runner`+`test/contract` 는 **파일 32개**. 291 은 테스트 케이스 수로 추정되나 이번에 실행하지 않아 미확인 — 숫자 인용 시 단위를 분리할 것 |

### 3-B. 원본으로 **확인된** 주장(과대 아님 — 그대로 신뢰 가능)

- spec v0.6:100 의 Hermes argv `chat --query-file --format stream-json --in` — 파서 `_parser.py:180/235/264/272` 전부 존재. `--format stream-json` 은 쿼리 없으면 exit 2, quiet 강제(`stream_json.py:18-30`). `-z` 는 `HERMES_YOLO_MODE=1`·`HERMES_ACCEPT_HOOKS=1` 강제(`oneshot.py:276-277`) → 금지 타당.
- Paperclip 스케줄러 `max(10000, env||30000)`(`config.ts:363-364`), 재시도 `[30_000, 30_000]` jitter 0(`retries.ts:113-117`), 재깨움 스로틀 기준 2회·120s·30분·6h lookback·샘플 8(`issue-rewake-throttle.ts:28-40`).
- Paperclip 예산: `unpriced_usage_policy` 기본 `block`, `amount<=0` fail-open, `max-budget-usd` 부재.
- Paperclip 결정: 서명 범위 `{decisionId, options, targetSnapshots}`(`decisions.ts:54-56`) — title/body 서명 밖 **맞음**. 열린 카드 상한 env ?? 50, TTL 7/30일.
- Paperclip 조직: `assertTransition` 은 멤버십 검사만(`issues.ts:312-317`), `requireBoardApprovalForNewAgents` 기본 false(`companies.ts:19-21`), `approve_ceo_strategy` 는 `runner-api-reference.ts` 한 곳(문서), cross-issue 20·2026-08-11 집행, activity_log 하드삭제(`agent-deletion.ts:24-27`)·해시체인 없음.
- Paperclip 어댑터: Codex 우회 기본 true vs 문서 "does not enable the dangerous bypass flag"(`codex-local/src/index.ts:14` vs `:236`) **충돌 확인**. Claude skipPermissions 기본 true. `testEnvironment` 호출부는 routes/agents·agent-environment-test·agent-harness-verification 세 곳, heartbeat 디스패치에는 없음. Windows `processGroupId` null(`server-utils.ts:118-120`).
- Hermes 게이트웨이: pairing TTL 3600·rate 600·lockout 3600·pending 3·실패 5(`pairing.py:32-36`). "/pair" 슬래시 명령 없음(`run_inbound.py:247` 은 behavior 분기). `/approve` 는 `resolve_gateway_approval(session_key, choice)` FIFO(`slash_commands.py:1191-1203`) — codex-rea-hermes 의 "같은 세션 A/B 대기 시 B 버튼이 A 를 풀 수 있음" 정적 위험 타당. 전달 장부 3회·백오프 (30,120)·500행(`delivery_ledger.py:33-59`).
- Hermes 기억: SCHEMA_VERSION 31, FTS_STORAGE_VERSION 3. 스킬: 설명 60자, 배치 20, `guard_agent_created` False, stale 14/archive 30, `write_approval` 기본 False(`config_defaults.py:1318,1482`), 스테이징 payload 에 base pin 없음.
- Hermes 실행: `approval.py:1184-1195` 독스트링이 "purely local non-interactive non-gateway session returns approved … trusted-by-config" 라고 **스스로 명시** — hm-exec 의 fail-open 지적 정확. ACP `stop_reason = "cancelled" if cancelled else "end_turn"`(`server.py:1006`) — 실패도 end_turn, codex-rea-hermes 정확. 비용 심볼 부재, 폐쇄망 설치 문서 부재(developer-guide 3개만 "offline" 언급).
- Orbit: `judgeMergeGate` 호출 0, `channel` 리터럴 3종, ENV_ALLOW 27, 네트워크 코드 0, `shell:true`, 내장 플래그 "기본값일 뿐" 주석, `judge.ts:160-185` 가 answer-received 를 읽음, ORB-6 미머지.

---

## 4. 차별점 — Orbit 이 두 제품보다 확실히 나을 수 있는 지점

1. **증거 기반 fail-closed 결정.** Paperclip 은 어댑터 자기보고(토큰·비용·완료)를 서버가 확정하고, Hermes 는 자기 출력(`result`·`end_turn`)이 유일한 결과다. Orbit 은 확정 tree 해시 + 직접 실행한 검사 영수증만 PASS 근거로 쓰고, 두뇌 출력은 `claimed` 로 격리한다. 두 제품 모두 "AI 지적 없음 ≠ 승인" 을 **규칙으로 강제하는 코드가 없다**.
2. **접수 ≠ 적용 2단계 + 내용 기반 만료.** Paperclip 은 decide 즉시 후속 실행(`deliverContinuation`), 서명 범위에 title/body 가 없고 TTL 만 있다. Hermes 승인은 Event.set 으로 명령이 즉시 이어진다. Orbit 은 `seenViewHash`·버전·대상 최신성을 접수와 적용에서 각각 다시 본다.
3. **호스트 독립·폐쇄망·의존성 0.** Paperclip 은 Postgres/Drizzle/Express/ws/Node 24, Hermes 는 Python 3.11+·플랫폼 SDK 다수·폐쇄망 설치 문서 없음. Orbit 은 node 내장만으로 `orbit up` 이 가능하고 구버전 GitLab·git만 환경이 1급이다.
4. **프로젝트가 주 구조(조직도는 보조).** Paperclip 은 회사→에이전트 조직도가 중심이고 프로젝트는 속성이다. SI/SM 은 "고객 프로젝트 하나에 담당 에이전트 하나" 가 자연스러운 단위라 Orbit 이 더 맞는다(G3 정의가 선행).
5. **두뇌에 저장소·토큰을 주지 않는 기본값.** 두 제품은 우회(`--yolo`, bypass, skipPermissions, pure-local auto-approve) 가 기본이다. Orbit 은 allowlist env·읽기 전용 프로파일·음성 프로브(G14)로 "기본이 안전" 을 증거로 만든다.
6. **승인 기본 ON·unmetered 명시.** Hermes 스킬 `write_approval` 기본 OFF·base pin 없음, Paperclip 예산 0 = 무제한·`requireBoardApproval…` 기본 false. Orbit 은 반대 기본값 + 무제한을 명시 플래그로만 허용.
7. **첫 화면 = 결정 큐.** Paperclip 결정 큐는 실험 플래그 뒤(`Sidebar.tsx:109` 확인)이고 5곳에 분산되며 모바일 내비에 없다. Orbit 은 "확인된 범위·빈틈·confirmed/claimed 배지" 가 붙은 결정 목록이 첫 화면이다(D-002).
8. **한국어 전문 검색을 의존성 0 으로.** Hermes 는 unicode61 + 앱 레벨 토큰화, Orbit 은 node:sqlite FTS5 trigram/2-gram 으로 같은 효과를 내장만으로 낸다(orbit-now 실측).

---

## 5. 권장 아키텍처 — 기존 계약 위에 얹는 법

### 5-1. 저장 두 층 (C7)
- **서랍(파일, 원본, append-only)**: 기존 `<git common>/orbit/{receipts,reviews,changes,logs,decisions/<card>/v<N>.*}` 그대로 + `memory/<project>/*.md|jsonl`, `skills/{active,quarantine}/<name>/SKILL.md`. 배타 생성(`fsx.ts`) 유지.
- **`ORBIT_HOME/orbit.db`(node:sqlite, 제어면 + 색인)**: `projects`, `project_repos`, `project_members`, `agents`(담당 에이전트: project_id, brain_profile, executor, schedule, budgets), `work_items`, `wake_requests`(status: queued|deferred|claimed|coalesced|skipped|completed, stateKey 멱등), `runs`(brain run 영수증 색인), `cost_events`(append-only, 멱등키+지문, metric: runs|wall_ms|tokens|billed_micro_usd, `unpriced` 플래그), `budgets`, `notifications`(outbox, 커서 CAS), `memory_fts`(external-content, 재빌드 가능), `time_entries`, `sla_policies`, `customers`. 모든 색인 표는 서랍에서 재생성 가능해야 한다(`orbit db rebuild`).
- 시계는 `core/clock` 한 곳에서 주입(G1). `contract/freshness.ts`·`judge.ts` 는 순수 함수로 유지.

### 5-2. 두뇌 칸 `src/brains`
`BrainProfile {name, kind: claude-code|codex|hermes|orbit-min|fake, cli, argv, env: string[](이름만), pricing: metered|subscription_included|unknown, readOnlyProbe: {at, treeBefore, treeAfter, passed}}` → `BrainRun {outcome: completed|failed|partial|interrupted|timeout|unknown, providerStopped: true|"unknown", tokens?, costMicroUsd?|"unpriced", sessionId?, exitCode, signal, truncated}`.
규칙: `outcome !== "completed"` 또는 `providerStopped === "unknown"` 또는 `truncated` → 해당 run 의 모든 주장은 HOLD. Hermes 는 `chat --query-file --format stream-json --in <worktree>` 만, `result` 레코드 + exit 둘 다 읽는다. 프로브(hello + 음성 쓰기 시험)는 프로파일 지문에 포함되고 CLI 버전이 바뀌면 재프로브.

### 5-3. 담당 에이전트·일감 `src/org`·`src/delegate`
`agent(project)` 는 **일감을 집고(자동) 착수를 카드로 묻는다(기본)**. `work_item {source: file|tracker, external_ref?, status, claimedBy run?, checkout: 조건부 UPDATE 1행}`. Paperclip 체크아웃(조건부 UPDATE + 409 비재시도)과 stale run 회수를 가져오되 결과를 "실행 시작/완료" 로 표시하지 않는다.

### 5-4. 하트비트 `src/heartbeat` — 단일 `reconcile()` 틱
순서: ① reap(죽은 run → `unknown` 종결, PID+시작시각 지문) ② 재시도 승격(지연 `[30s,30s]`) ③ **무비용 사전검사**(tree 변경·만료·SLA 기한 계산 — 코드 실행 없음) ④ wake 생성(`stateKey` 멱등, 진척 없는 연속 2회 → 120s×2^n, 상한 30분) ⑤ claim(`BEGIN IMMEDIATE`) ⑥ 실행 — **격리 실행장소가 있는 프로젝트만**(G4), 없으면 `skipped(no_isolated_executor)` ⑦ 알림 outbox. 틱 중첩 금지(진행 중이면 다음 틱 skip). 재시작 시 `pending_slot` 1회 복원.

### 5-5. 예산 `src/budget`
모든 진입점은 `admit(scope, estimate)` 하나. `judgeBudget(policy, observed)`(순수, 기본 HOLD) + `applyBudgetHold()`(부작용) 분리. `unpriced`·`unknown` 은 차단. 예산 미설정은 "경고 + `unlimited:true` 명시 플래그 있어야 통과". 소프트 80%/하드 100%, 인시던트 유니크, 해제는 카드(접수 → 3조건 재검증 → 적용).

### 5-6. 결정 카드 확장 `src/runner/decisions` (+ 계약 결정 G2)
카드 종류: merge(기존) · delegate-start · budget-raise · skill-activate · sla-exception · timesheet-confirm. 사용자 결정 전까지는 **git 카드만 계약 안, 나머지는 `core/events` 별도 이벤트**로 구현해 계약을 건드리지 않는다. 공통: `cardId = sha256(kind:subjectKey)[:12]`, 발급 시 `allowedApprovers` 스냅샷, HMAC 서명 범위 = 사람이 본 것 전부(제목·본문·옵션·스냅샷), 열린 카드 상한(종류별), 접수 ≠ 적용.

### 5-7. 실행 장소 `src/exec`
`Executor {kind: local|docker|ssh, run(bundle, cmd, envNames) → {rc, timedOut, infraFailed, treeAfter}}`. 단일 env 팩토리(allowlist 27 + 이름 지정), Tier-1 토큰 항상 제거, Windows 대문자 접기. git bundle 왕복(원격 git 접근 없음). `infraFailed` 는 명령 실패와 구분하고 결과는 HOLD. 이 PC 는 Docker·WSL 이 없으므로 `local` 만 UAT 가능 — docker/ssh 는 `unverified` 로 표기.

### 5-8. 기억 `src/memory`
원본 파일 + FTS5 색인(2-gram + unicode61), 쿼리에 `project_id` 필터 **강제**(SQL 함수 한 곳), 회상 주입은 user 메시지 끝 펜스 + 출처 라벨, 쓰기는 `claimed` 메모 → 사람이 `confirmed` 로 승격 가능. FTS 실패는 `fts_stale` 표시 후 재빌드(fail-open 은 색인에만, 결정 입력에는 금지).

### 5-9. 스킬 `src/skills`
제안(두뇌 출력 텍스트) → `quarantine/` → 린트(60자 설명·이름 충돌 거부·금지 패턴) → 카드 → 적용 시 `base_blob_sha` 재확인 → `active/`. 장부 JSONL append 필수(실패 시 활성 안 됨). Orbit 이 스킬 본문을 실행하는 경로 없음.

### 5-10. 게이트웨이 `src/gateway`
`Channel {enabled, send(notification) → sent|ambiguous|refused|failed}` 어댑터 계약, `enabled:false` 우선. 1차: 웹 SSE(항상) + ntfy/webhook/텔레그램 **발신 전용**. 접수는 웹(세션 person_id, view hash). 발송 본문은 코어의 단일 redaction 함수를 통과. ESTOP 파일(존재하면 모든 자동 실행 중단, 깨진 파일도 engaged).

### 5-11. 웹 `src/web`
127.0.0.1 바인딩, Host/Origin 검사와 세션 검증은 **같은 함수**(SSE·REST 공통), SSE + `Last-Event-ID` 재생 버퍼(DB `events` 표), 첫 화면 = 결정 큐(`AttentionItem {scope, gaps, confirmed, claimed, whyNow}`), staleness 는 strict 만.

### 5-12. SI/SM `src/sism`
`customers`, `sla_policies {severity → respond_within, resolve_within}`, `incidents/change_requests`(work_item 확장), `time_entries {source, confirmed_by}`, 월간 보고서 = confirmed 만 합산. SLA 기한은 `deadline-set/breached` 이벤트(시계 주입), `freshness` 와 분리.

### 5-13. 순서(브리프 ⑥ 에 추가 조건)
뼈대 전: **ORB-6 PR 머지 + `judgeMergeGate` 호출부(ORB-15 최소형) + 결정 문서 개정안(D-001·004·005·007·009·011·016·019 + 새 D-024~027: 프로젝트 정의·누설 0·비-git 카드 표현·자동 검사 격리 조건) 사용자 승인 + 경계표 새 행**. 그 다음 병렬.

---

## 부록 A. 검증 로그(원본 줄)
Paperclip: `package.json:108`, `config.ts:363-364`, `heartbeat/retries.ts:113-117`, `issue-rewake-throttle.ts:28-40`, `budgets.ts:76-86,222-232`, `budget_policies.ts:18`, `issues.ts:312-317`, `companies.ts:19-21`, `decisions.ts:54-56,214,216-217,614-659`, `cross-issue-influence-limit.ts:8-9,51`, `agent-deletion.ts:24-27`, `server-utils.ts:118-120,4719-4722`, `codex-local/src/index.ts:14,236`, `codex-args.ts:58-68`, `claude-local/.../execute.ts:440`, `hermes/src/server/execute.ts:229-239,458,492`, `live-events-ws.ts:68-147`, `index.ts:1057`, `Sidebar.tsx:109`, `server/package.json:113`, `shared/constants.ts:659-660`, `registry.ts`/`quota-windows.ts`(getQuotaWindows), `agent-harness-verification.ts:16,69-70`, `routes/agents.ts:3296`.
Hermes: `pyproject.toml:15,17`, `pairing.py:32-36`, `run_inbound.py:247`, `slash_commands.py:1191-1228`, `delivery_ledger.py:33-59`, `hermes_state_common.py:283,306`, `sqlite_runtime.py:24-31`, `config_defaults.py:1318,1361,1473,1482,1502-1503`, `skill_utils.py:822`, `skill_manager_batch.py:16`, `skill_manager_tool.py:676-690`, `approval.py:1046,1128,1184-1195`, `oneshot.py:272-280`, `model_metadata.py:272`, `main.py:1189,1786,3089`, `stream_json.py:18-30,82-96`, `_parser.py:23-24,148,180,187,235,243,262,264,272,282`, `run_agent.py:241`, `delegate_tool.py:105`, `scheduler.py:1197-1200,1389-1390`, `executions.py:34,67`, `occurrences.py:64-78`, `agent_init.py:1301,1380`, `acp_adapter/server.py:972-1006`.
Orbit: `git branch --contains da2b977` → feat/ORB-6 만; `judge.ts:78,98,160-185`; `decisions.ts:98,241,249,287,295,339,350`; `types.ts:159`; `validate.ts:282`; `secrets.ts:5-36`; `proc.ts:40`; `agents.ts:31-39,93-94`; `policy.ts:58,114,124`; `review.ts:90-100`; `check.ts:134-206`; `card.ts:201`; `fsx.ts:22`; `package.json:8-10`; `test/docs/boundary-table.test.ts:246`; `consensus-v0.5.md:116-140`; `decisions.md` D-001~D-023 머리 줄(75~642), "누설" 0건; `freshness.ts` 에 Date/time 0건; node:sqlite 실측 `{node:v22.23.3, sqlite:3.51.3, exports:[DatabaseSync,StatementSync,constants,backup], hasProgress:false, interrupt:undefined}`.

## 부록 B. 이 심사가 하지 않은 것
Paperclip·Hermes 실행·테스트 수행, Orbit 테스트 실행(291 미확인), `process-env-notes.md` 전문·`codex-rea-paperclip.template.md`·`issues/*.md` 정독(머리·크기만), 두뇌 CLI 의 실제 읽기 전용 플래그 동작 실측, Docker/SSH 실측(환경 없음).
