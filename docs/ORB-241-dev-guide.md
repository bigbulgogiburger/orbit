# ORB-241 — codex 카드의 Windows 샌드박스 칸은 Windows 에서만 · 쉬운 말 선택지

UAT43(맥, d84dbcb): 맥에서도 두뇌 화면 codex 카드 맨 위에 'Windows 샌드박스' 고르기 칸과 「샌드박스 저장」이 보였고, 두 번째 선택지는 영어 `unelevated` 였다. 화면은 서버가 어느 OS 에서 도는지 몰랐다.

## 결정 (unattended — 이슈 본문 '수정 방향(권장안)' 그대로)

- `GET /api/brains` 응답에 `platform`(process.platform)을 더한다. 화면은 `showWindowsSandbox(platform)`(`ui/src/lib/brains.ts`) — `win32` 일 때만 고르기 칸·저장 단추를 그린다. 모르는 OS(값 없음)도 숨긴다.
- 이미 `unelevated` 로 저장된 두뇌의 '격리 약함' 표지는 platform 과 상관없이 보인다(숨겨서 모르게 하지 않음).
- 선택지는 `WINDOWS_SANDBOX_OPTIONS` — "내 Codex 설정 그대로(기본)" / "관리자 설정 없이(격리 약함)", 칸 위에 무엇이 달라지는지 한 줄(`WINDOWS_SANDBOX_HINT`). 저장 값(`user`·`unelevated`)은 그대로.

## 시험

- `test/web/orb241-windows-sandbox-ui.test.ts` — 목록 API 의 platform, OS 별 보이기, 쉬운 말 선택지·표지 원문.
- `test/web/orb195-ui.test.ts` — 실제 렌더: 맥·리눅스·모름엔 칸 없음, Windows 엔 쉬운 말 선택지, 격리 약함 표지는 두 OS 모두. owner 만 저장 시험은 Windows 렌더로.
