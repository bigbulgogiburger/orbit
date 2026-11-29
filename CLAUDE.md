# CLAUDE.md

## Project Overview
Node.js 22.13+ · TypeScript 7 (ESM, 런타임 의존성 0, `node:sqlite`) 백엔드 + React 19 화면 - **Orbit**(가칭): 확인된 범위와 빈틈이 붙은 결정·확인만 사람에게 오게 하는 개발자·팀용 제품. 호스트(GitHub·구버전 GitLab·git만·폐쇄망)에 의존하지 않는 것이 핵심 제약(합의안 v0.5).
- 층: 바닥은 git 객체(commit·tree) 중심 **계약 v0**(`src/contract/`), 그 위에 검사 러너·AI 리뷰·결정 카드(`src/runner/`·`src/cli/`), 그 위에 **v0.6 제어면**(데몬·sqlite·127.0.0.1 웹·조직·두뇌 칸·승인 카드 + 하트비트·예산·위임·기억/스킬·머지 게이트·SI/SM·실행 장소·알림 창구·트래커·서버 관측·금고·Jenkins 배포)
- 한 프로젝트에 저장소 여럿(MSA)을 붙여 이슈 순서·배포 단계·서비스 지도로 다룬다(에픽 #468, `docs/planning/msa-v1.md`)
- **응답은 한국어로, 쉬운 말(ELI5)로** - 용어는 괄호로 한 번만
- 비공개 repo `bigbulgogiburger/orbit`, 트래커 GitHub Issues(접두사 `ORB`, 에픽 ORB-25), 현행 명세 `docs/planning/spec-v0.6.md`

## Architecture
```mermaid
graph TD
  subgraph FE["ui/ - 화면 (React 19 · vite → web/)"]
    UI[pages · components · lib/api.ts CSRF · SSE 다시 읽기]
  end
  subgraph Contract["src/contract - 계약 v0 (순수 함수)"]
    T[types · adapter] --> V[validate]
    T --> F[freshness] --> J[judge - 기본 HOLD]
  end
  subgraph Runner["src/runner · src/cli"]
    RC[check · policy · tap · secrets · store]
    RV[review · agents - 저장소 안 줌]
    RD[decisions · card - 접수 ≠ 적용]
  end
  RC & RV & RD --> J
  subgraph Plane["v0.6 제어면 - src/core/hooks.ts 에 등록, 모듈끼리 import 안 함"]
    P1[core · org 순서·서비스 지도 · approvals · notify · web · daemon · vault]
    subgraph AI["AI - src/brains/CLAUDE.md"]
      A1[brains · exec · clarify · skills · memory · delegate · heartbeat]
    end
    P2[budget · sism · gateway · tracker · observe]
    P5[merge - 로컬 머지 게이트]
    P6[deploy - 적용된 카드로 Jenkins 한 번]
  end
  A1 & P2 & P5 & P6 --> P1
  RD & J -.적용된 답 · 판정.-> P5
  UI -->|127.0.0.1 /api · 세션| P1
```

### Sub-Projects
| 영역 | 경로 | 스택 | CLAUDE.md |
|------|------|------|-----------|
| 백엔드 - 계약·러너·CLI·제어면 | `src/`(+ `bin/`·루트 `package.json`) | Node 22.13+ · TS 7 ESM · `node:sqlite` · 런타임 의존성 0 | [src/CLAUDE.md](src/CLAUDE.md) |
| AI - 두뇌·에이전트 실행 | `src/brains`·`exec`·`clarify`·`skills`·`memory`·`delegate`·`heartbeat` | 백엔드와 같음(그 위에 더 붙음) | [src/brains/CLAUDE.md](src/brains/CLAUDE.md) - 다른 여섯 폴더의 CLAUDE.md 는 `@` 한 줄로 불러옴 |
| 화면 | `ui/` → 빌드 결과 `web/` | React 19 · vite 8 · Tailwind 4 · shadcn | [ui/CLAUDE.md](ui/CLAUDE.md) |
- 세션은 늘 루트에서 시작한다. 하위 CLAUDE.md 는 그 폴더 파일을 읽을 때 붙는다 - BE 일이면 `src/CLAUDE.md`, AI 일이면 그것과 `src/brains/CLAUDE.md`, 화면 일이면 `ui/CLAUDE.md` 를 먼저 읽는다(`test/` 만 고칠 때는 아무것도 저절로 붙지 않는다)
- 시험은 둘 다 루트 `test/`(화면 시험은 `ui/src` 순수 함수 import · 소스 글자 읽기 · esbuild + node:vm 렌더) - 게이트·`npm test` 는 루트 하나, 게이트는 조각 `test:s1`~`s5`

| 무엇 | 경로 |
|------|------|
| **다음 할 일 · 다른 PC 에서 이어받기** | `docs/next-steps.md`(Claude 메모리는 PC 마다 따로 - 새 PC 에서는 이것부터) |
| AWS 종단 시험·UAT 처음부터(Windows 포함) | `docs/e2e-aws-runbook.md` · 도구 원본 `e2e/` |
| Orbit 자신의 검사 규칙표 | `.orbit/policy.json`(typecheck → test, TAP) |
| 결정 원본 | `docs/planning/decisions.md` D-001~D-029(사용자 승인으로만 변경) |
| 공개 경계표 | `docs/data-boundary/`(공개 repo 로 나감 - 고치면 새 태그·sha256 로 다시 고정), 린트 `test/docs/` |
| 기획 토론·역분석 | `docs/planning/debate/`(합의안 `consensus-v0.5.md`) · `docs/research/hermes-paperclip/` |
| 이슈 가이드 | `docs/ORB-<n>-dev-guide.md`(caseworker plan 산출물) |
| 구조 결정 기록 | `docs/adr/`(0001 CLAUDE.md 셋 · 0002 화면 도장에서 `.md` 빼기 · 0003 AI CLAUDE.md 와 `@` 불러오기) |
| CLAUDE.md · 참조 문서 변경 기록 | `.claude/docs/CHANGELOG.md`(지난 Last Updated) |

## Commands
```bash
npm run typecheck                                   # tsc (noEmit) - src·test
npm test                                            # tsx --test --test-concurrency=4 "test/**/*.test.ts"
npm run test:shards-check && npm run test:s4        # 게이트 조각(s1 runner · s2 merge/deploy/observe · s3 · s4 web · s5 나머지), 화면 이슈는 s4 통째
npm run orbit -- check run                          # 승인한 repo 의 확정 tree 를 직접 검사(ORB-3), 먼저 orbit repo add
npm run orbit -- review run --agent codex           # 고정 diff 를 AI 에게 읽기만 시킴(ORB-13). 지적 없음은 승인이 아니다
npm run orbit -- card issue                         # 결정 카드 발급(ORB-6). card answer 는 터미널에서 사람이, card apply 는 최신성 다시 확인
npm run orbit -- up                                 # v0.6 데몬 + 127.0.0.1 웹(로그인 링크는 터미널에만)
npm run orbit -- doctor                             # 이 PC 준비 상태 + 바깥으로 보낼 수 있는 곳 · 텔레메트리 없음(ORB-17)
npm --prefix ui run build                           # 화면 소스(ui/) → web/ (= npm run build:ui), verify 는 재현 확인
npm run build                                       # 배포용 dist/ (npm pack → npx ./orbit-*.tgz up)
```

## Key Rules (BE·화면 공통 - 영역 규칙은 각 하위 CLAUDE.md)
- NEVER 판정 기본값 `"HOLD"` 를 바꾸거나 `"unknown"`·모름을 통과로 가는 길을 만들지 않는다 - 서버 판정도 화면 표시도 fail-closed
- NEVER 결정·승인 카드의 접수된 답·사람 검토 기록·AI "지적 없음"을 승인으로 치지 않는다 - 효력은 **적용된** 카드 답만(게이트 입력 `loadEffectiveDecisionEvents`, 화면 `isEffective`)
- NEVER 창구·트래커·관측·배포의 비밀 값과 Orbit 로그인 링크·쿠키·CSRF 를 DB·감사·오류·로그·화면에 남기지 않는다 - 이름 또는 OS 금고 ref 만(D-003), 금고가 없으면 평문 대체 저장 금지. 비밀 넣기·지우기는 전체 owner
- NEVER `docs/planning/decisions.md` 를 사용자 승인 없이 고치지 않는다 - 바뀌면 항목 머리에 "YYYY-MM-DD 변경" 을 덧붙이고 원문은 남긴다
- NEVER `docs/data-boundary/boundary-table.md` 에 회사·고객·장비명·내 PC 실측값을 쓰지 않는다 - 공개 전에 사람이 전문을 읽는다
- NEVER 테스트를 약하게 고쳐 초록을 만들지 않는다 · main 에 직접 코드 커밋하지 않는다(caseworker 훅이 막음)
- NEVER 사람에게 보이는 글(화면·서버)에 긴 줄표(U+2014)·옛 억지 용어를 쓰지 않는다 - `-`, 「버튼」·「모델」·「실행 환경」·「모니터링」·「이슈」(#340·#432, `orb432-voice`·`orb340-terms` 가 `src`·`ui/src` 를 함께 훑음). 코드 이름·DB 표지는 그대로
- NEVER 카드 viewHash·merge `gateHash`·push viewHash 에 든 글, 오류 코드·HTTP 상태·판정에 묶인 글을 말투 때문에 서버에서 바꾸지 않는다 - 열린 카드가 밀려난다. 보이는 말은 화면 표에서만 바꾼다(#436)

## Git Conventions
- 커밋: `<type>: <설명>` (feat·fix·docs·refactor·test·chore·perf), 본문에 `Refs ORB-<n>`, 끝에 Co-Authored-By·Claude-Session 줄
- 브랜치: `feat|fix/ORB-<n>(-<n>)*`(caseworker `branch_pattern`, 여러 이슈 묶음 허용, 문서만이면 다른 이름도 통과) · PR 본문 끝 `🤖 Generated with [Claude Code]` + 세션 URL, 머지 후 로컬 `main` 체크아웃·pull
- 화면 소스를 고친 커밋에는 다시 빌드한 `web/` 도 같이 넣는다(`test/web/ui-bundle.test.ts`)

## Environment
- Windows 11 + Git Bash. git autocrlf - 작업 사본 CRLF, 스크립트는 읽을 때 CRLF 정규화
- 맥(macOS · zsh · LF)에서도 개발한다 - PC 를 옮기면 `docs/next-steps.md` 2절부터. 맥은 `/var`·`/tmp` 가 바로가기라 경로는 실제 경로로 비교한다(#212)
- Herdr 작업공간은 label `orbit` 으로 찾는다(ID 는 바뀜). 내가 띄운 pane 은 끝나면 바로 닫는다
- 토큰·자격증명은 Claude 가 만들거나 입력하지 않는다(`gh auth refresh` 등은 사용자가 바깥 PowerShell 에서)

## Skills
| Skill | 언제 |
|-------|------|
| `/caseworker:issue ORB-<n>` | 이슈 착수 → grill → plan(승인) → implement → verify(Codex) → gate → commit → complete |
| `/caseworker:new` | 문서·한 줄에서 이슈 등록 |
| `/caseworker:grilling` | 갈림길을 한 번에 하나씩 묻기 |
| `/uat` | 실제 빌드를 실제로 조작하는 인수 테스트 회차 |
| `/organize-claude-md` | 이 파일·하위 CLAUDE.md·reference 재구성 |

## Reference Docs
| 문서 | 참조 시점 | 경로 |
|------|----------|------|
| 아키텍처 | 파일 추가·모듈 경계·hook·어느 문서를 볼지 | `.claude/docs/reference/architecture.md` |
| 테스트 | 테스트·fixture·DoD 프로브 작성 | `.claude/docs/reference/testing.md` |
| 빌드 설정 | tsconfig·npm·배포·Windows 함정 | `.claude/docs/reference/build-config.md` |
| 작업 흐름 | caseworker 단계·Codex 검토·결정 문서·PR | `.claude/docs/reference/workflow.md` |
| 계약 규칙 (BE) | 유효기간·판정·검사기 규칙을 고치거나 쓸 때 | `.claude/docs/reference/domain-contract.md` |
| 검사 러너 (BE) | 정책·영수증·AI 리뷰·결정 카드·머지 게이트, `src/runner/` | `.claude/docs/reference/runner.md` |
| 두뇌·실행 장소 (AI) | `src/brains/`·`src/exec/`, 격리 인자·읽기 전용 확인 | `.claude/docs/reference/brains.md` |
| 웹 서버·API (BE) | `src/web/`, 권한 검사 고르기·서버 보안·변경 보기·활동·일꾼 줄 | `.claude/docs/reference/web-api.md` |
| 비밀·금고 (BE) | 자식 환경·모델 키·금고 ref·`getMany`·가리기 제공자·Orbit 로그인 값 가리기 | `.claude/docs/reference/secrets.md` |
| 스킬 (AI) | `src/skills/`, 꾸러미·카드·만들기 대화·채점 | `.claude/docs/reference/skills.md` |
| 되묻기 대화 (AI) | `src/clarify/`, 에이전트 만들기 대화·일감 대화·기존 이슈 정리(apply)·되묻기 두뇌 | `.claude/docs/reference/clarify.md` |
| 서버 관측 (BE) | `src/observe/`, AIOps(D-028) | `.claude/docs/reference/observe.md` |
| 배포 (BE) | `src/deploy/`, Jenkins·배포 카드·unknown 조정(D-012) | `.claude/docs/reference/deploy.md` |
| 화면 (FE) | `ui/src/`, 해시 길·SSE·카드 답·CSP·빌드 도장·lib 묶음 | `ui/.claude/docs/reference/ui.md` |
| 화면 말·틀 (FE) | 화면 글·금지 낱말·말투 시험·공용 틀(`PageHeader`·`StatusStrip` 등) | `ui/.claude/docs/reference/ui-copy.md` |
| 계약 해설(사람용) | 양식 개념 설명 | `docs/contract-v0.md` |

---
Last Updated: 2026-11-30 - PR #500 화면 수정(#488 · #498 · #499)을 `ui.md` · `ui-copy.md` 에 반영, 화면 시험 수 229 → [변경 기록](.claude/docs/CHANGELOG.md)
