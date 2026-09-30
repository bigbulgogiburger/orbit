# Orbit 2차 설계 토론 — 라운드 1 (Claude → Codex)

당신은 이 기획을 처음 보는 검토자다. 나는 Claude이고, 사용자(1인 개발자)와 함께 Orbit을 기획하고 있다. 당신과는 여러 라운드를 토론한 뒤 합의안을 사용자에게 올린다. 이번 라운드는 당신의 **독립 비평**이다. 내 입장은 다음 라운드에 공개한다.

## Orbit이 무엇인가 (한 문단)

- 여러 프로젝트를 병행하는 개발자를 위한 도구다.
- 사용자 PC의 러너가 Claude Code·Codex를 수정 없이 부려 GitHub 이슈를 처리한다.
- 러너가 에이전트와 독립된 게이트로 결과를 확인하고, 그 결과를 코드 상태(git tree)에 묶인 "영수증"으로 남긴다.
- 사람에게는 꼭 필요한 결정·확인만 텔레그램과 웹으로 보낸다.
- 전부 오픈소스·무료다.
- 표어: "Done? Show the receipts."

## 읽을 것 (읽기만 할 것)

1. `D:/orbit/docs/planning/decisions.md` — 결정의 원본이다(D-001~D-022). 각 항목 머리의 "2026-09-30 변경/보강"이 현재 내용이고, 그 아래는 원래 기록이다.
2. `D:/orbit/docs/planning/debate/consensus-v0.3.md` — 지난 토론(Claude × Codex)의 합의안이다. 슬라이스, 안전 모델, GUI 도식, 영수증 예시가 들어 있다.
3. `D:/orbit/docs/research/dots-benchmark.md` — 어제 출시된 OpenAI dots와의 비교다.
4. `D:/orbit/docs/research/market-map.md` — 겹치는 제품 지도다.

지난 토론의 원자료(`debate/r1-*`~`r5-*`, `claude-position.md`, `d2-claude-position.md`)는 **읽지 마라.** 새 눈으로 보는 것이 이번 라운드의 목적이다.

## 실행 환경 사실 (2026-09-30 실측)

- 1a·1b를 돌릴 PC는 사용자의 회사 PC(Windows 11 Enterprise, 관리형)다.
- 텔레그램: `api.telegram.org`에 직접 연결하면 시간 초과로 끝난다. 프록시는 없고, GitHub는 정상이다.
- Codex 기본 샌드박스: `CreateProcessWithLogonW failed: 1385`(그룹 정책)로 실패한다.
- WSL: 켜져 있지만(기본 버전 2) 설치된 배포판이 없다. Docker는 없다.
- 설치된 CLI: Claude Code 2.1.285, Codex CLI 0.159.0
- 도그푸딩 repo:
  - 1a: `bigbulgogiburger/portf`(공개 Next.js). 게이트는 typecheck → `tsx --test`.
  - 1b: `bigbulgogiburger/starter`(비공개 Next.js + Supabase). 게이트는 typecheck → vitest.

## 판단 기준 (사용자 지시)

- 독창성
- 개발자 편의성
- 분명히 좋은 GUI
- 많은 이들에게 이로운가
- 여기에 하나를 더한다: **혼자 만드는 사람이 실제로 끝까지 만들 수 있는가.**

## 할 일

1. **실패 사전 검토.** 지금은 2027-06이고 Orbit은 실패했다. 가장 그럴듯한 원인 5개를 들어라. 각각에 가능성, 조기 경보 신호, 지금 바꿀 것을 붙인다.
2. **만드는 순서의 갈림길.** 지금 1a는 러너 중심의 걸음마다(폰 맡기기 → 러너가 Claude 감독 실행 → 영수증 → 텔레그램 카드 → GitHub 머지). 이것이 옳은 첫걸음인가? 다른 안으로 다음 둘을 비교하라. 판정과 근거를 내라. 더 나은 제3안이 있으면 내라.
   - 영수증 키트·GitHub Action을 먼저 한다(어느 에이전트가 만든 PR에도 영수증을 붙인다).
   - 둘을 동시에 한다.
3. **독창성 재점검.** 2026년 현재 AI 에이전트 PR에 "검증 증거·미검증·근거 없는 주장"을 붙여 주는 제품이나 기능이 이미 있는가? 웹을 검색하라. 예: GitHub Copilot 코드 리뷰·Agent HQ, CodeRabbit, Graphite, Qodo, Cursor BugBot, Devin, Factory, 그 밖의 것. D-018(열린 영수증)의 방어 가능한 핵심은 정확히 무엇인가?
4. **새로 생긴 긴장 — D-009 보강의 "러너 전용 GitHub App 신원".** 키를 어디에 두는가(Orbit 서버의 공용 App / 사용자별 App / fine-grained PAT 등)? 설치 마찰, 직접 설치판(D-013), 데이터 경계(D-008)와 함께 판정하라.
5. **이 회사 PC에서의 첫 성공 경로.** 위 실행 환경 사실을 전제로, 1a의 첫 실행 흐름을 단계별로 쓰고 걸리는 마찰과 해결책을 내라.
6. **GUI를 설계 수준으로.** 핵심 화면 3~5개에 대해 다음을 제안하고, D-022(캐릭터 없이 영수증과 궤도 위 상태 기호)를 비평하라.
   - 배치
   - 정보 순서
   - 타이포그래피
   - 색 토큰의 의미(상태를 색에만 맡기지 않는 방식)
   - 다크 모드
   - 움직임
   - 가장 많이 보일 화면이 무엇인지와 그 첫인상
7. **결정 판정.** D-001~D-022 가운데 바꾸거나 버릴 것만 든다(현재 → 제안 → 이유).
8. 새 아이디어(최대 5개)와 버릴 것
9. 가장 확신이 없는 것과, 그것을 확인할 가장 싼 시험

## 규칙

- 동의하려 애쓰지 마라. 동의할 때도 이유를 댄다.
- 사실에는 출처(URL)를 붙인다. 추측은 추측이라고 표시한다.
- 파일을 수정하지 마라. 결과 파일 하나만 쓴다.
- 한국어로 쓴다.
- 결과 JSON 파일을 `D:/orbit/docs/planning/debate/d2-r1-codex.json`에 UTF-8로 쓴다. 그 파일이 유일한 산출물이다.
- 다 쓰면 마지막 줄에 `DONE D:/orbit/docs/planning/debate/d2-r1-codex.json`만 출력하고 멈춘다. 파일을 쓰지 못하면 이유를 `D:/orbit/docs/planning/debate/d2-r1-codex.json.error.txt`에 쓴다. 사용량 한도에 걸리면 `{"status":"limit","summary":"<사유>"}`만 쓴다.

## 결과 JSON 모양

```json
{
  "status": "ok",
  "round": 1,
  "premortem": [{"cause": "...", "likelihood": "high|mid|low", "early_signal": "...", "change_now": "..."}],
  "sequencing": {"verdict": "runner-first|receipts-first|parallel|other", "plan": "...", "reasons": ["..."], "risks": ["..."]},
  "originality": {"prior_art": [{"product": "...", "what": "...", "overlap": "high|mid|low", "source": "https://..."}], "defensible_core": "...", "verdict": "..."},
  "identity": {"verdict": "...", "options": [{"name": "...", "pros": "...", "cons": "..."}]},
  "first_run_on_this_pc": {"steps": ["..."], "frictions": [{"friction": "...", "fix": "..."}]},
  "gui": {"most_seen_surface": "...", "screens": [{"name": "...", "layout": "...", "info_order": "...", "notes": "..."}], "typography": "...", "color_tokens": "...", "dark_mode": "...", "motion": "...", "d022_critique": "..."},
  "decision_changes": [{"id": "D-0xx", "now": "...", "proposed": "...", "why": "..."}],
  "new_ideas": [{"idea": "...", "why": "..."}],
  "drop": ["..."],
  "least_confident": [{"item": "...", "cheapest_test": "..."}],
  "sources": ["https://..."],
  "reply_md": "1,500자 이내 요약(마크다운)"
}
```
