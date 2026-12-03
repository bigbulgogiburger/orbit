# ORB-506 · ORB-507 개발 가이드 - 모니터링 권한 거절을 바로 알리기

UAT49 1회차 mon 레인(W-17 · W-20)에서 나온 결함 두 건. 둘 다 「SSH 소스가 권한 때문에 못 읽는데 사람이 그걸 알아채거나 고치기 어렵다」.

## 요구
- R1 (#506) 로그 권한이 없는 SSH 계정의 journalctl 읽기(종료 0 · 출력 0줄 · stderr 에 `not seeing messages from other users and the system` 또는 `No journal files were opened due to insufficient permissions`)가 **마법사 3단계(probe.ts:164)와 정기 읽기(index.ts:210) 둘 다**에서 「못 읽음」(HOLD, 새 reason `log-permission-denied`, next `settings`)이 된다. 안내: 그 계정을 서버의 `systemd-journal` 그룹에 넣거나 연결 설정에서 sudo 를 켜기. 「읽었어요」 · 빈 로그 성공으로 보이지 않는다(fail-closed). journalctl 의 **stderr** 에 두 문장 중 하나가 있으면 **종료 0 이든 1 이든**(systemd 판에 따라 'No journal files were opened…' 는 종료 1 과 함께 나옴) 이 reason 으로 막는다. 검사는 logKind === 'journalctl' 이고 stderr 일 때로만 좁힌다(stdout 로그 본문 · docker-logs · tail 의 같은 글은 해당 없음).
- R2 (#506) 권한 있는 계정 · sudo 켠 소스의 정상 읽기(종료 0, Hint 없음)는 지금과 같다. 출력이 있는데 Hint 도 있는 경우(일부 사용자 로그만 보임)도 못 읽음으로 본다 - 서비스 로그를 다 보지 못한 것이므로.
- R3 (#506) 화면: 마법사 3단계 실패 줄(`observe-wizard.tsx:301` 목록 · `connect-steps.ts` 문구)과 소스 목록 안내가 새 reason 을 알아보고 「무엇을 고칠지」 한 줄 + 「연결 설정 열기」로 이어진다.
- R4 (#507) 저장된 SSH 소스가 키 파일 권한으로 거절되면 모니터링 목록 안내에 **마법사와 같은 명령**(`connect-steps.ts` `keyPermissionCommand` - 실제 키 경로, 다른 계정 권한까지 지우는 한 줄)과 복사 버튼이 나온다. 문구 순서 정규식(`observe.tsx:533` `/키 파일.*다른 계정/` - 서버 문구 「다른 계정도 키 파일을」과 반대라 한 번도 안 맞음)에 기대지 않고, 서버가 붙인 표지(reason 또는 problemNext · problemCode)로 고른다. 키 경로를 모르면(키 내용 저장 · alias) 명령 없이 안내만.
- R5 (#507) 마법사 쪽 안내 · 명령은 그대로.

## 가정 (묻지 않고 고른 것)
- A1: Hint 문자열은 systemd 원문(번역 안 됨)으로 맞춘다. 두 문장 중 하나라도 있으면 권한 부족.
- A2: 기존 표지로는 못 가른다(SSH 소스 problemCode 는 늘 null, problemNext 'settings' 는 여러 실패가 함께 씀 - 반증 1회차 확인). 그래서 소스에 `problemReason` 칸을 더한다: `src/observe/index.ts` unreadable() 이 OrbitError detail.reason 을 저장(data JSON 칸이라 마이그레이션 없음), 문제를 지우는 길(index.ts:312 성공 · :406 ESTOP · transport.ts:428 지문 확인 뒤)에서 함께 비우고, `src/web/api/observe.ts` listedSource 허용 목록(#360)과 값 검사에 더한다(알려진 reason 만, 모르는 값은 null). DB 표지 이름 · 오류 코드 · HTTP 상태는 바꾸지 않는다(#436).
- A3: docker-logs 의 권한 거절(`permission denied while trying to connect to the Docker daemon socket`, 종료 1)은 이번 범위 밖(이미 못 읽음으로 막힘).

## 설계
- `src/observe/transport.ts`: `checkMissingLog` 옆에 journalctl 권한 검사(종료 0 에서도) - `logTarget === "read"` 일 때. stderr 는 `withoutSshNotices` 뒤 글로 본다.
- `src/observe/index.ts`(unreadable 저장 · 지우는 길) · `src/web/api/observe.ts`(listedSource 허용 목록 · 값 검사) · `src/observe/types.ts`(Source 타입).
- `src/observe/probe.ts:61` 의 로그 대상 실패 reason 목록에 새 reason.
- 화면: `ui/src/lib/connect-steps.ts` sshCopy 에 새 reason 문구, `ui/src/pages/observe-wizard.tsx:301` missing 목록, `ui/src/pages/observe.tsx` 목록 안내(키 권한 명령 칸은 `keyPermissionCommand` 를 export 해서 함께 쓴다).
- 함정: `test/web/orb466-key-command-wire.test.ts` · `test/web/orb431-connect-steps.test.ts` · `test/observe/orb431-connect-steps.test.ts` · `test/observe/orb341-connect.test.ts` 가 지금 꼴을 고정한다 - 옛 단언을 지울 때는 같은 의도를 새 단언으로 옮기고 report 에 짝을 적는다(약화 금지). 화면 글 해요체 · 긴 줄표 금지 · 「버튼」 등 용어 시험(orb432-voice · orb340-terms). `web/` 다시 빌드는 메인이 측정 끝난 뒤.

## DoD
- D1 (R1 · R2) 가짜 ssh 로 마법사 probe 와 정기 읽기 둘 다: 종료 0 + 첫 문장 · 종료 0 + 둘째 문장 · 종료 1 + 둘째 문장 → HOLD · reason `log-permission-denied` · unreadable / Hint 없는 종료 0 → 읽힘 / 출력 있음 + Hint → 못 읽음 / stdout 에 같은 글 · tail 소스 stderr 에 같은 글 → 해당 없음 - 새 시험 `test/observe/orb506-journal-permission.test.ts`
- D2 (R1) 위반 주입 - transport.ts 의 두 Hint 원문 글자를 **하나씩** 망가뜨린 사본 각각에서 D1 이 빨개진다(`node D:/orbit-uat49/work/fix/probe-506.mjs` → INJECT_RED x2, 작업트리 루트에서)
- D3 (R3 · R4 · R5) 목록 렌더: 서버가 실제로 저장하는 키 권한 거절(transport.ts:98 문구 + 그 표지)로 소스를 그리면 실제 키 경로가 든 icacls 명령 칸 + 복사 버튼이 나온다 · 키 경로 없는 소스는 명령 없음 · 새 reason 소스는 고칠 것 한 줄 + 연결 설정 열기 · 마법사 기존 시험 통과 - 새 시험 `test/web/orb507-key-command-list.test.ts` + orb466 · orb431(둘) · orb341
- D3b (R4) 종단 - 가짜 ssh(종료 255 + bad permissions) → readSource → GET /api/observe/sources 응답의 그 소스에 `problemReason: "key-permissions"` · 키 경로 · 다음 성공 읽기 뒤 problemReason null - 새 시험 `test/observe/orb507-list-reason.test.ts`(orb431-key-preflight.test.ts:79-81 꼴)
- D4 (R4) 위반 주입 - 목록이 옛 정규식으로 돌아가면 D3 이 빨개진다(메인이 verify 때)
- D5 사람 - 실제 lab-w 에서 orbit-nolog 소스가 못 읽음 + 안내, BUILTIN\Users 키 소스 목록에 명령 칸(다음 회차 W-17 · W-20 재측정)

## 범위 밖
- 반증 1회차(12-03) 막힘 3건(목록 API 칸 · 종단 DoD · 둘째 문장 · 종료 1)을 R1 · A2 · D1 · D2 · D3b 에 반영. notes: 마법사 missing 고칠 버튼(observe-wizard.tsx:590 edit target 3단계)이 sudo 켜기 자리와 맞는지 레인이 확인.
- docker 권한 거절(A3), tail 파일 읽기 권한(`Permission denied`, 종료 1 - 이미 못 읽음).
