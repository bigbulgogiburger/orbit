# ORB-209 — 데몬 강제 종료 직후 다시 띄울 때 드물게 disk I/O error

이슈 #209 · 가지 `feat/ORB-209` · 무인 진행(이슈 본문 '작업 범위' 권장안 그대로, `(unattended)` 표기는 상태 기록에). **잠금 거절('이미 다른 Orbit 데몬')·판정은 바꾸지 않았다.**

## 원인
- 실패 자리: `openDb` 의 `PRAGMA journal_mode = WAL`(게이트 로그 `errcode 1546 = SQLITE_IOERR_TRUNCATE`). 강제 종료된 데몬이 남긴 `-wal` 을 다음 여는 쪽이 되감으며 자르는데, Windows 에서 죽은 프로세스의 핸들이 아직 다 걷히지 않았거나 백신 등이 그 파일을 잠깐 쥐고 있으면 자르기가 실패한다. SQLite 는 이때 기다리지 않고 바로 IOERR 를 낸다 — `busy_timeout` 은 잠금(BUSY)에만 듣는다.
- 맥에서는 같은 파일 상태가 나지 않는다(이슈 댓글: 300회 재현 0). 이번에도 맥 실측으로 다시 확인했다(아래 '확인'). 그래서 Windows 핸들 가설은 확정이 아니며, 고침은 원인과 무관하게 **여는 단계의 일시적 I/O 오류**를 견디게 한다.
- 다시 시도해도 되는 이유: 여는 단계(연결·WAL 켜기·바쁨 대기·기본 표 두 개)는 실패해도 되돌려지는 일만 한다. 데이터를 쓰는 일은 그 뒤 모듈 `migrate`·데몬 준비에서 일어난다.

## 고침 — `src/core/db.ts` `openDb`
- 연결부터 기본 표까지(`setUp`)를 한 번의 시도로 보고, 실패하면 열다 만 연결을 닫는다.
- 오류의 SQLite 기본 코드가 `SQLITE_IOERR`(10)일 때만 200ms 쉬고 다시(최대 5번, 합쳐 약 1초). 못 엶(14)·잠금(5)·손상(11)·그 밖의 오류는 바로 그대로 올린다(fail-closed).
- 끝내 안 되면 `OrbitError("UNAVAILABLE")` '설정 폴더의 DB 를 열지 못했어요(디스크 입출력 오류) — 방금 꺼진 Orbit 이나 다른 프로그램이 파일을 잠깐 쥐고 있을 수 있어요. 잠시 뒤 다시 실행해 주세요. 계속되면 디스크 공간과 설정 폴더 권한을 확인해 주세요', SQLite 코드는 `detail.errcode` 로만(진단용). `orbit up` 은 '실패: …' 로 이 문장을 그대로 보인다(실측).
- 데몬 자리 잠금(`takeSeat` — '이미 다른 Orbit 데몬')은 DB 를 열기 **전**이라 이 다시 시도와 섞이지 않는다. 열기가 끝내 실패하면 `startDaemon` 이 이미 하던 대로 자리를 놓는다.
- `connect` 선택 인자: 시험이 SQLite 연결을 감쌀 자리(기본은 `new DatabaseSync`). 다른 호출자는 그대로 `openDb(home)`.

## 시험 — 새 `test/core/orb209-open-retry.test.ts`(s5) 6건
1. 일시적 IOERR_TRUNCATE(1546) 두 번 → 세 번째에 열림, WAL·앞서 쓴 행 그대로, 실패한 연결 둘 다 닫힘
2. IOERR 가 계속 → 1+5번 시도 뒤 한국어 UNAVAILABLE(날것 'disk I/O error' 없음), errcode 보존, 5초 안
3. 못 엶(14)·잠금(5)·손상(11)·일반 오류는 한 번만 시도하고 원래 오류 그대로
4. 진짜 CANTOPEN(있던 DB 의 `-wal` 자리가 폴더) → 다시 시도하지 않음
5. **진짜 SQLite I/O 오류** — 새 설정 폴더의 `-wal` 자리가 잠깐 막혀 있으면 `PRAGMA journal_mode = WAL` 이 실제로 `SQLITE_IOERR`(2570)를 낸다(게이트 로그와 같은 자리). 막은 것이 풀리면 다음 시도에서 열린다 — 대역 없이 실제 파일 상태로 재현
6. 그 자리가 계속 막히면 데몬이 쓰는 `openDb(home)` 이 한국어 안내 + I/O 코드로 끝난다
- 되돌림 확인: 다시 시도만 빼면 1·2·5·6 이 실패, 원래 `db.ts` 로 돌리면 파일 전체 실패(확인함)
- 함께 돌림: `test/core/db.test.ts` 16 · `test/daemon/daemon.test.ts` 16(이슈의 강제 종료 시험 포함) · `test/core/errors.test.ts` 17 — 하나씩, 모두 통과

## 확인
- `orbit up`(임시 홈, `-wal` 자리가 폴더) → '실패: 설정 폴더의 DB 를 열지 못했어요(디스크 입출력 오류) — …'
- 부하 중 강제 종료 → 즉시 재시작(맥, 2026-11-16, 이 가지): 바쁜 루프 8개를 돌린 채 `startDaemon` + 쓰기 트랜잭션 반복 → 뜬 뒤 30~150ms 에 SIGKILL → 같은 홈으로 바로 다시, **100회 중 100회 뜸 · disk I/O error 0 · 다른 실패 0**(맥은 원래도 안 나던 환경이라 고침의 증명이 아니라 회귀 없음 확인)
- **사람 확인(Windows)**: 이슈 인수조건 '부하 중 강제 종료 → 재시작 100회에서 disk I/O error 0' 은 원래 증상이 Windows 에서만 났으므로 Windows PC 에서 다시 재 본다

## 범위 밖
- 시험의 대기 시간 늘리기(이슈: 대기 늘리기로만 덮지 않는다) — 손대지 않았다
- `docs/planning/decisions.md`·`docs/data-boundary/`
