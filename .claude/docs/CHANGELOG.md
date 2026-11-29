# CLAUDE.md · 참조 문서 변경 기록

> 제품 릴리스 노트가 아니다. 루트 · `src/` · AI(`src/brains/`) · `ui/` CLAUDE.md 의 지난 `Last Updated` 와 문서 정리 이력을 새것부터 적는다([ADR-003](../../docs/adr/0003-ai-claude-md.md) 결정 5). 각 CLAUDE.md 의 `Last Updated` 는 최신 한두 줄만 두고, 밀려난 줄은 여기로 옮긴다.

## 2026-11-30 - `/organize-claude-md` 증분(기준 0453aee, PR #500 · #503)
- [루트] Last Updated: 2026-11-28 - AI 를 넷째 CLAUDE.md(`src/brains/`)로 나눔(ADR-0003) · MSA 한 줄 · 참조 문서 앵커 줄 번호 맞춤
- [ui] Last Updated: 2026-11-28 - lib 61 · 시험 220여 개 · MSA 이슈 연결(`work-links`·`work-wait`)
- [참조] `ui-copy.md` `StatusStrip` 다음 행동 칸 줄바꿈(#488), `ui.md` 이슈 연결 줄에 `waitTitle`(#499) · 배포 화면에 `OrderSteps` 줄바꿈(#498) · `cardBodyView` 의 '먼저 배포할 대상' 줄(#499), 화면 시험 수 213 → 229(`test/web` 172 → 185 · `test/observe` 11 → 12)
- [src] · [AI] 바뀐 코드 없음 - 그대로

## 2026-11-28 - `/organize-claude-md full nested be/fe/ai`
- [루트] AI 를 넷째 CLAUDE.md 로(Sub-Projects 표 · 아키텍처 그림 · 먼저 읽을 파일), 개요 긴 줄(435자)을 셋으로 나눔, MSA 한 줄(`docs/planning/msa-v1.md`), 문서 표의 brains · clarify · skills 를 (AI) 로, 이 변경 기록 줄
- [src] AI 폴더 일곱을 [src/brains/CLAUDE.md](../../src/brains/CLAUDE.md) 로 가리킴, 스킬 NEVER 를 AI 파일로 옮김, 새 NEVER: 순서 모름(#469 · #471 · #474) · 다른 저장소 `after` 근거(#475) · MCP 끄기 · `mustHold` · 자료 울타리, hook 줄(474자)을 둘로 나눔
- [AI] 새로 만듦 - 범위 표 · 시험 조각 · brains(#412 · #377 · 모델 키 방식) · clarify · skills · 위임 작업공간 · 앞 이슈 블록 · 진행 단계 · 모르는 종료(#67) · 메모리(#73). 얇은 불러오기 파일 여섯(`exec` · `clarify` · `skills` · `memory` · `delegate` · `heartbeat`)
- [ui] lib 58 → 61, 시험 200여 → 220여 개, `work-links` · `work-wait`
- [참조] `architecture.md` 에 MSA M1(#469~#473) 데이터 · 자동 집기 건너뜀 · 위임 HOLD · 앞 이슈 블록, `ui.md` lib 묶음 「이슈 연결(MSA)」, 7개 문서의 코드 줄 번호 앵커 37곳을 지금 코드에 맞춤(그 문서 줄을 쓴 커밋의 코드 줄로 찾아감)

## 2026-11-26 - #443 (PR #444)
- [루트] Last Updated: 2026-11-26 - #443 참조 문서 14개를 #332~#442 코드와 대조 · `ui.md` 를 `ui.md`+`ui-copy.md` 로 나눔 · 공통 NEVER(사람 글 낱말·묶인 글) · 화면 도장이 `ui/` 의 `.md` 를 빼게(ADR-0002)
- [src] Last Updated: 2026-11-26 - #443 clarify 모듈 · hook 둘 · 비밀 가림(#413·#415)·금고 못 읽음(#435)·배포 commit 고정(#434)·SSH 지문(#431) NEVER · 해요체 줄을 #436 뒤 방침으로
- [ui] Last Updated: 2026-11-26 - #443 페이지 25 · hooks 7 · lib 58 · 시험 200여 개로 바로잡음 · `ui-copy.md` 로 말·틀 규칙 분리 · 서버 소스 import 목록 · 배포 commit 고정(#434)·규칙 값 가림(#435) · 도장이 `.md` 를 빼게(ADR-0002)

## 그 전
- 2026-11-16 PR #335(`docs/organize-2026-11-16`) · 2026-10-28 PR #142(`/organize-claude-md full`) - git 이력에 있다
