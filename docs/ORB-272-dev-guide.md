# ORB-272 만들기 창 기본값이 단추·사람 뜻과 다름 · 연결 확인 결과가 새로 고침에 사라짐

## 요구
UAT43(맥 · d84dbcb) 부수 발견 넷.
- S004: 에이전트 만들기 창의 '양식으로 직접' 탭만 프로젝트를 말없이 목록 첫 프로젝트로 잡았어요. 역할 기본값 '담당'과 겹치면 사람이 고르지 않은 프로젝트의 담당이 생길 수 있었어요.
- S040: 첫 세팅 ① 「API 키로 연결」로 연 두뇌 창이 '이 PC 로그인 그대로 쓰기(구독)'로 골라져 있었어요.
- S042: 연결 확인으로 ① 이 '됨'이었는데 새로 고침하면 다시 '확인 필요'.
- S059·S104: 이미 붙은 저장소를 '새 프로젝트로' 다시 붙이면 기존 프로젝트로 이어지는데 알림은 처음과 같은 초록 "붙였어요".

## 확인한 것과 결정 (무인 — 이슈 '수정 방향(권장안)', `(unattended)`)
- 양식 탭 기본 프로젝트도 설명 탭과 같은 `preset.projectId ?? ""`. 첫 선택지는 전체 owner 면 "없음(전사)", 아니면 "프로젝트를 고르세요"(비 owner 는 전사 에이전트를 못 만들어요).
- 「만들기」를 끄는 이유를 양식에 한 곳(`Spec.blockWhy`, `spec-form.tsx`)으로 두고 단추 아래 이유 줄 + `aria-describedby`. 에이전트는 `agentFormWhy`(`ui/src/lib/clarify.ts`): 담당인데 프로젝트가 없으면 "담당은 맡을 프로젝트를 골라야 해요 — 프로젝트를 고르거나 역할을 바꿔 주세요". 제출 함수도 이유가 있으면 보내지 않아요(Enter 로 제출해도 막힘).
- 「API 키로 연결」은 만들기 창에 `preferAuth: "api-key"` 를 넘기고, 두뇌 창 `initialAuthMode(stored, kind, vault, prefer)` 가 금고가 되면 '금고 키', 안 되면 '환경변수 이름'을 골라요. 이미 저장된 두뇌를 고칠 때는 저장된 방식 그대로예요(몰래 바꾸지 않음). 창에서 종류를 바꿔도(Claude Code → Codex) 키 방식을 유지해요(Codex 4회차).
- 연결 확인 결과는 **데몬이 켜져 있는 동안만** 서버 메모리에 남겨요(지문·상태·시각, 비밀 값 없음). 새로 고침·다시 로그인 뒤에도 '됨'이지만, 데몬을 다시 켜면 환경변수·CLI 로그인이 달라졌을 수 있어 다시 '확인 필요'예요(fail-closed, Codex 3회차 — 처음엔 DB 표에 두었다가 옮김). 지문 = 프로필 전체 + 금고 키 유무 + 저장된 줄의 세대(고친 시각 `updated_at` 과 금고 키 참조 이름 `key_ref` — 비밀 값 아님)의 sha256. 그래서 키만 바꿔도 지문이 달라져요. `GET /api/brains` 가 지금 설정과 지문이 같을 때만 `lastProbe` 를 붙이고, 다르면 `null`(모름 → '확인 필요', fail-closed). 확인 API 는 시작할 때의 세대를 잡아 두었다가, 끝났을 때 세대가 달라졌으면(도중에 설정·키를 바꿨거나 지우고 다시 만듦) 남기지 않아요. 두뇌를 지우면 그 기록도 지워요. 시계가 멈춰 지우고 다시 만든 줄의 세대가 똑같아도 가려내도록, 확인 시작 때의 표(`probeTicket`)에는 이 데몬에서 그 이름을 지운 횟수도 넣어요. (Codex 1·2회차 지적 반영)
- 화면 메모리의 결과(이 카드에서 방금 돌린 확인)도 키만 바꾸면 버려야 해요. 서버 목록에 줄 세대의 짧은 해시 `probeGen` 을 붙여, 화면 지문(`authPrint`)이 그것까지 보게 했어요.
- 목록에 붙은 `lastProbe`·`probeGen` 은 표시 전용 칸이에요. 두뇌를 고쳐 저장할 때 다시 보내면 서버가 "모르는 키" 로 거절하므로 `storedProfile` 이 떼고 보내요(확인한 두뇌를 고쳐 저장하는 왕복 시험). 화면은 이 카드에서 방금 돌린 결과 → 서버 `lastProbe` 순서로 보는 `statusFor` 하나로 첫 세팅 단계·줄을 그려요. 화면 지문(`authPrint`)에는 `lastProbe` 를 넣지 않아요(넣으면 확인할 때마다 스스로 무효).
- 저장소 붙이기: `attachRepo` 가 `{ project, reattached }` 를 돌려주고 `POST /api/repos` 가 `reattached` 를 더해요(프로젝트 모양은 그대로). 화면 `attachToast` 는 다시 붙인 경우 파랑(info) "이미 ○○ 프로젝트에 붙어 있어 그리로 데려왔어요 — 새 프로젝트는 만들지 않았어요".

## 손댄 파일
- 서버: `src/brains/registry.ts`(`probeStamp`·`probePrint`·`probeGen`·`probeTicket`·`recordProbe`·`lastProbeOf`·삭제 정리), `src/web/api/core.ts`(probe 기록·목록에 `lastProbe`·repos `reattached`), `src/org/projects.ts`(`attachRepo`)
- 화면: `ui/src/components/create-dialogs.tsx`·`spec-form.tsx`·`brain-dialog.tsx`·`first-setup.tsx`, `ui/src/lib/brains.ts`·`clarify.ts`·`setup.ts`·`types.ts`, `web/` 다시 빌드
- 시험: `test/web/orb272-setup-flow.test.ts`(새 6건), `test/web/orb184-185-ui.test.ts`(ORB-272 양식 탭 시험 +1, ORB-243 알림 시험을 `attachToast` 로 맞춤)

## DoD
- [x] 만들기 창 두 탭의 기본 프로젝트가 같다 — 화면 시험 + 브라우저: 양식 탭 기본 "없음(전사)", 「만들기」 꺼짐 + 담당 이유. 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o272/o272-agent-form.png`
- [x] 「API 키로 연결」로 연 창은 API 키 방식 — 시험 + 브라우저: 'API 키 넣기' 골라진 채 열림, 종류를 Codex 로 바꿔도 골라진 값 `codex · vault-key`. 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o272/o272-apikey.png` · `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o272/o272-apikey-codex.png`
- [x] 연결 확인 뒤 새로 고침해도 ① '됨' — API 시험(설정 바뀜·키 교체·확인 도중 삭제 후 재생성·데몬 재시작은 '확인 필요') + 브라우저: 새로 고침 뒤 「first 연결됨」 유지. 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o272/o272-setup-reload.png`
- [x] 다시 붙이기 알림이 새로 붙이기와 다르다 — API + 화면 함수 시험
- 약화 사본: 양식 탭 기본을 첫 프로젝트로 되돌리기·삭제 정리 줄 빼기·지문에서 세대 빼기·시작 표 비교 빼기·지운 횟수 빼기·목록 probeGen 빼기·표시 전용 칸 빼기 — 각각 실패 확인
