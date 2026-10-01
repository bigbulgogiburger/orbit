# 작업 흐름 (caseworker · Codex 검토 · 결정 문서)

> 참조 시점: 이슈를 시작·진행·마감할 때, Codex 와 토론·검토할 때, 기획 결정을 바꿀 때
> 갱신 트리거: caseworker 버전·설정이 바뀔 때, 새 함정을 만났을 때, 결정 문서 규칙이 바뀔 때

## 개요
- 스캔 경로: `.claude/harness.json`, `.claude/settings.json`, `docs/planning/`, `docs/ORB-*-dev-guide.md`
- caseworker 0.4.2 (`<P>` = `C:/Users/DBInc/.claude/plugins/cache/caseworker/caseworker/0.4.2`), 트래커 `github`(direct), mode `auto`, `review.codex_via: exec`, Herdr lanes off
- 상태 JSON `.claude/runtime/issues/<slug>.json` 은 **스크립트만** 쓴다(`issue-start`·`issue-set`·`gate`·`issue-complete`)

```mermaid
graph LR
  start --> grill --> plan -->|사용자 승인| implement --> verify[verify: Codex] --> gate --> commit --> complete
  complete -->|push·아카이브| PR --> merge --> main[로컬 main 체크아웃]
```

## 핵심 패턴
| 단계 | 명령 · 메모 |
|------|-------------|
| plan | `issue-set.mjs --merge <slug>.plan.json --from plan` → 승인 → `.draft` 를 `docs/ORB-<n>-dev-guide.md` 로 → `--stage implement` |
| implement | 레인 2개+ 면 dynamic Workflow, `opts.model` 티어(조사 sonnet · 구현/리뷰 opus · 최고난도 fable). Phase 0 공통 타입은 메인이 먼저 쓴다 |
| verify | 아래 "Codex 검토". 확정·기각은 메인이 finding 마다 한 줄 근거 → `issue-set.mjs --review <slug>.review.json` |
| gate | `gate.mjs --commit` (DoD 프로브 전부) / `gate.mjs --full` (push 전) |
| commit | `git add -A` 와 `git commit` 을 **따로** — 훅은 실행 전 판정이라 한 명령이면 DIRTY_TREE |
| complete | `issue-complete.mjs --json` → push·아카이브·트래커 전이. 댓글 op 는 GitHub 어댑터 버그로 실패 → `gh issue comment <n> --body-file` 로 직접 |

`issue-set` 메모: `--stage` 값은 `start·grill·plan·implement·review·gate·complete·archived`(verify 없음), `--dod` 는 객체 하나씩, 사람 DoD 는 `--dod-result D11 PASS`.

### Codex 검토
- Bash 백그라운드 `codex-review.sh` 는 메모리 부족 reaper 에 죽을 수 있다(2026-09-30 2회) → **Herdr pane 에 Codex 를 직접 띄우고 프롬프트 파일로 지시**:
```bash
herdr pane split w8:p1 --direction right --cwd D:/orbit
herdr agent start <이름> --kind codex --pane <id> --timeout 90000 -- -m gpt-6-sol -c model_reasoning_effort=xhigh -c check_for_update_on_startup=false -c mcp_servers.node_repl.enabled=false -c mcp_servers.playwright.enabled=false --sandbox danger-full-access --ask-for-approval never
herdr agent prompt <이름> "<프롬프트 파일> 을 읽고 그 지시대로 검토해."
timeout 580 herdr agent wait <이름> --until done --until idle --until blocked
herdr pane close <id>   # 끝나면 바로 닫는다
```
- 결과는 `.claude/runtime/review/<slug>-codex-rN.md`, 마지막 줄 `Verdict: PASS|BLOCK`
- `herdr-lanes.mjs run` 실행기는 쓰지 않는다(Codex 0.159 업데이트·신뢰 화면 처리 못 함)
- `prompt` 가 입력만 하고 제출 안 되면 `herdr agent send-keys <이름> enter`

## 결정 문서
- `docs/planning/decisions.md` 가 결정 원본(D-001~D-023). 개정은 맨 위 개정 절 + 각 항목 첫 줄에 "**YYYY-MM-DD 변경 (vX, modify|replace)**" — 원문은 남긴다
- 기획 토론 기록은 `docs/planning/debate/` (`d<N>-r<M>-claude.md` 요청 → `-codex.json` 응답, `consensus-vX.md` 합의). 현행은 `consensus-v0.5.md`
- 이슈 grill 결정은 상태 JSON `decisions` 에 남고, decisions.md 반영 여부는 사용자가 정한다

## 변경 시 주의사항
- NEVER 상태 JSON 을 손으로 편집, `--no-verify` 로 훅 우회
- NEVER 토큰·자격증명 생성·입력 — `gh auth refresh -s workflow` 같은 대화형 인증은 사용자가 바깥 PowerShell 에서
- NEVER 사용자 확인 없이 push·PR·머지·이슈 생성 같은 바깥 행동(승인은 그 건에만 유효)
- NEVER decisions.md 를 승인 전에 수정
- 자주 하는 실수: 머지 뒤 로컬 `main` 체크아웃·pull 을 잊음, 끝난 Herdr pane 을 열어 둠
