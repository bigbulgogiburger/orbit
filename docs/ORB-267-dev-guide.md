# ORB-267 키보드로 쓰는 사람의 길 — 닫힌 뒤 초점·⌘K 검색·두뇌 창 읽기 이름

## 요구
UAT43 Z-28·Z-29·A-29·S048 이에요. 만들기 창과 ⌘K 명령창을 Esc 로 닫으면 초점이 본문 맨 위로 떨어져요. ⌘K 에서 목록에 보이는 이름 '어두운 테마'로 찾으면 없다고 나와요. 360px 에서 오른쪽 짧은 표지가 두 줄로 꺾여요. 두뇌 더하기 창의 고르기 단추를 화면 읽기 프로그램이 '흰 동그라미…'부터 읽어요.

## 확인한 것과 결정 (무인 — 이슈 '수정 방향(권장안)', `(unattended)`)
- 연 자리 기억: 메뉴 항목에서 연 창은 닫힐 때 돌아갈 메뉴 항목이 이미 없어요. 그래서 창을 열기 직전에 "누가 열었는지"를 기억해요(`ui/src/lib/focus-return.ts` 의 openerOf·openerFrom·focusBack). 메뉴 항목이면 그 메뉴를 연 단추(「새로 만들기」)로 바꿔 기억하고, 닫힐 때(onCloseAutoFocus) 그 요소가 아직 화면에 있으면 거기로, 없으면 Radix 기본 동작에 맡겨요.
- ⌘K 도 같은 규칙이에요. 단축키로 열면 열기 직전 초점(예: 「찾기와 명령 열기」 단추)으로 돌아가요. ⌘K 에서 「새 프로젝트」처럼 만들기 창을 열면, 만들기 창을 닫을 때 ⌘K 를 열기 전 자리로 돌아가요(명령창은 이미 닫혔으니까요).
- 검색: 테마 항목의 검색값에 보이는 이름('밝은 테마'·'어두운 테마'·'시스템 테마')을 넣었어요. 다른 항목도 보이는 이름이 검색값 안에 있는지 정적 시험이 다 봐요.
- ⌘K 오른쪽 표지는 줄바꿈하지 않고 줄어들지 않아요(`shrink-0 whitespace-nowrap`).
- 두뇌 창 고르기 단추: 이름은 제목만(aria-labelledby), 설명은 aria-describedby 로 따로 연결해요. 장식 기호는 이름에 섞이지 않아요.

## 손댄 파일
- 화면: `ui/src/lib/focus-return.ts`(새), `ui/src/lib/store.ts`(openCreate 가 연 자리 기억, setPalette), `ui/src/components/command-palette.tsx`, `ui/src/components/topbar.tsx`, `ui/src/components/create-dialogs.tsx`, `ui/src/components/ui/command.tsx`(CommandDialog 가 onCloseAutoFocus 를 넘김, CommandShortcut 줄바꿈 안 함), `ui/src/components/brain-dialog.tsx`, `web/` 다시 빌드
- 시험: `test/web/orb267-keyboard.test.ts`(새 4건 — 실제 cmdk 검색 함수로 보이는 이름 전부 찾아짐, 연 자리 기억·돌아가기, 표지 줄바꿈 없음, 두뇌 창 이름·설명 분리)

## DoD
- [x] ⌘K 에 '어두운 테마' → 그 항목이 나와요 — 시험(보이는 이름 전부) + 브라우저 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o267/o267-palette-search.png`
- [x] 만들기 창·⌘K 를 Esc 로 닫으면 연 단추로 돌아와요 — 브라우저: 「새로 만들기」→「저장소 붙이기」→Esc 뒤 초점 「새로 만들기」, ⌘K→Esc 뒤 「찾기와 명령 열기」, ⌘K→「새 프로젝트」→Esc 뒤 「찾기와 명령 열기」
- [x] 360px 에서 표지 한 줄 — 브라우저 표지 높이 16px(한 줄), 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o267/o267-shortcut-360.png`·`/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o267/o267-palette-360.png`
- [x] 두뇌 창 고르기 단추 이름에 ◉/○ 가 없어요 — 브라우저 접근성 트리: radio "Claude Code"·"Codex"·"API 직접"·"API 키 넣기"…, 설명은 따로. 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o267/o267-brain-radio.png`
