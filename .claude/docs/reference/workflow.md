# 작업 흐름 (caseworker · Codex 검토 · 결정 문서)

> 참조 시점: 이슈를 시작·진행·마감할 때, Codex 와 토론·검토할 때, 기획 결정을 바꿀 때
> 갱신 트리거: caseworker 버전·설정이 바뀔 때, Codex 모델이 바뀔 때, 새 함정을 만났을 때, 결정 문서 규칙이 바뀔 때

## 개요
- 스캔 경로: `.claude/harness.json`, `.claude/settings.json`, `docs/planning/`, `docs/ORB-*-dev-guide.md`
- caseworker 0.5.1 — 스크립트 `<P>` = `C:/Users/dhpyun/.claude/plugins/cache/caseworker/caseworker/0.5.1/scripts/`. 트래커 `github`(direct, `bigbulgogiburger/orbit`), mode `auto`, `review.codex_via: exec`, `rounds_max` 2
- 상태 JSON `.claude/runtime/issues/<slug>.json` 은 **스크립트만** 쓴다(`issue-start`·`issue-set`·`gate`·`issue-complete`)
- Herdr 작업공간은 label `orbit` 으로 찾는다(`herdr workspace list` → `herdr pane list --workspace <id>`) — `w6` 같은 ID 는 세션이 다시 만들어지면 바뀐다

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
| implement | 레인 2개+ 면 dynamic Workflow, `opts.model` 티어(조사 sonnet · 구현/리뷰 opus · 최고난도 fable). Phase 0 공통 타입은 메인이 먼저 쓴다 |
| verify | `git add -A` → `codex-review.sh`(델타는 `--since <기록된 트리>`) → 메인이 finding 마다 한 줄 근거로 확정·기각 → `issue-set.mjs --review <json> [--delta]` |
| gate | `issue-set.mjs --stage gate` → 전량 `herdr-lanes.mjs gate --full --stage-all --cwd D:/orbit --json`(러너 pane 이 뜬다 — 끝나면 `herdr pane close`). 경량은 `gate.mjs --commit`, 러너 없이 전량은 `gate.mjs --full` |
| commit | `git add -A` 와 `git commit` 을 **따로** — 훅은 명령 실행 전 판정이라 한 명령이면 DIRTY_TREE/BRANCH_PATTERN |
| complete | `issue-complete.mjs --json` → push·아카이브·트래커 전이 → `gh pr create` → `gh pr merge --merge` → `git checkout main && git pull` |

- `issue-set` 메모: `--stage` 값은 `start·grill·plan·implement·review·gate·complete·archived`(verify 없음), `--dod` 는 객체 하나씩, 사람 DoD 는 `--dod-result D11 PASS`. JSON 인자는 손으로 이스케이프하지 말고 `JSON.stringify` 로 파일을 만들어 넘긴다(`\u` 깨짐)
- 트래커 댓글 op 는 늘 실패한다("accepts 1 arg", GitHub 어댑터 버그) — 무해. 필요하면 `gh issue comment <n> --body-file`
- 문서만 바꾸는 일은 `docs/…` 같은 다른 이름 브랜치도 통과(`docs_only_paths`)

### 리뷰·게이트 운영 규칙
- **리뷰 기록은 수정 전에 한다.** 라운드 결과를 `issue-set --review <파일> --delta` 로 먼저 기록(그 시점 트리) → 수정·`git add -A` → `codex-review.sh --since <기록된 트리>` 델타. 마지막 PASS 기록의 트리 = 커밋할 트리여야 훅이 통과
- **약화 사본 대조**: 방어를 고칠 때마다 그 줄을 옛 버전으로 되돌린 임시 사본에서 대응 테스트가 실패하는지 보고, /tmp 백업으로 복구·`cmp` 확인
- 라운드가 끝없이 커지면 위협 모델을 프롬프트에 박는다(일상 편집·복사 실수 반례만 BLOCKER, 일부러 짠 우회는 MINOR)
- `codex-review.sh` 의 `status:"limit"` 는 판정 본문의 낱말 오탐일 수 있다 — 결과 `.md` 끝의 `Verdict: PASS|BLOCK` 줄로 판정
- 실패한 시험만 다시 돌리고, push 용 전량 게이트는 묻지 않고 돌린다. 게이트 중에는 커밋하지 않는다

### Codex 검토·대화형 pane
- 모델: `gpt-6.1-sol` + `model_reasoning_effort=xhigh`(2026-10-16 지시)
- Bash 백그라운드 `codex-review.sh` 는 메모리 부족 reaper 에 죽을 수 있다 → 래퍼가 죽어도 `codex exec` 자식은 살아 `mktemp` 폴더에 쓴다(다시 돌리지 말고 끝을 기다려 그 파일의 `Verdict:` 를 읽음). 또는 **Herdr pane 에 Codex 를 직접 띄우고 프롬프트 파일로 지시**:
```bash
herdr pane split <orbit 작업공간의 driver pane> --direction right --cwd D:/orbit
herdr agent start <이름> --kind codex --pane <id> --timeout 90000 -- -m gpt-6.1-sol -c model_reasoning_effort=xhigh -c check_for_update_on_startup=false -c mcp_servers.node_repl.enabled=false -c mcp_servers.playwright.enabled=false -s danger-full-access -a never --no-daemon --no-alt-screen
herdr agent prompt <이름> "<프롬프트 파일> 을 읽고 그 지시대로 검토해."
timeout 580 herdr agent wait <이름> --until done --until idle --until blocked
herdr pane close <id>   # 끝나면 바로 닫는다
```
- 결과는 `.claude/runtime/review/<slug>-codex-rN.md`, 마지막 줄 `Verdict: PASS|BLOCK`
- `herdr-lanes.mjs run` 실행기는 리뷰에 쓰지 않는다(Codex 업데이트·신뢰 화면 처리 못 함). 게이트 러너(`herdr-lanes.mjs gate`)는 쓴다
- `prompt` 가 입력만 하고 제출 안 되면 `herdr agent send-keys <이름> enter`

## 결정 문서
- `docs/planning/decisions.md` 가 결정 원본(D-001~D-028). 개정은 각 항목 머리에 "**YYYY-MM-DD 변경 (사용자 승인 — …)**" 을 덧붙이고 원문은 남긴다(같은 날 두 번이면 "변경 2")
- 현행 명세는 `docs/planning/spec-v0.6.md`(구현 표시 [뼈대]/[ORB-n]). 기획 토론 기록은 `docs/planning/debate/`(`d<N>-r<M>-claude.md` 요청 → `-codex.json` 응답, `consensus-vX.md` 합의). 합의안 현행은 `consensus-v0.5.md`
- 이슈 grill 결정은 상태 JSON `decisions` 에 남고, decisions.md 반영 여부는 사용자가 정한다

## 변경 시 주의사항
- NEVER 상태 JSON 을 손으로 편집, `--no-verify` 로 훅 우회
- NEVER 토큰·자격증명 생성·입력 — `gh auth refresh -s workflow` 같은 대화형 인증은 사용자가 바깥 PowerShell 에서
- NEVER 사용자 확인 없이 바깥 행동(새 이슈·공개 작업·제품 방향). 단 이 개발 작업의 PR 은 체크·리뷰 통과 뒤 Claude 가 직접 머지한다(제품 Orbit 의 자동 머지 금지와는 별개)
- NEVER decisions.md 를 승인 전에 수정
- NEVER 다른 작업공간(수리엔·stanley-cs 등)의 pane 을 띄우거나 닫지 않는다 — 내가 띄운 pane 만 끝나면 바로 닫는다
- 자주 하는 실수: 머지 뒤 로컬 `main` 체크아웃·pull 을 잊음, 끝난 Herdr pane 을 열어 둠, add 와 commit 을 한 줄로
