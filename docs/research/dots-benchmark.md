# OpenAI dots 벤치마킹 (2026-09-30)

OpenAI가 2026-09-29 DevDay에서 발표한 상시 가동 에이전트 "dots"를 Orbit v0.3([consensus-v0.3.md](../planning/debate/consensus-v0.3.md), [decisions.md](../planning/decisions.md))과 비교한다.

- 사실은 공식 원문으로 확인했다(2026-09-30): 발표문, 도움말 "Getting started with your dot", "Dots privacy, security, and safety FAQs", 발표문의 제품 이미지. 보도에서만 확인한 내용은 따로 표시했다.
- 출시 하루 뒤의 조사다. 요금·사용량 조건처럼 공개되지 않은 부분이 있고, 독립 평가는 아직 없다.

## 1. 한 줄 결론

dots는 Orbit이 약속하려던 경험 가운데 세 가지를 OpenAI 클라우드 안에서 먼저 대중 제품으로 만들었다: 폰에서 맡기기, 에이전트가 먼저 찾아와 판단할 일만 묻기, 영상이 붙은 PR. 하지만 **에이전트와 독립된 검증은 없다.** 공식 문서는 검증을 사람에게 넘긴다: "Dots can still make mistakes, so always review consequential work." 따라서 Orbit의 쐐기(D-018 완료 영수증)는 약해지지 않았고 오히려 더 분명해졌다. 반대로 "메신저로 찾아오는 에이전트"는 더 이상 차별점이 아니다.

## 2. dots가 하는 일 (공식 원문 기준)

| 영역 | 내용 |
|---|---|
| 정체 | 상시 가동 에이전트다. GPT-6 Astra로 돌고, 자체 클라우드 컴퓨터·브라우저·접근 권한용 고유 ID를 가진다. 플러그인으로 4,000개 이상의 앱에 연결되고, 피드백으로 배우며 24시간 일한다. |
| 채널 | ChatGPT(웹·모바일·데스크톱), Slack, Teams, 문자(iMessage·RCS, 미국 Pro 한정 베타), 음성 통화(사용자 → dot). 채널이 바뀌어도 맥락이 이어진다. dot은 진행 상황·질문·판단이 필요한 사항을 먼저 메시지로 보낸다. dot이 사용자에게 전화를 걸지는 못한다. |
| 일 맡기기 | 대화로 목표를 준다. 반복 작업은 Scheduled 탭에서 관리한다. 사용자가 없을 때는 연결된 앱을 읽기 전용 도구로 살펴 도울 거리를 찾는다(선제적 리서치). 이 도구로는 메시지 보내기, 앱 내용 변경, 브라우저·컴퓨터 제어를 하지 못한다. |
| 내 PC | 기본은 꺼져 있다. 사용자가 ChatGPT 데스크톱 앱에서 "Allow access"를 누르면 로컬 파일, Work·Codex 작업 생성, 로컬 스킬, 로컬 브라우저를 쓴다. Codex 클라우드 환경에 작업을 만들 수도 있다. |
| 개발자 사례 | 고객 피드백에서 반복되는 요청과 버그를 찾는다 → 범위를 정한다 → 구현·테스트한다 → 변경을 보여 주는 영상이 첨부된 완성 PR을 가져온다. 그동안 개발자는 다음 주요 기능을 만든다. |
| 제어 | 행동마다 네 단계 중 하나를 고르는 Custom Rules가 있다: 묻지 않고 실행 / 사전 승인 시 실행 / 실행 전 묻기 / 사용자에게 넘김. "사전 승인"은 프롬프트에서 명시적으로 요청했다는 뜻이다. 그 밖의 장치: Auto-review(끌 수 없음), 가장 민감한 행동(비밀번호 변경·송금)은 사용자가 직접 수행, "한 번 승인한 것은 지속 권한이 아니다", 일시정지, Reset(삭제). |
| 보기 | 활동 보기(Activity View)에서 진행 중·위임된 작업의 설명·상태·단계를 본다. 프로필에서 In progress / Scheduled / Completed를 보고, dot의 컴퓨터를 열어 작업을 지켜보거나 제어를 넘겨받는다. |
| 기억 | ChatGPT 기억을 이어받고, 연결 앱에서 스스로 기억을 만든다. **개별 기억은 보거나 고치거나 지울 수 없다.** 지우려면 dot을 삭제해야 한다. 앱 연결을 끊어도 이미 얻은 정보는 남는다. |
| 데이터 | OpenAI가 저장 중·전송 중 암호화한다(종단간 암호화는 아님). 모델 개선을 꺼도 안전 목적의 사람 검토는 있을 수 있다. 개인 요금제에서는 설정에 따라 dot의 작업이 학습에 쓰일 수 있다. |
| 요금 | Pro·Business Premium에 첫 dot이 포함된다. 출시 후 한 달은 사용량을 차감하지 않고, 그 뒤 조건은 미공개다. dot이 시킨 Codex·Work 작업은 기존 한도에서 차감된다. Pro는 EEA·스위스·영국을 제외한다. Enterprise는 베타이며 기본으로 꺼져 있다. |
| 화면 | 캐릭터·펫 아바타에 이름과 핸들(`@이름-dot`)이 붙는다. 대화 상단에 아바타와 상태("Thinking…")가 뜬다. 대화 옆에는 dot이 고치는 앱 화면이 나란히 보인다(예시 화면의 주소는 `127.0.0.1` 개발 서버). dot 컴퓨터 화면에는 "Watch me work, or take control"과 "Alfred has control [Take over]"가 뜬다. |

## 3. 공식 이미지가 보여 주는 결정 흐름

발표문의 이미지 한 장(분홍색 dot "Iggy")에 대화가 그대로 담겨 있다.

1. dot: "사람들이 지난 배포 뒤 iOS 베타 체크리스트를 못 찾는다고 합니다. 확인해 보니 새 사용자에게 사이드바에서 빠져 있어요. 고칠까요?"
2. 사용자: "네. 다시 넣고, 머지 전에 수정을 검토하게 해 줘요."
3. dot: "사이드바 수정이 검토할 준비가 됐습니다. …" [Review the fix]
4. 사용자: "Great work. Ship it!"

- 1~3단계는 Orbit의 결정 렌즈(D-020)와 폰 맡기기(D-007)가 하려던 흐름과 같다.
- 4단계에서 사용자는 **에이전트의 말만 듣고** 출시를 승인한다. 어떤 검사를 통과했는지, 무엇이 검증되지 않았는지는 화면에 없다. Orbit의 영수증(D-018)이 끼어들 자리가 정확히 여기다.

## 4. 겹치는 것과 Orbit에만 있는 것

### 이제 차별점이 아닌 것 (dots가 대중화함)

| Orbit의 구상 | dots | 영향 |
|---|---|---|
| 폰에서 맡기기 (D-007) | 대화·문자·Slack으로 맡긴다 | 기본 기대치가 됐다. 없으면 모자라 보인다. |
| 판단할 일만 먼저 부르기 (D-002·D-010) | 진행·질문·판단 필요 사항을 먼저 보낸다 | 차별점이 아니다. |
| 여러 프로젝트 동시 진행 (D-001) | "여러 프로젝트를 동시에 진행" | 차별점이 아니다. |
| PR에 화면 증거 (2단계) | 변경 영상이 첨부된 PR | 기대치가 올라갔다. 스크린샷만으로는 모자라 보일 수 있다. |
| 예약 실행 (뒤로 미룬 후보) | Scheduled 탭 | 차별점이 아니다. |
| 권한 단계 (D-009) | Custom Rules 4단계 + Auto-review + 넘김 | 사용자가 익숙해질 어휘가 생겼다. |

### Orbit에만 있는 것 (다시 확인)

| Orbit | dots | 근거 |
|---|---|---|
| 에이전트와 독립된 검증, 코드 상태에 묶인 영수증 (D-018) | 에이전트가 만든 PR과 영상. 검증은 사람 몫 | "always review consequential work" |
| 내 PC·내 환경이 기본 (D-003) | 클라우드 컴퓨터가 기본, 내 PC는 선택 | 회사망 repo와 로컬 DB는 내 PC 쪽이 자연스럽다 |
| Claude Code와 Codex를 함께 (D-005) | OpenAI 전용 | — |
| 들여다보고 고칠 수 있는 기억 — 출처·범위·철회 (D-011·D-020) | 개별 기억을 볼 수도 지울 수도 없다 | 안전 FAQ |
| 주의력 예산 — 검토 속도에 맞춘 착수 조절 (D-019) | 선제적 리서치로 도울 거리를 더 찾는 방향 | — |
| 종단간 암호화 (D-008) | OpenAI 보관 암호화, 사람 검토 가능 | 안전 FAQ |
| 오픈소스·무료, 이미 쓰는 구독 (D-013) | Pro·Business Premium 전용, 이후 요금 미정 | 도움말 |

## 5. 가져올 것 (제안)

1. **권한 4단계 어휘**(D-009·D-020 구현 때)
   - 행동 종류마다 "묻지 않고 / 맡길 때 명시했으면 / 실행 전 묻기 / 사람이 직접"을 고른다.
   - 사용자는 dots에서 이 어휘를 먼저 배우므로, 같은 틀을 쓰면 학습 비용이 준다.
   - "사전 승인 = 맡길 때 명시한 것", "한 번 승인은 지속 권한이 아니다"는 Orbit의 결정 효력(D-020)과 같은 생각이다.
2. **제어권 표시**
   - "claude-code가 작업 중 · portf #12 · [멈추기]"처럼 지금 누가 제어하는지 항상 보인다.
   - 감독 모드(D-009)에서 특히 필요하다.
3. **에이전트 전용 신원**
   - 러너가 push·PR·코멘트를 GitHub App(봇) 신원으로 한다.
   - 작업 프로세스에는 사용자 자격 증명을 주지 않는다는 약속(consensus 7장)을 실제로 구현하는 방법이다. 감사 추적도 쉬워진다.
4. **작업 목록 세 칸**: 진행 중 / 예약 / 완료. 프로젝트 궤도의 목록 보기에 쓴다.
5. **자기소개 온보딩**
   - 연결 직후 러너가 할 수 있는 일, 묻는 일, 절대 하지 않는 일을 말로 소개한다.
   - doctor 결과를 이 형식으로 보여 주면 첫 성공이 덜 딱딱해진다.
6. **화면 증거에 짧은 영상**(2단계)
   - dots가 "PR에 영상"을 기대치로 만들었다.
   - Orbit은 영상도 tree·환경·시각에 묶어 영수증에 넣는다. 영상은 에이전트의 시연이지 검증이 아니라는 점을 표시한다.

## 6. 가져오지 않을 것

- **불투명한 기억.** Orbit의 기억은 항목마다 출처·범위를 보이고 철회할 수 있다(D-011).
- **먼저 제안하기(선제적 리서치)를 알림으로.** 주의력 예산(D-019)과 충돌한다. 한다면 하루 묶음에만 넣는다.
- **요금·사용량의 불투명함.** Orbit은 무엇이 어느 구독으로 돌았는지 영수증에 남긴다.

## 7. 위협과 대응

- **위협**
  - dots, Claude Routines, GitHub Agent HQ가 "상시 에이전트"를 대중화하고 있다.
  - Orbit이 에이전트 실행기로만 경쟁하면 진다. 자본·모델·배포망이 모두 부족하다.
- **대응** — 차별점을 "누가 만든 결과든 증명하는 층"으로 더 분명히 한다.
  - 영수증 키트(D-018)의 GitHub Action은 dots·Codex 클라우드·Copilot이 올린 PR에도 붙을 수 있다.
  - 그러면 Orbit 러너를 쓰지 않는 사람에게도 이롭다. D-013의 "많은 이들"에 맞는다.
  - 현재 순서(D-014)에서 Action은 키트 공개 뒤 맨 마지막이다. 앞당길지는 8장의 질문으로 올린다.

## 8. 결정에 미치는 영향

> **2026-09-30 사용자 결정**
> - 채택:
>   - 권한 4단계 어휘와 러너 전용 GitHub App 신원 → D-009 보강
>   - 캐릭터 없이 상태 기호로 → 새 결정 D-022
>   - 영수증 GitHub Action을 1b에서 만들고 키트와 함께 공개 → D-014·D-017 보강
> - 채택하지 않음: 반증 시험에 dots 비교군 추가
>
> 아래는 사용자에게 올린 제안 원문이다.


- **바꿀 결정: 없음.** v0.3의 쐐기와 순서는 그대로 성립한다.
- 보강 제안 3건(승인 필요):
  1. D-009에 권한 4단계 어휘를 채택한다(5장 1번).
  2. 러너의 push·PR은 GitHub App 신원으로 한다(5장 3번).
  3. D-021 반증 시험의 비교군에 "dots가 만든 PR + 영상"을 넣는다. 조건: 사용자의 ChatGPT 요금제가 dots를 지원할 때(Pro 또는 Business Premium).
- 사용자에게 물을 것:
  - Orbit에 캐릭터·아바타를 둘 것인가? dots와 Meta Muse가 보여 주듯 2026년의 흐름이지만, Orbit의 정체성은 "정확함"(영수증)이다. Claude 권장: 캐릭터는 두지 않고, 프로젝트마다 궤도 위의 상태 기호(위성)로 에이전트 상태를 보인다.
  - 영수증 GitHub Action(다른 에이전트의 PR에도 붙는 것)을 앞당길 것인가?

## 출처

- 발표문: https://openai.com/index/introducing-dots/ (한국어판 https://openai.com/ko-KR/index/introducing-dots/)
- 도움말: https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
- 안전 FAQ: https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs
- 워크스페이스 관리: https://help.openai.com/en/articles/20001554-manage-dots-in-chatgpt-workspaces (검색 결과로만 확인)
- 보도: TechCrunch https://techcrunch.com/2026/09/29/openai-launches-dots-its-bubbly-agentic-avatar/ · VentureBeat https://venturebeat.com/technology/openai-launches-dots-always-on-ai-agent-coworkers-and-chatgpt-space-where-they-can-collaborate-with-human-teams · DataCamp https://www.datacamp.com/blog/openai-dots · 9to5Google https://9to5google.com/2026/09/29/openai-dots-agent/ · CBS https://www.cbsnews.com/news/sam-altman-openai-dots-chatgpt-agents-safety/
- 보도로만 확인한 것:
  - 협업 공간 ChatGPT Space(VentureBeat)
  - 조직용 전문 dots와 Microsoft Agent 365 통합(발표문에도 있음)
  - 캐릭터가 Meta Muse와 비슷하다는 평(TechCrunch)
