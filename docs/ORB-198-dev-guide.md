# ORB-198 개발 가이드 — 에이전트와 채팅 → 되묻기 → 일감 초안 → 맡기기

에픽 #193 의 셋째 조각. 에이전트 상세 화면에서 그 에이전트와 채팅한다. 묻는 말엔 바로 답하고, 시키는 일은 되물어(최대 20번) 일감 초안을 낸다. 사람이 초안을 고쳐 [맡기기]를 누르면 기존 일감 만들기 → 기존 맡기기가 한 번에 돈다. #197 의 되묻기 장치(`src/clarify/`)에 목적 `work` 를 얹었다 — 장치를 뜯어고치지 않았다.

## 무엇이 바뀌나
| 층 | 파일 | 바뀜 |
|----|------|------|
| 되묻기 | `src/clarify/purposes.ts` | `WORK_PURPOSE`(칸 goal·done 필수 / scope·constraints·priority, `mayAnswer`, `repo-read`, 초안 `{title, body, kind, priority, openQuestions}`), `Draft = AgentDraft \| WorkDraft` |
| | `src/clarify/store.ts` | `data` 에 `turns`·`repo`·`brainNote`(마이그레이션 없음), `MAX_TURNS=40`, 에이전트마다 열린 일감 대화 하나, `listSessions` 의 agentId·workItemId, `linkWork` |
| | `src/clarify/engine.ts` | `{answer}` 턴, 40턴 상한, `readPlan`(코드 읽기 조건)·`readTool`(읽기 3종 판정)·사본 변경 감지, 에이전트 자료 블록, `workBrain`·`startWorkClarify`, `markSaved` 는 에이전트 대화만 |
| 두뇌 | `src/brains/types.ts`·`claude.ts` (R1) | `BrainTask.onToolUse` — 도구 입력 구조 원문(판정 전용, 저장 안 함) |
| 러너 | `src/runner/tree-copy.ts` (새) | `copyTree`·`treeCopyDigest`·`safeTreePath` — `ls-tree` + `cat-file --batch` 로 원본 `.git` 을 건드리지 않는 사본 |
| API | `src/web/api/clarify.ts` | 목적별 권한(work = `canApprove`), `POST /api/clarify/:id/commit`(여기서만 `createWork`·`beginDelegate`), 목록 `canChat` |
| 화면 | `ui/src/components/work-chat.tsx`·`work-draft-card.tsx` (새), `clarify-chat.tsx`(`readOnly`·두뇌 턴), `lib/clarify.ts`, `pages/org.tsx`(대화 칸), `pages/work.tsx`(이 일감을 만든 대화) | |
| 시험 | `test/clarify/orb198-work.test.ts`·`work-helpers.ts`(새), `helpers.ts`(읽기 도구·사본 쓰기 흉내), `test/web/orb198-commit.test.ts`·`orb198-ui.test.ts`(새), `test/web/authz.test.ts`(ORB-198 블록), `test/runner/orb198-tree-copy.test.ts`(새) | |

## 확정된 설계(지시서 10개)와 둔 곳
1. 대화창 — `AgentPage` 의 "대화" 칸(`AgentWorkChat`), 열린 대화 하나(서버가 `createSession` tx 에서 강제), 지난 대화 읽기 전용 + 일감 링크. 바꾸는 길은 `canApprove`, 읽기는 누구나.
2. 두뇌 — `workBrain`: 에이전트 두뇌 → 다른 되묻기 두뇌(`brainNote`) → HOLD + "일감을 직접 만들어 맡기기". 에이전트 이름·직함·역할·지침은 `dataBlock`.
3. 답/되묻기 — `{answer}` 는 혼자·질문 단계만, `asked` 그대로. `data.turns` 40 이면 입장·run 전에 HOLD.
4. 코드 읽기 — `readPlan` 네 조건 전부일 때만 저장 프로필 그대로 + 사본 cwd. 아니면 도구 0개 + 이유. 읽기 3종 밖 도구·사본 밖 경로·사본 변경 → 턴 무효(감사 `code`).
5. 초안 — 모르는 키(담당·자동 시작·권한·두뇌) = 형식 오류 → 서버 대체 초안. 빠진 필수 칸·열린 질문은 본문 "확인 필요" 절.
6. 맡기기 — `src/web/api/clarify.ts` 의 commit 라우트(웹 API 층). `src/clarify/` 는 `createWork`·`beginDelegate` 를 import 하지 않는다.
7. 결과 — 화면 `WorkResult` 가 기존 `GET /api/work/:id/runs`.
8. 보관 — 대화는 가린 채 `clarify_sessions.data`, `work_item_id` 로 일감에 이어짐. 일감 상세 `MadeByChat`.
9. 문구 — `질문 n/20 · 두뇌 턴 n/40`, [지금 초안 만들기] 늘, 요약 5번마다(서버), 모델 글은 `Prose`.
10. #197 교훈 — 점유는 주인 토큰(commit 도 `claim("commit")` → `linkWork` 가 토큰 조건), 요약 줄 뒤 보기, 개발 모드 밖 fake 금지(`clarifyKind` 그대로).

## 지시서와 다르게 한 것
- **tree 사본 헬퍼를 새로 만들었다.** 지시서는 "검사 러너가 확정 tree 를 푸는 기존 헬퍼 재사용"과 "저장소의 `.git` 과 설정을 건드리지 않는다"를 함께 요구한다. 기존 헬퍼(검사 러너 `check.ts`·위임·루틴·머지)는 모두 `git worktree add` 라 원본 `.git/worktrees` 에 쓴다. 안전 조건(원본 바이트 동일)을 지키려고 같은 git 호출 규칙(`invocation` — 허용 목록 환경·fsmonitor 끔·replace refs 무시)으로 읽기만 하는 두 명령을 쓰는 `src/runner/tree-copy.ts` 를 더했다. 바깥 프로그램(tar)은 쓰지 않는다.
- `startClarify`(옛 길)로 `work` 를 열면 여전히 HOLD — 일감 대화는 `startWorkClarify` 로만.

## 시험 돌리기(새 파일만)
```bash
npx tsx --test --test-concurrency=1 test/clarify/orb198-work.test.ts test/web/orb198-*.test.ts test/runner/orb198-tree-copy.test.ts
npx tsx --test --test-concurrency=1 --test-name-pattern="ORB-198" test/web/authz.test.ts
```

## 받아들인 위험
- **사본 밖 읽기**: 읽기 도구는 절대 경로로 사본 밖 파일을 읽을 수 있다(Claude Code 의 Read 는 경로를 막지 않는다). 도구 입력 구조 원문(`onToolUse`)으로 사본 밖을 겨눈 호출을 찾아 턴을 버리지만(R1), 그 내용은 이미 모델 제공자에게 갔을 수 있다. 위임 두뇌의 읽기 전용 실행과 같은 수준이다.
- **claude 어댑터 변경으로 지문이 바뀐다**: `src/brains/claude.ts` 를 고쳤으므로 기존 읽기 전용 확인(proved)은 낡은 지문이 되어 다시 확인해야 코드 읽기가 켜진다(그 전에는 도구 0개로 계속).
- **사본 크기 상한**: 3000개·30MB 를 넘는 저장소는 늘 코드를 읽지 않고 대화한다.
- **대소문자만 다른 경로**: 둘 중 tree 순서상 앞의 하나만 푼다.
- **40턴에 닿은 대화**: 말하기는 막히고 [지금 초안 만들기]는 두뇌 없이 서버 대체 초안(칸 값 + 확인 필요)만 낸다.

## 남은 것
- 실제 Claude Code 로 코드를 읽으며 대화(읽기 전용 확인 `proved` 프로필, 사본에서 Read·Grep·Glob 만 나오는지, 답이 JSON 한 덩어리인지)는 UAT 에서 확인한다.
