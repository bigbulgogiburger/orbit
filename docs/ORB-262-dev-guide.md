# ORB-262 — 기억: 관측 실패를 에러 낱말로 찾기 · 뒤로가기 때 고른 값 유지 · run 원값 한국어

이슈 #262 · 가지 `feat/ORB-262` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 요구
| # | 요구 | 근거 |
|---|------|------|
| R1 | 관측 에러 일감이 실패로 끝나면 그 에러 낱말(TypeError)로 기억 검색에 걸린다(가린 뒤 색인) | 인수조건 1 (K-04, 명세 §8 수용 7) |
| R2 | 기억 결과 → 일감 → 뒤로가기 하면 같은 프로젝트·검색어·결과 | 인수조건 2 |
| R3 | 기억 줄에 영어 run 종류·결과 원값이 없다 | 인수조건 3 (S081·S090) |
| R4 | 홈 피드 탭·공수 탭 고른 값이 뒤로가기 뒤에도 남는다 | 인수조건 4 (S012·S095) |

## 설계
- **실패 기억 본문**(`src/memory/memory.ts` `recordRun`): `일감: <제목>` + `일감 내용:` 일감 본문(관측 일감이면 에러 조각)을 **가린 뒤** 에러로 보이는 줄(error·exception·fail·에러·오류 …)을 최대 8줄, 줄마다 에러 낱말 앞 60자부터 200자로 고르고, 없으면 앞 400자(`workBodyOf`, GUARD:orb187 — 가리고 자른다, `addMemory` 가 한 번 더 가림). 관측 조각은 에러 앞 정상 로그가 길어 앞부분만 자르면 에러가 빠진다(Codex 리뷰 MAJOR). 기억 모듈은 관측을 import 하지 않고 일감만 읽는다.
- **한국어 표**: `RUN_KIND_LABEL` 에 RUN_KINDS 전부(AI 리뷰·스킬 만들기·스킬 시험·스킬 채점·명령 틀), 새 `RUN_OUTCOME_LABEL`(src 의 결과 글자를 모아 채움 — observe-action → 서버 행동, diagnosed → 진단함, unavailable → 두뇌를 부르지 못함, observed → 관측함, cancelled → 취소됨, rejected → 거절됨 …) — 표에 없는 값만 원문. 제목 머리(요약이 없을 때)·`결과:`·실패 원인 대체에 쓴다.
- **고른 값을 주소에**: `ui/src/lib/route.ts` `withQuery(해시, 바꿀 칸)`(순수), `ui/src/hooks/use-route.ts` `useQueryState(key, 기본값)` — 처음엔 주소에서 읽고, 고르면 `history.replaceState` 로 지금 주소의 질의만 바꾼다(기록 안 늘림·hashchange 없음, 기본값이면 칸 뺌). 기억(`?project=`·`?q=`·`?kind=`, 검색 칸도 그 낱말로), 홈 피드(`?feed=`), 공수(`?project=`·`?month=`).

## 시험 (새 파일 없음 — 샤드 배정 그대로)
- `test/memory/memory.test.ts` — 관측 일감(제목에는 에러 낱말 없음, 본문은 머리 + 정상 로그 24줄 + 에러 줄)의 실패 run → `TypeError` 로 실패 기억 1건·본문에 에러 줄·정상 로그 없음·일감 제목·비밀 값 없음·`observe-action` 원문 없음 / skill-build·cancelled·observed 가 한국어, 표에 없는 결과는 원문. 일감 내용을 빼면 실패함을 확인
- `test/web/orb208-budget-return.test.ts` — `withQuery`(칸 넣기·빼기·홈 길) / 진짜 `use-route.ts` 의 `useQueryState`: 고르면 주소에 남고 다시 열면 그 값, 기본값이면 칸 뺌·replaceState 만(빼면 실패 확인) / 세 화면 소스

## 범위 밖
- 보고서 탭(고객사·달)·다른 화면의 고른 값 · 서버 문구 해요체(#260) · `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md`

## 화면 확인
- 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4794, 프로젝트 UAT-empty·orbit-e2e-app, TypeError 관측 일감의 실패 run) · Aside repl: 기억에서 orbit-e2e-app 고르고 `TypeError` 찾기 → 주소 `#/memory?project=…&q=TypeError`, 실패 기억 1건(본문 "결과: 서버 행동 … 일감 내용: … TypeError …") → 「일감 보기」 → 뒤로가기 → 같은 프로젝트·검색어·결과 1건 — 스크린샷 scratchpad `orb262-memory-back.png`(커밋 안 함)
