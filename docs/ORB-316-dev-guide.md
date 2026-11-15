# ORB-316 — 공통 틀 덜 맞은 자리(UAT45, 모두 Minor)

UAT45 TC Z-21·H-21·G-31·K-50·E-09·C-11·C-15·G-05·I-03·J-31 측정 중 관측. 관련 #295·#305·#298. 빌드 9104fff 에서 시작.

## 먼저 최신 main 에서 재현 (9104fff)

10곳 모두 코드에서 그대로 확인했다 — 다른 묶음이 고친 것 없음.

| # | 현상 | 원인(코드) |
|---|---|---|
| 1·3a | 배포 기록 '· 대기열 #8 · 빌드 #8' 의 한국어 낱말까지 고정폭 | `components/deploy.tsx DeploymentStatus` 줄 `<p>` 전체에 `font-mono` |
| 1b | 360 폭 대상 줄 'SS / H 터널' 낱말 가운데 꺾임 | 대상 줄 `<p className="break-all">` — 아무 글자에서나 꺾는다 |
| 2 | 관측 행동 결과 이유 글이 `<pre>` 고정폭(위 진단 이유는 비례) | `pages/observe.tsx` 행동 결과 · `pages/approvals.tsx` 실행 결과 모두 `<pre>` |
| 3b | 배포 대상 칸 머리에 단추가 없고, 설명은 본문 크기 문단 | `DeployPanel` 이 `Section` 의 `action`·`description` 을 쓰지 않음 |
| 4 | 오브 꾸미기 주 단추가 묶음 맨 앞, 이유 줄 왼쪽 · '새 오브' 빈 칸이 작은 글 두 줄 | `pages/org.tsx` 단추 줄이 `FormActions` 아님, 빈 칸에 자리 표시 없음 |
| 5 | 다른 변경 카드 답 줄이 50px 칸에 갇혀 '변경에 / 는' | `pages/repo.tsx` 답 `span` 이 `flex-1`(기준 폭 0) + `break-words` |
| 6 | 빈 프로젝트의 「에이전트 만들기」만 + 없음 · 저장소 0개인데 '지켜볼 가지' 줄 | `NeedButtons` 에 아이콘 없음 · `WatchBranches` 를 늘 그림 |
| 7 | 프로젝트 일감 목록 제목 시작 x 가 상태 표지 폭 따라 들쭉날쭉 | `StateBadge` 폭이 글자마다 다름 |
| 8 | 배포 대상 추가 job 안내가 칸 아래·단추 아래 두 번, 단추 아래 줄 왼쪽 | `saveWhy=firstWhy(missing,jobWhy)` 가 칸 아래와 같은 전문 · `Why` 가 `FormActions` 밖 |
| 9 | 새 예산 정책 꺼진 「만들기」 이유가 폼 왼쪽 끝 | `pages/budget.tsx` 가 `FormActions` 아닌 `div` |
| 10 | 실행 장소 「바꾸기」 꺼진 이유가 `title` 에만 | `pages/exec.tsx` `disabledReason` 이 같은 장소일 때 `null` |

## 결정 (unattended — 이슈 '수정 방향' 그대로)

1. 배포 기록 줄: 고정폭은 `d.id` 와 `#번호` 에만, '대기열'·'빌드'·'미확인' 은 비례. 덩어리 줄바꿈 금지(`whitespace-nowrap`)는 그대로.
2. 대상 줄: `break-all` → `break-keep [overflow-wrap:anywhere]` — 띄어쓰기에서만 꺾고, 긴 주소가 칸을 넘칠 때만 아무 데서나.
3. 행동 결과: 서버가 쓴 안내 문장(`실행했지만 실패했어요`·`결과 모름` 등 — 기존 `RESULT_LEAD`)이면 `<p>` 비례 글꼴, 서버 출력 원문(성공 출력)은 `<pre>` 그대로. `lib/labels.ts actionResultIsSentence`. 일감 관측 칸과 승인 카드 실행 결과 둘 다.
4. 배포 대상 칸: 설명은 `Section description`(작은 부제), 「+ 배포 대상 추가」는 `Section action`(머리 오른쪽) — 누르면 아래 양식(details)을 펼쳐 첫 칸으로(`focusSection(deployAddId)`, 빈 상태 안내 단추와 같은 길). 「배포 카드 받기」는 양식이라 본문에 둔다.
5. 오브 꾸미기: `FormActions` 안에 [기본으로][적용][두뇌에게 맡기기] — 주 단추가 맨 오른쪽, `Why` 는 단추 줄 아래 오른쪽. '새 오브' 빈 칸은 지금 오브와 같은 80px 점선 원 + 안내 한 줄.
6. 다른 변경 카드 답 줄: `flex-[1_1_12rem] break-keep` — 남은 폭이 12rem 보다 좁으면 다음 줄로 내려가 넓게.
7. 빈 프로젝트: `NeedButtons plus` — 만들기(create) 단추에 「+」(AgentEmpty 만 켬, 두뇌 연결 같은 링크 단추엔 없음). 저장소가 없으면 '지켜볼 가지' 줄을 그리지 않는다(붙이면 보인다).
8. 일감 목록: 상태 표지를 `w-[5.5rem] shrink-0` 칸에 — 가장 긴 표지('● 진행 중')보다 넓다.
9. 배포 대상 추가: 단추 아래 이유는 job 규칙이면 `JOB_FIX_WHY`('위 고정 job 칸의 안내대로 경로를 고쳐 주세요') — 전문은 칸 아래 한 번. 단추 + 이유는 `FormActions`.
10. 새 예산 정책: `FormActions`.
11. 실행 장소 「바꾸기」: 같은 장소면 `EXEC_SAME_WHY` 를 `disabledReason` 으로(눈에 보이는 한 줄), `title` 은 뺐다. 단추 묶음은 `FormActions`(이유 오른쪽).

## 재확인 댓글(UAT45 재확인, 지시서 05:15) — 같은 가지에서 함께

| # | 현상 | 처리 |
|---|---|---|
| 1 | 다른 변경 카드 답 줄 5줄 꺾임 | 위 결정 6 그대로(이미 고침) |
| 2 | 실행 장소 「바꾸기」 이유 툴팁에만 | 위 결정 11 그대로(이미 고침) |
| 3 | 관측 행동 결과 안내 문장 고정폭 | 결정 3 에 더해 ORB-250 전 옛 기록 머리 '실행 결과 모름' 도 안내 문장으로(`RESULT_LEAD`) |
| 4 | 머지 게이트 열린 필수 지적 「고쳤음」·「수용」 이유 없음 | `resolveWhy = firstWhy(why, [이유 칸 빔, FINDING_REASON_WHY])` — 지적마다 되풀이하지 않고 목록 아래 오른쪽 한 줄 `<Why id="findings-why">`. 권한 없음(why)도 이 줄로 보인다 |
| 5 | 새 예산 정책 같은 정책 경고 두 번 · 이유 줄 왼쪽 | 전문은 노란 상자에 한 번, 단추 아래는 `BUDGET_DUP_WHY`('위 「그 정책 고치기」로 있는 정책을 고쳐 주세요'). 오른쪽은 결정 10(FormActions) |
| 6 | Telegram '보내는 곳(토큰 포함)' 이름표 고정폭 | 줄은 비례, 주소만 `font-mono` span. 같은 카드 '대화방' 줄도 같게(이름표 비례·id 고정폭) |
| 7 | 배포 대상 추가 job 안내 두 번(T009) | 위 결정 9 그대로(이미 고침) |
| 8 | 만들기 대화 닫기 확인창 「닫기」가 보라색 | 목록 「닫기」에 `danger` — 확인창 실행 단추가 destructive(#251) |
| 9 | 닫힌 스킬 만들기 화면에 '닫힌 대화예요' 5번+ | 머리에 `Notice`(`data-testid="draft-closed"`) 한 번, 꺼진 단추 8곳은 `draftButtonWhy(why, closed)` 로 닫힘일 때만 이유 줄을 숨김(단추는 그대로 꺼짐, 열린 대화의 이유는 그대로) |

## 사람별 측정 댓글(UAT45 persons) — 같은 가지에서 함께, 1번 Major 먼저

| # | 현상 | 원인 · 처리 |
|---|---|---|
| 1 (Major I-15) | viewer 로 하트비트를 열면 '비상 정지' 칸이 무너짐(제목·설명이 한 글자씩 세로, 입력 칸 찌그러짐) | `ActionButton` 은 꺼진 이유 줄(p)을 단추의 형제로 그린다. 「모두 멈춤」이 `sm:flex-row` 칸의 바로 아래 자식이라 viewer 에게만 생기는 긴 이유 줄이 셋째 칸이 되고, 그 글 폭이 설명 칸(`flex-1 min-w-0`)을 0 으로 밀었다. → 단추와 이유를 `<FormActions className="shrink-0 sm:max-w-64">` 한 묶음에 넣었다(이유는 단추 아래 오른쪽, 폭은 16rem 안). |
| 2 (H-19) | 관측 일감 「… 카드 만들기」가 꺼졌는데 곁에 이유 없음(이유는 두 칸 위 진단 단추 아래) | 카드 만들기 줄 바로 아래에 같은 이유(`actWhy`) 한 줄 `action-card-why`. |
| 3 | 하트비트 머리 「점검 더하기」가 approver 에게 이유 없이 꺼짐(이유는 아래 정기 점검 칸에만) | 머리 단추 둘을 `FormActions` 로 묶고, 「점검 더하기」 이유를 이름을 붙여(`「점검 더하기」 — …`) 그 아래 오른쪽에. viewer 처럼 「지금 한 바퀴」와 같은 말이면 한 번만. |

## 기존 시험을 바꾼 것 (약화 아님 — 이 이슈가 바꾼 모양에 맞춤)

- `orb248-layout`·`orb296-words` 배포 기록 줄: `"#"+d.queueId` → `<span className="font-mono">#{d.queueId}</span>`(빌드도 같게). 덩어리 줄바꿈 금지·한국어 낱말 단언은 그대로.
- `orb273-next-step` 대상 줄 클래스 `break-all text-xs` → `text-xs break-keep [overflow-wrap:anywhere]`(이슈 1b). 뒤에 `LastVerifyLine` 이 오는 단언 그대로.
- `orb244-permissions` AgentEmpty 단추: `<NeedButtons actions={[action]} plus />` — 권한 없으면 이유 한 줄 단언 그대로.
- `orb265-disabled-why` G-05: `firstWhy(missing,jobWhy)` → `firstWhy(missing,jobWhy===null?null:JOB_FIX_WHY)` — 칸 아래 `job-why`·단추 아래 `save-why` 단언 그대로.
- `orb295-shape` K-50 오브 칸: 예전 `div justify-end` 첫 단추 단언 → `FormActions` 안 세 단추 순서(주 단추 맨 오른쪽)와 `Why` 위치까지 보는 더 센 단언.
- `orb265-disabled-why` K-55: `disabledReason={saveWhy}` → `disabledReason={draftButtonWhy(saveWhy, closed)}`(재확인 9). 질문 카드 단추(`lockWhy !== null`)는 `ALLOW` 에 근거와 함께 — 진행 중 이유는 카드 안 `<Why why={draftButtonWhy(lockWhy, closed)}>`, 닫힘은 머리 안내 한 번이고 `orb316` 시험이 둘 다 고정.
- `orb299-permit-buttons` 하트비트: 머리 「점검 더하기」의 `aria-describedby` 가 곁의 새 이유 줄(`routine-why-head`)을 가리킨다 — 그 줄이 있는지도 단언에 더했다. 아래 칸 `routine-why` 단언은 그대로.
- `orb252-gate-card`·`orb253-check-help` 머지 게이트 흉내 틀에 진짜 `lib/form-why` 를 넘김 — 게이트 칸이 새로 쓰는 이유 함수라 없으면 TypeError. 단언은 그대로.
- `orb-look-r1-ui` 오브 칸 흉내 틀에 `FormActions` 자리 부품(`<div>`) 하나를 더했다 — 오브 칸이 새로 쓰는 부품이라 없으면 ReferenceError. 단언은 그대로.

## 시험

- `test/web/orb316-common-frame.test.ts`(19건 — 재확인 4·5·6·8·9 다섯 건, 사람별 1·2·3 세 건 추가, 재확인 3 은 기존 건에 단언 추가).
- 이 변경과 닿는 화면 시험 55개 파일을 한 파일씩: 통과 629건, 실패 0(위 흉내 틀 고친 뒤). `ui-bundle`(화면 도장)은 web/ 다시 빌드 전이라 묶음 차례에.
- 화면 타입 검사(`ui` tsc) 통과.
- 위반 주입 13개 확인(되돌리면 실패, 끝나고 원래대로): 기록 줄 전체 mono · 대상 줄 break-all · 칸 머리 단추·부제 빼기 · job 안내 두 번 · 저장 단추 FormActions 빼기 · 행동 결과 늘 pre · 오브 주 단추 맨 앞 · 답 줄 flex-1 · AgentEmpty + 빼기 · 지켜볼 가지 늘 그림 · 일감 표지 고정 칸 빼기 · 예산 div 로 되돌림 · 실행 장소 이유 null.
- 재확인 항목 위반 주입 9개 확인(되돌리면 실패, 끝나고 원래대로): 옛 '실행 결과 모름' 빼기 · 지적 단추 옛 판정 · 지적 이유 줄 빼기 · 예산 단추 아래 전문 · Telegram 줄 mono · 닫기 danger 빼기 · 닫힘 머리 안내 빼기 · 보내기 이유 되풀이 · `draftButtonWhy` 늘 이유.
- 사람별 항목 위반 주입 3개 확인: 비상 정지 묶음 빼기 · 머리 이유 줄 빼기 · 카드 만들기 이유 줄 빼기. 하트비트·관측·이유 줄 시험 24개 파일 한 파일씩: 통과 349건(orb299 단언 맞춘 뒤 실패 0).
- 재확인 뒤 닿는 화면 시험 36개 파일 한 파일씩: 통과 541건, 실패 0.
- 화면 다시 빌드(`web/`)는 묶음 차례에(지시서 2026-11-16 03:40 — 측정 중 빌드 금지).

## 사람 확인

- 이번 회차는 UAT45 측정 중이라 Aside 실제 화면 측정은 하지 않았다. 묶음 차례에 1280·360·다크로 확인 — 특히 3b(머리 단추가 양식을 펼치는지), 5(1425 폭 답 줄), 7(일감 제목 열), 10(12줄에 이유가 한 줄씩 보이는 밀도), 재확인 4(지적 목록 아래 이유 줄 자리)·9(닫힌 대화 머리 안내), 사람별 1(viewer 1440·360 비상 정지 칸 — 가장 먼저)·3(approver 하트비트 머리).
