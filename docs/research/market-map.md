# 겹치는 제품 지도 (2026-09-29 조사)

Orbit 결정([decisions.md](../planning/decisions.md))에 영향을 준 제품들이다. 공식 문서를 우선했고, 공식 문서로 확인하지 못한 것은 따로 표시했다.

| 제품 | 하는 일 | 에이전트 | 실행 위치 | Orbit과 다른 점 | 출처 |
|---|---|---|---|---|---|
| Claude Code Projects (공개 베타, Pro·Max) | 대화 하나에 일을 던지면 작업마다 스레드를 띄워 병렬로 조율. "나를 기다리는 것" 목록, 프로젝트 기억(MEMORY.md) | Claude만 | 기본은 클라우드, 요청하면 내 PC(Remote Control) | 트래커 연동 없음(일은 대화에 붙여 넣음). 알림은 데스크톱 앱 중심. 클라우드 스레드는 GitHub repo만. Team·Enterprise 미지원 | https://code.claude.com/docs/en/claude-projects |
| Claude Code Remote Control | 내 PC의 세션을 폰·웹에서 이어서 조작 | Claude만 | 내 PC | 세션 단위. 대화 기록이 Anthropic 서버에 저장됨(종단간 암호화 아님) | https://code.claude.com/docs/en/remote-control |
| Claude Dispatch | 폰에서 일을 보내면 데스크톱 앱이 받아 처리 | Claude만 | 내 PC(데스크톱 앱이 켜져 있어야 함) | 트래커·완료 증거 없음 | Remote Control 문서의 비교표 |
| Claude Code self-hosted environments | 클라우드 세션을 회사 인프라의 러너에서 실행 | Claude만 | 회사 인프라 | Team·Enterprise 전용 | Remote Control 문서의 비교표 |
| Happier (오픈소스 MIT, Happy에서 갈라져 나옴) | 여러 PC의 에이전트 세션을 폰·웹·데스크톱에서 조율. 승인·알림 모음, 세션마다 worktree. (2026-09-30 보강) 전역 Inbox가 모든 세션·머신의 권한 요청·에이전트 질문·승인 요청을 모으고, 푸시가 그 세션을 바로 연다. 폰에서 diff 검토·PR, 예약 실행(실험), 외부 MCP로 승인 요청. Windows·macOS·Linux와 모바일 앱, 스타 1,798 | Claude Code·Codex 등 30여 개(ACP 규약) | 내 PC 데몬 | 세션 단위. 트래커·완료 증거·프로젝트 기억 없음. 알림 예산·묶음은 문서에서 찾지 못함. 종단간 암호화 | https://github.com/happier-dev/happier · https://docs.happier.dev/sessions/inbox-and-approvals |
| GitHub Agent HQ | 이슈 담당자로 Claude·Codex·Copilot을 지정하면 draft PR | Claude·Codex·Copilot | GitHub 클라우드 | GitHub 안에서만. Copilot 구독·요청 한도 사용 | https://github.blog/changelog/2026-02-26-claude-and-codex-now-available-for-copilot-business-pro-users/ |
| Linear 에이전트 위임 | 사람을 담당자로 둔 채 에이전트에게 위임 | Linear 자체 에이전트 + 설치한 서드파티 에이전트 | 각 에이전트의 클라우드 | Linear 안에서만 | https://linear.app/docs/assigning-issues |
| Jira Cloud 에이전트 | 업무를 Claude Agent for Jira·Jira Coding Agent·Copilot 등에 배정 | 여러 개 | 각 에이전트의 클라우드 | Jira Cloud 안에서만 | https://support.atlassian.com/jira-software-cloud/docs/work-with-ai-agents-in-jira/ |
| Cyrus (오픈소스) | Linear 이슈를 받아 worktree를 만들고 Claude Code를 돌린 뒤 진행을 Linear에 보고 | Claude Code 외 Codex 등 | 어디든 배포 | Linear 중심(README 설명만 확인) | https://github.com/cyrusagents/cyrus |
| Claude Code Routines (연구 미리보기, 2026-09-30 추가) | 일정·API·GitHub 이벤트(PR·릴리스)로 Claude Code 세션을 자동 실행 | Claude만 | Anthropic 클라우드 또는 조직 self-hosted 환경 | 실행 목록의 초록 표시는 "작업 성공"이 아니라고 문서가 직접 밝힌다. 검증은 사람이 기록을 열어서 한다 | https://code.claude.com/docs/en/routines |
| Codex 예약 작업 (2026-09-30 추가) | 일정 또는 앱 이벤트로 Codex 작업을 실행 | Codex만 | 데스크톱 앱(로컬) 또는 웹(클라우드) | 이벤트 트리거(GitHub 등)는 ChatGPT 웹·모바일에서만 | https://learn.chatgpt.com/docs/automations |
| OpenAI dots (2026-09-29 출시, 2026-09-30 추가) | 상시 가동 에이전트. ChatGPT·Slack·Teams·문자로 대화하고, 먼저 진행 상황과 판단할 일을 보낸다. 폰에서 맡기고, 변경 영상이 붙은 PR을 가져온다 | OpenAI만(GPT-6 Astra, Codex 작업 생성) | OpenAI 클라우드 컴퓨터(내 PC 접근은 선택) | 에이전트와 독립된 검증이 없다("review consequential work"). 기억을 항목별로 볼 수 없다. Pro·Business Premium 전용. 자세히는 [dots-benchmark.md](dots-benchmark.md) | https://openai.com/index/introducing-dots/ |
| PRTruth (오픈소스 MIT, 2026-09-30 추가) | PR의 주장과 이슈 수용 기준을 CI·변경 증거에 대어 PROVEN/FAILED/UNPROVEN으로 판정한다. LLM 없이 결정적으로 판정하고, JSON·PR 코멘트와 서명된 해시 주소 영수증을 낸다 | 가리지 않음(에이전트 세션 어댑터 6종) | CLI·GitHub Action | 이미 돈 CI와 GitHub checks를 증거로 읽을 뿐, 최종 tree에서 게이트를 직접 돌리지 않는다. 외부 증거 주입은 "향후"(`docs/evidence-plugins.md`). 사람의 결정 흐름과 여러 프로젝트 목록이 없다. npm `prtruth` v0.1.26, 2026-08-13 생성, 스타 0, 기여자 1명 | https://github.com/eissasoubhi/PRTruth |
| Agent Receipts (오픈소스 MIT, 2026-09-30 추가) | 에이전트 보고를 부담 없이 받아 해시 사슬 실행 영수증으로 남긴다. 실행으로 뒷받침된 주장만 사실로 올리고, 나머지는 "미검증"으로 둔다(fail-closed). 서명(Ed25519), 거짓 초록 위험 보정, 신뢰도 카드가 있다 | README에서 특정하지 않음 | 로컬(Rust 엔진, crates.io `receipts-core`) | 사람의 결정 흐름·폰이 없다. v0.2.0, 스타 2, 2026-07-15 이후 갱신이 없다 | https://github.com/inchwormz/agent-receipts |
| basecamp/gh-signoff (오픈소스 MIT, 2026-09-30 추가) | "Local CI." 사용자가 내 PC에서 테스트한 뒤 `gh signoff`로 그 커밋에 초록 commit status를 올린다. 특정 커밋·부분 서명·실패 표시. 성공 설명은 "<user> signed off"로 고정이고, Windows 실행은 작성자도 시험하지 않았다 | 가리지 않음(사람이 실행) | 내 PC(GitHub CLI 확장) | 개발자 본인의 서명이다. 최종 tree·정책 fingerprint·주장 대 증거·결정 흐름은 다루지 않는다. 스타 2,061 | https://github.com/basecamp/gh-signoff |
| constellation-works/orbit (오픈소스 MIT, 2026-09-30 추가) | 에이전트가 MCP로 작업을 올리면 지속 대기열에 넣고, 샌드박스 worktree에서 plan → execute → review 게이트를 거쳐 PR로 낸다. 파일 잠금, 감사 로그, 마찰 기록, 로컬 대시보드(`orbit web serve`), 다중 머신 분배 | Claude Code·Codex·Cursor·Copilot·Gemini 등 9종(이미 인증된 CLI를 그대로 씀) | 내 PC(로컬 우선) | 릴리스 바이너리가 macOS·Linux뿐이다(v0.25.0 기준 Windows 없음). 폰·메신저 결정 흐름이 없다(README 기준). **이름이 같다.** npm `@orbit-tools/cli`, v0.25.0(2026-09-28), 스타 11 | https://github.com/constellation-works/orbit |

## Orbit이 설 자리

(2026-09-30 v0.4 승인으로 고침 — [consensus-v0.4.md](../planning/debate/consensus-v0.4.md) 3장)

부품 하나하나는 새롭지 않다. 남는 것은 부품들의 **결합**에 대한 가설이고, 0a·1a 반증 시험(D-021)으로 판정한다.

1. **원천을 가리지 않는다.** Orbit 러너, 사람, 다른 에이전트가 만든 PR이 모두 같은 결정 카드가 된다. 만든 쪽은 신뢰 수준으로 표시한다.
2. **최신 head에 확인된 범위와 빈틈을 붙인다.** PRTruth·CI의 결과와 내 PC의 자기 신고를 구별해 보인다. 증거 엔진은 다시 만들지 않는다.
3. **사람의 답을 효력·만료가 있는 결정으로 다룬다**(D-020). 머지 승인은 GitHub 기능을 그대로 쓴다.
4. **여러 프로젝트를 한 목록에서, 내 검토 속도에 맞춰 부른다**(D-019).
5. **Windows 감독 러너**는 이 흐름에 PR을 공급하는 한 경로다. 범용 러너 자체는 차별점이 아니다.

- "작업 뒤 결정"은 Orbit만의 영역이 아니다. Happier도 주의 요청과 승인을 다룬다. 차이는 시점이 아니라, 확인 범위·빈틈을 특정 head의 결정과 만료·적용 기록에 잇는지다.
- 이전 목록(2026-09-29): Claude·Codex를 가리지 않음 / 트래커를 가로지름 / 내 PC에서 돎 / 러너가 확인한 증거로 "완료" / 메신저에서 결정·확인만 부름. 4·5번은 선행 사례가 생겨 위처럼 바뀌었다.

## 위험

- Anthropic(Projects)이나 GitHub(Agent HQ)가 트래커 연동과 다른 회사 에이전트까지 넓히면 1·2가 좁아진다.
- 세션 단위의 조율은 Happier가 오픈소스로 이미 제공한다. Orbit이 세션 관리로 경쟁하면 안 된다.
- 러너를 만들 때 Happier(MIT)나 ACP 같은 기존 부품을 다시 쓸 수 있는지는 구현 설계에서 본다.
- (2026-09-30) OpenAI dots가 5번(메신저로 먼저 찾아와 판단할 일만 부르기)과 폰에서 맡기기를 대중 제품으로 만들었다. 이제 이것은 차별점이 아니다. Orbit이 설 자리는 4번(에이전트와 독립된 검증, D-018)과 1·3번이다 — [dots-benchmark.md](dots-benchmark.md).
- (2026-09-30, 2차 토론 중 발견) 4번과 1·3번도 선행 사례가 있다.
  - PRTruth와 Agent Receipts가 "주장 대 증거, 미검증" 영수증 형식을 이미 냈다.
  - constellation-works/orbit이 "여러 에이전트 CLI를 내 PC에서 격리해 돌리고 PR로 끝내는 러너"를 macOS·Linux에서 이미 한다.
  - 셋 다 채택은 아직 작다(스타 0·2·11).
  - 폰에서 여러 세션의 승인·질문을 모으는 일은 Happier Inbox가 한다(스타 1,798, Windows 지원).
  - 로컬 검사 결과를 commit status로 올리는 일은 basecamp/gh-signoff가 한다(스타 2,061).
  - PR 승인을 정확한 diff에 묶는 일은 GitHub 보호 브랜치 설정이 한다. diff가 바뀌면 이전 승인이 무효가 된다: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
  - 이 발견을 반영한 새 위치는 2차 토론(`docs/planning/debate/d2-*`)을 거쳐 v0.4로 승인됐다(2026-09-30). 위 "설 자리"에 반영했다.
  - "Orbit"이라는 이름은 공개 전에 바꿔야 한다(D-023).
- (2026-09-30, v0.4) 선행 제품이 결합을 먼저 완성할 수 있다. 단어 출현이 아니라, 새 릴리스로 같은 오류 주입 PR 5건과 head 만료·결정 접수·적용을 재현 시험해 판단한다(consensus-v0.4 12장 8번).
