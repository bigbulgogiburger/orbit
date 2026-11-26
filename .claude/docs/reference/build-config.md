# 빌드 설정

> 참조 시점: `tsconfig*.json`·`package.json`·`ui/package.json` 을 고치거나, 설치·타입 검사·배포 꾸러미가 이상할 때, Windows 에서 스크립트를 쓸 때
> 갱신 트리거: Node·TypeScript·tsx·vite 버전이 바뀔 때, 의존성이 추가될 때, 배포 방식(`files`·`bin`)이 바뀔 때, `test:sN` 조각·`scripts/*.mjs`·`.gitattributes` 가 바뀔 때, 새 플랫폼 함정을 만났을 때

## 개요
- 스캔 경로: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `bin/orbit.mjs`, `scripts/`(`check-test-shards.mjs`·`run-test-shard.mjs`·`test-shard-reporter.mjs`), `ui/package.json`·`ui/tsconfig.json`·`ui/scripts/stamp.mjs`, `.gitignore`, `.gitattributes`, `.claude/harness.json`
- Node ≥ 22.13(`engines`, `bin/orbit.mjs:11` 이 미만이면 종료 코드 2 로 거절 - 이 PC 실측 v24.22.1, npm 11.19.1), TypeScript 7.0.2, `tsx` 4.23.15, `esbuild` 0.28.2(셋은 2026-11-26 `node_modules` 실측), `@types/node` ^26.6.3(`package.json`). **런타임 의존성 0**(devDependencies 만) - DoD D8 이 `dependencies` 가 비었는지 본다. DB 는 내장 `node:sqlite`. `esbuild` 는 시험 하네스가 화면 소스를 옮길 때도 쓴다(`test/helpers/*`, [testing.md](testing.md))
- `"type": "module"`. 화면(`ui/`)은 따로 package.json 을 가진 React 앱이고, 그 빌드 결과 `web/` 만 배포에 든다

## 실행 길 둘
| 길 | 무엇 | 명령 |
|----|------|------|
| 개발 | 빌드 없이 - 테스트는 `tsx`, CLI 는 `bin/orbit.mjs` 가 `src/cli/run.ts` 를 `node --experimental-strip-types` 로(낡은 `dist` 가 있어도 늘 지금 소스) | `npm test` · `npm run orbit -- <명령>` |
| 배포 | `tsc -p tsconfig.build.json`(`rewriteRelativeImportExtensions`) → `dist/`. `src/` 가 없는 꾸러미에선 `bin/orbit.mjs` 가 `dist/cli/run.js` 실행(Node 는 node_modules 안의 .ts 를 타입 지우지 않는다) | `npm run build` · `npm pack` → `npx ./orbit-*.tgz up` |

- `package.json` `bin.orbit` = `bin/orbit.mjs`(`npm run orbit -- <명령>`), `files` = `bin/`·`dist/`·`web/`·`README.md`, `prepack` 이 `npm run build`. `test/build/package.test.ts`·`egress.test.ts` 가 꾸러미 내용을 본다
- `node:sqlite` 의 ExperimentalWarning 은 런처가 숨긴다(`--disable-warning=ExperimentalWarning`)
- 런처는 자식이 정리를 마칠 때까지 살아 있는다 - Windows 는 콘솔 신호를 자식도 받으니 넘기지 않고, POSIX 는 받은 SIGINT·SIGTERM 을 자식에게 넘긴다(겹친 신호는 데몬 `src/cli/daemon.ts` `signalGate` 가 하나로)
- 루트 스크립트 한눈에: `orbit` · `build` · `build:ui`(= `npm --prefix ui run build`) · `prepack` · `typecheck` · `test` · `test:shards-check` · `test:s1`~`test:s5`

```bash
npm run build:ui          # 화면만 다시 빌드(web/) - 화면 소스를 고친 커밋에 같이 넣는다
npm run build && npm pack # 배포 꾸러미 - prepack 이 build 를 한 번 더 부른다
```

## 핵심 설정
```json
// tsconfig.json (타입 검사 - src·test, noEmit)
"target": "ES2023", "module": "NodeNext", "moduleResolution": "NodeNext",
"strict": true, "noUncheckedIndexedAccess": true,
"allowImportingTsExtensions": true, "noEmit": true, "erasableSyntaxOnly": true, "skipLibCheck": true, "types": ["node"]
// tsconfig.build.json - extends 위, noEmit:false, outDir "dist", rootDir "src", rewriteRelativeImportExtensions
```
- `noUncheckedIndexedAccess`: 배열 인덱스는 `undefined` 가능 → 테스트에서 `i.checks[0]!` 처럼 단언
- `allowImportingTsExtensions`: import 는 `./types.ts` 처럼 확장자 포함
- `erasableSyntaxOnly`: enum·namespace·파라미터 프로퍼티 금지 - 런처가 타입 지우기만으로 돌리기 때문

## 화면 빌드 (`ui/`)
- 화면 빌드·도장(`web/.build-stamp`)·`verify` 는 [ui/CLAUDE.md](../../../ui/CLAUDE.md) · [ui.md](../../../ui/.claude/docs/reference/ui.md) "빌드" 로 옮겼다

## 게이트 명령 (`.claude/harness.json` `stacks.npm`)
| 단계 | 명령 |
|------|------|
| compile | `npm run typecheck` (= `tsc`) |
| test | `npm run test:shards-check && npm run test:s1` |
| extra | `npm run test:s2` · `test:s3` · `test:s4` · `test:s5` |
| lint·build | 없음(SKIPPED) |

- 게이트는 시험을 5조각(`package.json` 의 `test:s1`~`test:s5`, top-level 폴더 단위)으로 나눠 명령마다 따로 제한 시간을 받는다. 사람이 한 번에 돌릴 때는 그대로 `npm test`.
- 조각 나누기(2026-11-26): s1 `runner` · s2 `merge`·`deploy`·`observe` · s3 `delegate`·`heartbeat`·`exec`·`tracker`·`vault` · s4 `web`(216개 - 가장 큼) · s5 나머지 폴더 전부 + `test/*.test.ts`
- 조각 명령은 `tsx --test` 를 바로 부르지 않고 `node scripts/run-test-shard.mjs "<패턴>"…` 를 탄다(#424). 파일 4개씩 돌리고, 실패 파일이 1~3개로 확정되면 그 파일만 단독으로 한 번씩 다시 돌린다(자세한 규칙·`ORBIT_TEST_NO_RETRY`·`ORBIT_FLAKY_LOG` 는 [testing.md](testing.md) "전량 게이트의 실패 파일 재실행"). 실패 목록은 `scripts/test-shard-reporter.mjs` 가 임시 폴더의 JSON 으로 쓴다
- 새 top-level 시험 폴더(`test/<새 폴더>/`)를 만들면 어느 `test:sN` 에 패턴을 넣어야 한다 - 안 넣으면 `scripts/check-test-shards.mjs` 가 빠짐으로 잡아 게이트 첫 조각이 FAIL 한다(`test/build/test-shards.test.ts` 도 실패). 겹침·범위 밖 파일도 같은 검사가 잡는다(통과하면 `TEST_SHARDS_OK`)
- `test` 를 `null` 로 비우지 않는다 - 게이트는 명령 없는 단계를 SKIPPED(통과)로 친다.
- `harness.json` `gate.timeout_s` 는 3600 인데 전량 게이트는 이 PC 에서 약 3,300~6,200초 걸린 기록(3600 을 넘긴 회차 있음)이 있다(`docs/next-steps.md`). 시간을 넘기면 설정을 저장소에서 바꾸지 말고 사용자에게 묻는다(전에는 허락받아 작업 사본에서만 7200 으로 올리고 되돌렸다)

선택 기준:
- 고친 파일 하나만 확인할 때 → `npx tsx --test --test-reporter=tap <파일>`
- 한 영역(예: 화면 소스를 고침)일 때 → 그 조각 `npm run test:s4` - 화면 이슈는 `test/web` 을 통째로
- push 전 · 머지 전 → 게이트 전량(`test:shards-check` → s1 → s2~s5), 사람이 손으로 한 번에 볼 때만 `npm test`

## 함정 (실측)
- TS 7 은 `types` 기본값이 비어 있다 → `"types": ["node"]` 없으면 `node:test` 등 타입을 못 찾는다
- npm 11 이 esbuild postinstall 을 막는다 - 경고가 나도 tsx 는 동작한다
- caseworker setup 의 위반 주입 clone 은 `node_modules` 가 없어 전역 tsc 로 거짓 실패할 수 있다(caseworker 쪽 제약)
- git autocrlf: 작업 사본은 CRLF. 해시 봉인은 git blob(`git show <sha>:path | sha256sum`) 또는 `-text` 기준. 스크립트로 파일을 고칠 땐 `split("\r\n").join("\n")` 로 정규화 후 치환
- `.gitattributes` 로 LF 를 고정한 곳: `docs/data-boundary/**` · `bin/**`(npm 이 설치 때 shebang 의 CR 을 지워 꾸러미와 설치본 바이트가 달라짐, #150 - `test/build/bin-eol.test.ts`) · `ui/index.html`·`ui/public/**`·`web/**`(빌드 도장이 LF 전제) · `e2e/**`(셸 스크립트는 리눅스·Git Bash 에서 돎). 새 폴더가 바이트 비교·셸 실행을 하면 여기에 한 줄 더한다
- `.gitignore` 의 시험·측정 산출물: `.orb52-*/`(관측 화면 시험의 옛 DB 자리 - 지금은 OS 임시 폴더, #392) · `bench.config.json`(`e2e/bench` 의 이 PC 설정, 예시는 `e2e/bench/bench.config.example.json`, #398)
- Git Bash 의 `node -e "…"` 인라인은 백슬래시·작은따옴표·`\"` 가 깨진다 → 스크립트 파일로 쓰거나 `execFileSync` 에 인자 배열, 짧은 문서 고치기는 Edit 도구
- Git Bash → `herdr agent prompt <이름> "/new"` 는 MSYS 경로 변환이 붙는다 → `MSYS_NO_PATHCONV=1`
- PowerShell 에서 그냥 `bash` 는 WSL - Git Bash 는 `& "C:\Program Files\Git\bin\bash.exe"`

## 변경 시 주의사항
- NEVER 루트 `dependencies` 에 패키지 추가(런타임 의존성 0 은 결정 4) - 필요하면 사용자와 결정 먼저. 화면 의존성은 `ui/package.json` 에만
- NEVER `src/contract/*.schema.json` 생성(D8 이 막음, JSON Schema 는 D-018 때)
- NEVER `resolveJsonModule` 로 fixture import - 테스트는 `readFileSync` + `JSON.parse`
- NEVER 타입 지우기로 못 도는 문법(enum·namespace·파라미터 프로퍼티)을 `src/` 에 쓰지 않는다
- `.gitignore` 에 `.claude/runtime/` 은 있어야 하고 `.claude/docs/` 는 없어야 한다
- NEVER `test:sN` 를 `tsx --test` 직접 호출로 되돌리지 않는다 - 흔들림 재실행·기록이 사라진다(`test/build/run-test-shard.test.ts`)
