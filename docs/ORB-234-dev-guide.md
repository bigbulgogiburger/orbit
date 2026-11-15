# ORB-234 — Claude Code 만 되던 세 기능을 Codex·API 두뇌로도 (관측 진단 · 오브 꾸미기 · 명령 틀 제안)

이슈 #234 · 가지 `feat/ORB-234` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 요구
| # | 요구 | 근거 |
|---|------|------|
| R1 | Codex 두뇌 에이전트로 관측 진단이 돈다 — 도구 흔적이 없으면 결과를 쓰고, 있으면 버린다 | 인수조건 1 |
| R2 | 오브 꾸미기·명령 틀 제안에서 Codex 두뇌를 고를 수 있다(서버·화면 같은 기준) | 인수조건 2 |
| R3 | `orbit`(API 직접) 두뇌도 기준에 넣는다 — 도구 없는 대화에서는 도구를 아예 보내지 않는다 | 인수조건 3 |
| R4 | 지원이 끝난 종류만 쉬운 말로 거절하고, "Claude Code 종류의 두뇌가 필요해요" 문구는 쓸 두뇌가 정말 없을 때의 쉬운 말로 바꾼다 | 인수조건 4·작업 범위 |
| R5 | 실제 Codex(맥 0.169)로 진단 1회·꾸미기 1회 — 결과 줄만 아래 "맥 실측" 에 | 작업 범위 |

## 설계 (기존 패턴을 넓힘)
- **공용 판정 한 곳**: 서버 `src/brains/types.ts` `NO_TOOL_CHAT_KINDS = [claude-code, codex, orbit, fake]` · `noToolChat(p)`(지원 끝난 프로필은 거절) · `noToolChatRefusal(기능)`. 화면 `ui/src/lib/brains.ts` 에 같은 목록 `CHAT_KINDS` · `canChatWithoutTools`. 서로 주석으로 가리킨다.
- 세 곳이 이 판정을 쓴다: `src/brains/operations.ts`(진단) · `src/brains/orb-look.ts`(오브 꾸미기) · `src/observe/template-draft-runs.ts`(틀 제안). 화면은 `ui/src/pages/org.tsx`·`ui/src/pages/observe-template.tsx`.
- **막는 대신 결과를 버린다**(#219 와 같은 방식): 세 기능 모두 읽기 전용·noTools·빈 임시 폴더로 돌리고, 도구 이벤트가 하나라도 오면 결과를 쓰지 않는다(진단 `usedTools` · 꾸미기 `usedTools` · 틀 제안 그 턴 rejected) — 그대로 유지.
- **orbit 두뇌**: 이슈 전제와 달리 orbit 은 도구(작업 폴더 읽기·쓰기·허용 명령)를 늘 보냈다. noTools 면 요청에서 `tools` 칸을 아예 뺀다(`src/brains/orbit.ts`, 빈 목록을 거절하는 공급자가 있어 칸째 뺀다).
- orbit 두뇌가 noTools 인데도 공급자가 도구 호출을 돌려주면 **실행하지 않고** 멈춘다(`failed`, 도구 흔적 이벤트를 남겨 호출측이 결과를 버림) — 도구 칸을 빼는 것만으로는 모델이 지어낸 호출(예: `read_file`)이 실행돼 그 결과가 다음 요청으로 나갈 수 있었다(Codex 리뷰, 시험 `ORB-234 orbit 도구 없는 대화`).
- `canBlockTools`(되묻기 화면용)는 그대로 둔다 — main 의 되묻기 목록이 아직 쓰고, ORB-218·219 가 그것을 바꾼다.
- Codex 의 `-a never`·명령 기능 끄기·`reasoning` 을 도구로 세지 않기는 ORB-218·219(PR #238)에 있다. 여기서 다시 하지 않고, **이 가지를 #238 가지 위로 쌓았다**(Codex 리뷰: 그 고침 없이 열면 명령 기능이 켜진 채·정상 답이 버려짐) — #238 이 먼저 머지돼야 한다. 그 뒤에도 남는 `unified_exec`(0.169 에서 끌 수 없음)는 #219 가 받아들인 위험과 같다.
- 오브 꾸미기 프롬프트: 맥 실측에서 Codex 가 "필수 키: v·base·deep·accent … 다른 키는 금지" 를 글자 그대로 읽어 accessory·eyes·pattern 을 빼먹고 양식 검사에 걸렸다 → 일곱 키를 모두 필수로 적는다(시험 `ORB-234 오브 프롬프트는 …`).

## 시험 (새 파일 없음)
- 서버: `test/observe/diagnosis-safety.test.ts`(Codex 진단 허용·orbit 프로필·hermes 거절·Codex 도구 흔적 버림) · `test/observe/diagnosis-brains.test.ts` · `test/observe/template-draft.test.ts`(Codex 틀 제안·도구 흔적 rejected·hermes 거절) · `test/web/orb-look.test.ts`(프롬프트 일곱 키·hermes 거절) · `test/web/orb-look-r1.test.ts`(Codex 오브 제안은 실행하되 명령 흔적이면 held)
- 화면: `test/web/orb195-ui.test.ts`(canChatWithoutTools·Codex·API 활성·hermes 만 "쓸 수 없는 종류") · `test/web/orb-look-r1-ui.test.ts` · `test/observe/template-ui.test.ts`
- 옛 단언("codex 는 막힘")은 새 요구로 바꿨다 — 막히는 쪽 단언은 지원 끝난 종류(hermes)로 옮겨 그대로 남겼다.

## 범위 밖
- 되묻기 대화(ORB-218·219) · Codex 인자 잠금 · `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md`

## 맥 실측
결과 줄만(원문·계정 정보 없음). 데몬을 띄우지 않고 시험 앱(임시 홈)에서 실제 codex 두뇌로 기능 코드를 직접 불렀다. 이 가지는 #238 의 Codex 잠금이 아직 없는 상태다.
- 2026-11-15 맥 · codex-cli 0.169.0 · 진단 1회 → `ok:true` · JSON(`reads`·`summary`) 읽힘 · 사용량 있음 · 도구 흔적 0
- 오브 꾸미기 1회(고치기 전) → 409 "정해진 오브 모양을 받지 못했어요" · 도구 흔적 0 · 답이 `v`·`base`·`deep`·`accent` 네 키뿐 → 프롬프트 문제로 판단해 고침
- 오브 꾸미기 1회(고친 뒤) → 200 제안 받음 · 도구 흔적 0
- 2026-11-15 #238(ORB-218·219: `-a never`·`shell_tool` 끄기·`reasoning` 을 도구로 안 셈) 위로 쌓은 뒤 다시: 진단 → `ok:true` · JSON 읽힘 · 도구 흔적 0 / 오브 꾸미기 두 번 → 둘 다 200 · run `succeeded` · 도구 흔적 0

## 후속 — UAT43 감사(S135, 2026-11-15)
- 현상: Codex 두뇌 에이전트의 일감 대화가 "저장소를 읽을 도구가 없어 확인할 수 없습니다" 라고만 하고, 띠는 "코드를 읽지 않고 진행해요(이 두뇌는 Claude Code 가 아니에요)" 뿐 — 읽게 하려면 무엇을 할지 길이 없다.
- 고침(`ui/src/lib/clarify.ts` `readNextStep`, `ui/src/components/work-chat.tsx`): 띠 끝에 이유마다 고칠 곳 링크 하나 — Claude Code 아님 → 이 에이전트 화면(두뇌 바꾸기 + 새 대화 — 대화는 시작 때 두뇌를 계속 씀, 리뷰), 읽기 전용 확인 안 됨 → 두뇌 화면, 저장소 없음·여럿 → 프로젝트, 기본 가지 커밋 없음 → 프로젝트의 '지켜볼 가지'(#243). 모르는 이유·프로젝트 없는 대화는 링크 없음. 서버 코드 읽기 조건(Claude Code 만)은 그대로 — 읽기 도구 경계(ORB-198)를 넓히지 않는다 (unattended)
- 시험: `test/web/orb198-ui.test.ts` — 이유별 링크·없음, 서버 이유 원문(`src/clarify/engine.ts`)과 맞는지, 화면 연결
