# ORB-241 — codex 카드의 Windows 샌드박스 칸은 Windows 에서만 · 쉬운 말 선택지

UAT43(맥, d84dbcb): 맥에서도 두뇌 화면 codex 카드 맨 위에 'Windows 샌드박스' 고르기 칸과 「샌드박스 저장」이 보였고, 두 번째 선택지는 영어 `unelevated` 였다. 화면은 서버가 어느 OS 에서 도는지 몰랐다.

## 결정 (unattended — 이슈 본문 '수정 방향(권장안)' 그대로)

- `GET /api/brains` 응답에 `platform`(process.platform)을 더한다. 화면은 `showWindowsSandbox(platform)`(`ui/src/lib/brains.ts`) — `win32` 일 때만 고르기 칸·저장 단추를 그린다. 모르는 OS(값 없음)도 숨긴다.
- 이미 `unelevated` 로 저장된 두뇌의 '격리 약함' 표지는 platform 과 상관없이 보인다(숨겨서 모르게 하지 않음).
- 선택지는 `WINDOWS_SANDBOX_OPTIONS` — "내 Codex 설정 그대로(기본)" / "관리자 설정 없이(격리 약함)", 칸 위에 무엇이 달라지는지 한 줄(`WINDOWS_SANDBOX_HINT`). 저장 값(`user`·`unelevated`)은 그대로.

## 시험

- `test/web/orb241-windows-sandbox-ui.test.ts` — 목록 API 의 platform, OS 별 보이기, 쉬운 말 선택지·표지 원문.
- `test/web/orb195-ui.test.ts` — 실제 렌더: 맥·리눅스·모름엔 칸 없음, Windows 엔 쉬운 말 선택지, 격리 약함 표지는 두 OS 모두. owner 만 저장 시험은 Windows 렌더로.

## 후속 — UAT43 감사 S030·S103(이슈 댓글, 머지 뒤 같은 키로 이어서)

- 관측 원천 더하기 2/3 'SSH 실행 파일' 칸 자리글이 맥에서도 `C:\Program Files\Git\usr\bin\ssh.exe` 였다 → 세션의 platform(서버 `process.platform`, 두뇌 카드와 같은 값)으로 `sshPathExample` — Windows 만 그 경로, 나머지는 `/usr/bin/ssh`(`ui/src/lib/folders.ts`, 저장소 경로 예시 `repoPathExample` 옆).
- 시험: `test/web/orb217-folders.test.ts` 1건 추가(운영체제별 값 + 관측 화면이 그 함수를 쓰고 고정 Windows 경로가 없음).
- 실제 화면(헤드리스 Chrome, 맥, 임시 홈): 원천 더하기 → SSH → 다음, 자리글 "example.internal"·"/usr/bin/ssh" — 1280 밝게·360 어둡게, 넘침 0. 스크린샷 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/781e098d-c558-4e82-873f-ccc0c8baa87e/scratchpad/ui241f/shots/*.png`.
