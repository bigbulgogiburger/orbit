# ORB-200 개발 가이드 — 일하다 근거가 생겼을 때만 권한·스킬 제안

에픽 #193 의 마지막 조각. 에이전트가 일하다 **권한이 없어 막혔을 때**(읽기 전용 두뇌가 파일을 쓰려다 거부됨)와 **같은 에이전트가 같은 프로젝트에서 성공을 되풀이했을 때**만 승인 요청으로 제안한다. 효력은 적용된 답만.

## 확정된 결정(지시서) 과 둔 곳
| 갈림길 | 결정 | 코드 |
|--------|------|------|
| 어디서 넓히나 | 두뇌 프로필 자체(덮어쓰기·복제 없음). 요청에 그 프로필을 쓰는 에이전트 전부, 적용 때 목록이 다르면 낡음 | `src/approvals/brain-permission.ts` |
| 발급 | 위임 run 이 끝날 때 자동(`onRunEnded`, DB 만, 두뇌 호출 없음). 사람 버튼·새 API 없음 | 같은 파일 `proposeBrainPermission` |
| 스킬 되풀이 | 같은 프로젝트·같은 에이전트의 성공 위임 run(검사 영수증 있음)이 이번 것 포함 2개 이상일 때만 자동 요약 요청. 사람 버튼은 그대로(run 하나) | `src/skills/summary.ts` |
| 손으로 쓴 스킬 | `POST /api/skills`·`orbit skill add` 는 대상 밖 | — |
| 넓히는 것 | `read-only → workspace-write` 하나. `allowBash`·`allowCommands` 는 안 바꿈 | — |
| 답할 사람 | 전체 owner 만 | `projectId: null` + `answerBy: "manage"` |

## 구현에서 정한 것
- **거부 세기(`BrainRun.denials`)** — `src/brains/denials.ts` 의 `denialTally`. 어댑터가 **이미 있는 구조 거부 경로에서만** 센다(claude `permission_denied`·`result.permission_denials` 의 확인된 호출 / codex 정확한 stderr 줄 / orbit `{denied:true}` / fake deny 시나리오). 모델 글·최종 답·stderr 일반 문장은 보지 않는다. **읽기 전용 프로필 실행에서만** 싣는다(workspace-write 거부는 근거가 아니다). 도구 이름은 고정 목록(`Set`)에 있을 때만 그대로, 아니면 `기타`. 종류별 횟수 상한 999. 공개 출구(`publicBrainRun`)에서 비밀 값과 겹치는 이름은 `기타` 로 합친다.
- **위임 run 에 남김** — `runBrain` 바로 뒤(보류 갈래보다 앞)에 `refs.brainFingerprint`(그때 프로필 지문)와 거부가 있으면 `refs.permissionDenials`. 거부당한 읽기 전용 위임은 보통 `held`(`no-change`)로 끝나므로 성공 여부를 묻지 않는다.
- **`brainFingerprint`** — 정의를 `src/brains/registry.ts` 로 옮기고 `src/delegate/delegate.ts` 가 다시 내보낸다(정의는 하나, 승인 종류가 delegate 를 import 하지 않게).
- **승인 종류 자리** — `src/approvals/brain-permission.ts`(뼈대 층). `approvals/kinds.ts` 가 import 한 줄로 싣는다. 두뇌 모듈(`src/brains/`)은 delegate·org 를 새로 import 하지 않는다. 승인 층은 원래 org 를 읽고(`kinds.ts`), 두뇌 등록부(`brains/registry.ts`)는 delegate·skills 도 쓰는 공용 층이다. ESTOP 은 heartbeat 를 import 하지 않고 파일만 본다(`start-card.ts` `estopOn` 과 같은 방식).
- **카드 프로젝트** — 승인 요청의 `projectId` 는 `null`(전체 owner 만 답하게). 근거 run 의 프로젝트는 `payload.projectId` 에 싣고, 적용 직전에 근거 run 의 프로젝트와 같은지 다시 본다. 발급 때 run 의 프로젝트가 없으면 내지 않는다.
- **넓어지는 범위가 바뀌는 프로필은 내지 않는다** — claude 프로필에 `allowBash: true` 가 이미 있으면 넓히는 순간 셸도 열리고, orbit 프로필에 `allowCommands` 가 있으면 `run` 도 열린다. 사람이 본 것보다 넓게 적용되지 않게 이런 프로필에는 요청을 내지 않는다.
- **중복** — `issueApproval` 의 같은 화면 재사용에 기대지 않는다(근거 run 이 달라 화면이 다름). 같은 `card_id` 의 열린·접수 줄이 있으면 건너뛰고, 같은 근거 run 을 실은 줄이 하나라도 있으면 건너뛰고, 가장 최근 줄이 적용된 거절이고 지문이 같으면 건너뛴다.
- **적용** — tx 안 동기 함수라 `saveBrain`(키 정리가 필요하면 던짐 → 접수 상태로 남음)으로 `permission` 한 칸만 바꾼다. 키 목적지가 바뀌지 않으므로 키 정리가 일어나지 않는다. 감사 `brain.permission.widen`.
- **글** — 승인 요청 제목은 고정 문구 + 프로필 이름(알림·메신저로 나감). 본문은 서버가 아는 사실만(두뇌 글 0자). 일감 제목은 다듬어(줄바꿈·제어 문자 제거, 길이 상한) 넣는다.

## 리뷰 1차 수정(Codex R1)
- **스킬 자동 요약** — 업그레이드 전 줄(`evidence_run_ids` NULL)이 되풀이 검사를 건너뛰던 것. 이제 줄의 `trigger` 가 `human` 이 아니면 요약 시작 때 DB 에서 다시 센 값으로만 판정한다(줄의 목록은 참고). 근거 칸의 JSON 모양이 틀려도 줄 읽기는 던지지 않는다.
- **권한 넓히기 본문 상한** — 에이전트가 많으면 본문이 8000자를 넘어 요청이 조용히 사라지던 것. 앞 20명 + "외 M명 — 전부 N명", 칸마다 자르기, payload 는 전부(64KiB 상한). 발급 예외는 감사 `brain.permission.proposal.failed` 로 남긴다(리스너 밖으로 안 던짐).
- **근거 상한 순서(R2 델타)** — 통과 영수증을 먼저 확인하고 그 뒤에 근거 10개 상한을 적용한다. 훑는 후보는 최근 200개까지(10개 찾으면 멈춤).
- **근거 run 링크** — `#/runs?run=<id>` 를 실행 화면이 실제로 받아 그 run 하나를 따로 읽어 맨 위에 보인다(새 서버 길 없음).

## 받아들인 위험
- 프롬프트 주입으로 거부를 일부러 만들 수 있다 → 요청은 발급만 되고, 적용은 전체 owner 만, 권장 표시 없음.
- 실제 두뇌의 거부 신호는 읽기 전용 확인 시험 때 실측한 모양에 기댄다(쓰기 모드 거부는 근거로 쓰지 않음). 실제 두뇌로 끝까지는 UAT 몫.
- 어댑터 4개를 고쳤으므로 읽기 전용 확인 지문이 바뀐다 — 기존 확인(proved)은 다시 받아야 한다.
