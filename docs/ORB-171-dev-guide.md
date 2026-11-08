# ORB-171 개발 안내

## 원인과 결정

Windows에서 상속된 `Path` 뒤에 `PATH: ""`만 덧붙이면 두 키가 남는다.
`resolveExecutable`은 대소문자를 무시한 첫 키를 읽으므로 시험이 실제 CLI를 찾을 수 있다.
시험 전용 `withoutPath(env)`가 새 객체에서 PATH 계열 키를 모두 지우고 빈 `PATH` 하나를 둔다.
다른 환경 항목과 입력 객체는 보존한다. 제품의 탐색 규칙과 기존 시험 기대값은 바꾸지 않는다.

## 바꿀 파일

| 파일 | 변경 |
|---|---|
| `test/helpers/env.ts` | 공용 PATH 제거 도우미 |
| `test/helpers/env.test.ts` | 혼합 키·입력 보존·가짜 실행 파일 회귀 |
| `test/brains/windows-sandbox.test.ts` | 빈 PATH 구성 1곳 교체 |
| `test/observe/cli-guide-offline.test.ts` | 빈 PATH 구성 1곳 교체 |
| `test/observe/cli-guide.test.ts` | 빈 PATH 구성 9곳 교체 |
| `test/observe/observe.test.ts` | 상속 환경 덮어쓰기 2곳 교체 |
| `.claude/docs/reference/testing.md` | 시험 환경 도우미 사용법 |
| `.lane-report.md` | 파일별 TAP 결과·위반 주입·남은 한계 |

## 검증과 완료 조건

- 새 시험을 먼저 작성하고 옛 구현으로 단언 실패를 확인한 뒤 도우미를 고친다.
- `Path`·`PATH`·그 밖의 혼합 키를 동시에 넣어 빈 `PATH` 하나만 남는지 확인한다.
- 임시 폴더의 빈 `fakecli.exe`(Windows), 실행 권한 파일(POSIX)을 `Path`로 전달한다.
  같은 환경의 양성 대조는 파일을 찾고, 도우미를 거친 탐색은 `null`이어야 한다. 실행은 하지 않는다.
  POSIX의 환경변수 이름은 원래 구별된다. 이 대조는 모든 OS에서 대소문자를 무시하는
  현재 `resolveExecutable`의 파일 탐색을 검증하며 POSIX OS의 키 동등성을 주장하지 않는다.
- PowerShell의 상속 `Path` 이름을 정규화하지 않고 변경한 4개 시험과 새 시험을 각각
  `npx tsx --test --test-reporter=tap <파일>`로 실행한다. TAP `fail/cancelled/skipped/todo = 0`을 확인한다.
- `npm run typecheck` 통과와 `test/` 전체의 빈 PATH 덮어쓰기 잔존 여부를 확인한다.

## 위반 주입

`GUARD:without-path-case`가 붙은 키 제거 줄을 약화 사본에서 없애
옛 `{ ...env, PATH: "" }`와 같은 동작으로 만든다. 새 가짜 CLI 회귀가 `not ok`와
`ERR_ASSERTION`으로 실패해야 한다. 컴파일 실패나 종료 코드만으로 판정하지 않는다.
원본 바이트를 보관하고 `finally`에서 복구한 다음 바이트 일치와 회귀 통과를 재확인한다.

## 범위 밖

`src/**`, 의존성, UI, 실제 클라우드·모델 CLI 실행, 전체 시험·전량 게이트,
`CLAUDE.md`·결정 원본·공개 경계표, 커밋·브랜치·push 조작.
