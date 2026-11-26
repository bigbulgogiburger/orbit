# 작업 흐름 (caseworker · Codex 검토 · 결정 문서)

> 참조 시점: 이슈를 시작·진행·마감할 때, Codex 와 토론·검토할 때, 기획 결정을 바꿀 때
> 갱신 트리거: caseworker 버전·설정이 바뀔 때, Codex 모델이 바뀔 때, 새 함정을 만났을 때, 결정 문서 규칙이 바뀔 때

## 개요
- 스캔 경로: `.claude/harness.json`, `.claude/settings.json`, `docs/planning/`, `docs/ORB-*-dev-guide.md`, `docs/next-steps.md` "4. 일하는 방식"
- caseworker **0.7.0**(2026-11-20 올림, 그 전 0.5.1) - 스크립트 `<P>` = `~/.claude/plugins/cache/caseworker/caseworker/0.7.0/scripts/`(Windows 는 `C:/Users/<나>/.claude/…`). 실제 쓰는 판은 `~/.claude/plugins/installed_plugins.json` 의 `caseworker@caseworker` `installPath` 로 확인한다 - 캐시 폴더에 옛 판이 같이 남아 있다
- `harness.json`(version 4): 트래커 `github`(direct, `bigbulgogiburger/orbit`), mode `auto`, `review.codex_via: exec`·`codex_timeout` 2400·`rounds_max` 2·`lanes_max` 4, `gate.timeout_s` 3600(`harness.json:71`)·`commit_budget_s` 180, `push_level` 없음(= 기본 full)
- branch 꼴 `branch_pattern`(`harness.json:15`) = `^(feat|fix)/ORB-<n>(-<n>)*(-<꼬리>)*$` - `fix/` 도 되고 여러 이슈 묶음도 된다(예: `feat/ORB-433-434-435-436`). 새로 만들 때는 `branch_template` `feat/{keys}`
- 상태 JSON `.claude/runtime/issues/<slug>.json` 은 **스크립트만** 쓴다(`issue-start`·`issue-set`·`gate`·`issue-complete`)
- Herdr 작업공간은 label `orbit` 으로 찾는다(`herdr workspace list` → `herdr pane list --workspace <id>`) - `w6` 같은 ID 는 세션이 다시 만들어지면 바뀐다

```mermaid
graph LR
  issue[gh issue create] --> start --> grill --> plan -->|사용자 승인| implement --> verify[verify: Codex] --> gate --> commit --> complete
  complete -->|push·아카이브| PR --> merge --> main[로컬 main 체크아웃·pull]
```

## 핵심 패턴
| 단계 | 명령 · 메모 |
|------|-------------|
| start | `node <P>issue-start.mjs ORB-<n> --json` → 브랜치 `feat/ORB-<n>` |
| plan | `issue-set.mjs --merge <slug>.plan.json --from plan` → 승인 → `.draft` 를 `docs/ORB-<n>-dev-guide.md` 로 → `--stage implement` |
| implement | 레인 2개+ 면 dynamic Workflow, `opts.model` 티어(조사 sonnet · 구현/리뷰 opus · 최고난도 fable). Phase 0 공통 타입은 메인이 먼저 쓴다. 지금 기본은 Codex 대화형 pane 레인 - 레인마다 worktree + `lane/<이름>` branch, 끝나면 합본 branch 에 merge(예: `lane/fu2-d` → `feat/ORB-433-434-435-436`). Claude 는 계획 승인·리뷰 기록·게이트·커밋·PR·머지만(`docs/next-steps.md` 4절). 0.7.0 에는 `herdr-lanes.mjs implement`(레인 worktree 의 변경을 패치로 회수해 `git apply --3way`)도 있다 |
| verify | `git add -A` → `codex-review.sh`(델타는 `--since <기록된 트리>`) → 메인이 finding 마다 한 줄 근거로 확정·기각 → `issue-set.mjs --review <json> [--delta]` |
| gate | `issue-set.mjs --stage gate` → 전량 `herdr-lanes.mjs gate --full --stage-all --cwd D:/orbit --json`(러너 pane 이 뜬다 - 끝나면 `herdr pane close`). 경량은 `gate.mjs --commit`, 러너 없이 전량은 `gate.mjs --full` |
| commit | `git add -A` 와 `git commit` 을 **따로** - 훅은 명령 실행 전 판정이라 한 명령이면 DIRTY_TREE/BRANCH_PATTERN |
| complete | `issue-complete.mjs --json` → push·아카이브·트래커 전이 → `gh pr create` → `gh pr merge --merge` → `git checkout main && git pull`. 미리 보기는 `--dry-run`(**`--help` 는 도움말이 아니라 실제로 돌아 push 까지 한다** - 옵션은 소스 머리 주석을 읽는다) |

게이트 단계 고르기(0.7.0 `gate.mjs`, 무거운 것은 PC 대기열에 한 줄로 서고 상한을 넘기면 exit 75):
- 커밋마다 → `gate.mjs --commit`(건드린 스택의 compile 만, 목표 180초)
- 구현 중 DoD 시험만 빨리 → `gate.mjs --try [--ids D1,D3]`(게이트 아님, 상태 JSON 에 안 남음)
- push · complete 전 → `--full`(이 저장소 설정. `--related`·`--dod` 는 `push_level` 을 바꿀 때만 의미)
- 여러 이슈를 main 에 합친 뒤 → `--main`(기록은 `<runtime>/main-gate.json`)
- 게이트가 아닌 무거운 명령(예: `npm run test:s4` 를 손으로) → `queue-run.mjs --what <라벨> -- <명령>` 로 같은 줄에 세운다. 계획 사이드카만 미리 보려면 `plan-check.mjs --json`

- `issue-set` 메모: `--stage` 값은 `start·grill·plan·implement·review·gate·complete·archived`(verify 없음), `--dod` 는 객체 하나씩, 사람 DoD 는 `--dod-result D11 PASS`. JSON 인자는 손으로 이스케이프하지 말고 `JSON.stringify` 로 파일을 만들어 넘긴다(`\u` 깨짐)
- 트래커 댓글 op 는 늘 실패한다("accepts 1 arg", GitHub 어댑터 버그) - 무해. 필요하면 `gh issue comment <n> --body-file`
- 문서만 바꾸는 일은 `docs/…` 같은 다른 이름 브랜치도 통과(`docs_only_paths`)

### 리뷰·게이트 운영 규칙
- **리뷰 기록은 수정 전에 한다.** 라운드 결과를 `issue-set --review <파일> --delta` 로 먼저 기록(그 시점 트리) → 수정·`git add -A` → `codex-review.sh --since <기록된 트리>` 델타. 마지막 PASS 기록의 트리 = 커밋할 트리여야 훅이 통과
- **약화 사본 대조**: 방어를 고칠 때마다 그 줄을 옛 버전으로 되돌린 임시 사본에서 대응 테스트가 실패하는지 보고, /tmp 백업으로 복구·`cmp` 확인
- 라운드가 끝없이 커지면 위협 모델을 프롬프트에 박는다(일상 편집·복사 실수 반례만 BLOCKER, 일부러 짠 우회는 MINOR)
- `codex-review.sh` 의 `status:"limit"` 는 판정 본문의 낱말 오탐일 수 있다 - 결과 `.md` 끝의 `Verdict: PASS|BLOCK` 줄로 판정
- 실패한 시험만 다시 돌리고, push 용 전량 게이트는 묻지 않고 돌린다. 게이트 중에는 커밋하지 않는다
- 같은 게이트가 두 번 연속 실패하면 멈추고 보고한다. 조각 안 흔들림 1~3파일은 러너가 한 번 다시 돌린다([testing.md](testing.md) ORB-424)
- 화면 소스를 고친 이슈는 DoD 시험에 `npm run test:s4`(`test/web` 전부)를 통째로 넣는다 - 골라 넣으면 놓친다
- 리뷰와 게이트를 같은 worktree 에서 동시에 시작하지 않는다(`index.lock`) - 리뷰 먼저, 조금 뒤 게이트

### Codex 검토·대화형 pane
- 모델: `gpt-6.2-sol` + `model_reasoning_effort=xhigh`(2026-11-20 지시, 그 전 2026-10-16 의 `gpt-6.1-sol`). `harness.json` 에 `review.codex_model` 이 없어 `codex-review.sh` 는 `~/.codex/config.toml` 의 `model`·`model_reasoning_effort` 를 따른다 - 바꾸려면 `--model`·`--effort` 인자 또는 harness 칸
- Bash 백그라운드 `codex-review.sh` 는 메모리 부족 reaper 에 죽을 수 있다 → 래퍼가 죽어도 `codex exec` 자식은 살아 `mktemp` 폴더에 쓴다(다시 돌리지 말고 끝을 기다려 그 파일의 `Verdict:` 를 읽음). 또는 **Herdr pane 에 Codex 를 직접 띄우고 프롬프트 파일로 지시**:
```bash
herdr pane split <orbit 작업공간의 driver pane> --direction right --cwd D:/orbit
herdr agent start <이름> --kind codex --pane <id> --timeout 90000 -- -m gpt-6.2-sol -c model_reasoning_effort=xhigh -c check_for_update_on_startup=false -c mcp_servers.node_repl.enabled=false -c mcp_servers.playwright.enabled=false -s danger-full-access -a never --no-daemon --no-alt-screen
herdr agent prompt <이름> "<프롬프트 파일> 을 읽고 그 지시대로 검토해."
timeout 580 herdr agent wait <이름> --until done --until idle --until blocked
herdr pane close <id>   # 끝나면 바로 닫는다
```
- 결과는 `.claude/runtime/review/<slug>-codex-rN.md`, 마지막 줄 `Verdict: PASS|BLOCK`
- `herdr-lanes.mjs run` 실행기는 리뷰에 쓰지 않는다(0.5.1 때 Codex 업데이트·신뢰 화면 처리 못 함 - 0.7.0 머리 주석은 기동 직후 창을 프롬프트 전에 걷는다고 하나 이 저장소에서 다시 재 보지 않았다). 게이트 러너(`herdr-lanes.mjs gate`)는 쓴다
- `prompt` 가 입력만 하고 제출 안 되면 `herdr agent send-keys <이름> enter`
- 띄운 직후 `herdr pane read` 로 화면을 먼저 본다 - 업데이트 안내·"hooks need review" 화면에 지시가 먹히면 레인이 논다. 그 화면이면 신뢰(t) 말고 건너뛰는 선택지로 넘긴 뒤 지시를 다시 보낸다
- 레인 끝은 pane 화면이 아니라 레인 보고서 파일의 끝 표식으로 본다(화면에는 내가 보낸 지시의 같은 글자가 있어 바로 걸린다). 끝나고 합쳤으면 그때 바로 pane 을 닫는다

## 결정 문서
- `docs/planning/decisions.md` 가 결정 원본(D-001~D-029). 개정은 각 항목 머리에 "**YYYY-MM-DD 변경 (사용자 승인 - …)**" 을 덧붙이고 원문은 남긴다(같은 날 두 번이면 "변경 2")
- 현행 명세는 `docs/planning/spec-v0.6.md`(구현 표시 [뼈대]/[ORB-n]). 기획 토론 기록은 `docs/planning/debate/`(`d<N>-r<M>-claude.md` 요청 → `-codex.json` 응답, `consensus-vX.md` 합의). 합의안 현행은 `consensus-v0.5.md`
- 이슈 grill 결정은 상태 JSON `decisions` 에 남고, decisions.md 반영 여부는 사용자가 정한다

## 변경 시 주의사항
- NEVER 상태 JSON 을 손으로 편집, `--no-verify` 로 훅 우회
- NEVER caseworker 스크립트를 `--help` 로 찔러 보기 - 소스 머리 주석을 읽는다
- NEVER `harness.json` 의 `gate.timeout_s` 를 저장소에서 늘려 게이트를 통과시키기 - 시간이 모자라면 사용자에게 묻는다
- NEVER 토큰·자격증명 생성·입력 - `gh auth refresh -s workflow` 같은 대화형 인증은 사용자가 바깥 PowerShell 에서
- NEVER 사용자 확인 없이 바깥 행동(새 이슈·공개 작업·제품 방향). 단 이 개발 작업의 PR 은 체크·리뷰 통과 뒤 Claude 가 직접 머지한다(제품 Orbit 의 자동 머지 금지와는 별개)
- NEVER decisions.md 를 승인 전에 수정
- NEVER 다른 작업공간(수리엔·stanley-cs 등)의 pane 을 띄우거나 닫지 않는다 - 내가 띄운 pane 만 끝나면 바로 닫는다
- 자주 하는 실수: 머지 뒤 로컬 `main` 체크아웃·pull 을 잊음, 끝난 Herdr pane 을 열어 둠, add 와 commit 을 한 줄로
