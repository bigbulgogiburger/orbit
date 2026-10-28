# 빌드 설정

> 참조 시점: `tsconfig*.json`·`package.json`·`ui/package.json` 을 고치거나, 설치·타입 검사·배포 꾸러미가 이상할 때, Windows 에서 스크립트를 쓸 때
> 갱신 트리거: Node·TypeScript·tsx·vite 버전이 바뀔 때, 의존성이 추가될 때, 배포 방식(`files`·`bin`)이 바뀔 때, 새 플랫폼 함정을 만났을 때

## 개요
- 스캔 경로: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `bin/orbit.mjs`, `ui/package.json`·`ui/tsconfig.json`·`ui/scripts/stamp.mjs`, `.gitignore`, `.claude/harness.json`
- Node ≥ 22.13(`engines`, `bin/orbit.mjs` 가 미만이면 거절 — 이 PC 실측 v24.22.1), TypeScript 7.0.2, `tsx` 4.x, `esbuild`, `@types/node`. **런타임 의존성 0**(devDependencies 만) — DoD D8 이 `dependencies` 가 비었는지 본다. DB 는 내장 `node:sqlite`
- `"type": "module"`. 화면(`ui/`)은 따로 package.json 을 가진 React 앱이고, 그 빌드 결과 `web/` 만 배포에 든다

## 실행 길 둘
| 길 | 무엇 | 명령 |
|----|------|------|
| 개발 | 빌드 없이 — 테스트는 `tsx`, CLI 는 `bin/orbit.mjs` 가 `src/cli/run.ts` 를 `node --experimental-strip-types` 로(낡은 `dist` 가 있어도 늘 지금 소스) | `npm test` · `npm run orbit -- <명령>` |
| 배포 | `tsc -p tsconfig.build.json`(`rewriteRelativeImportExtensions`) → `dist/`. `src/` 가 없는 꾸러미에선 `bin/orbit.mjs` 가 `dist/cli/run.js` 실행(Node 는 node_modules 안의 .ts 를 타입 지우지 않는다) | `npm run build` · `npm pack` → `npx ./orbit-*.tgz up` |

- `package.json` `bin.orbit` = `bin/orbit.mjs`(`npm run orbit -- <명령>`), `files` = `bin/`·`dist/`·`web/`·`README.md`, `prepack` 이 `npm run build`. `test/build/package.test.ts`·`egress.test.ts` 가 꾸러미 내용을 본다
- `node:sqlite` 의 ExperimentalWarning 은 런처가 숨긴다(`--disable-warning=ExperimentalWarning`)

## 핵심 설정
```json
// tsconfig.json (타입 검사 — src·test, noEmit)
"target": "ES2023", "module": "NodeNext", "moduleResolution": "NodeNext",
"strict": true, "noUncheckedIndexedAccess": true,
"allowImportingTsExtensions": true, "noEmit": true, "erasableSyntaxOnly": true, "skipLibCheck": true, "types": ["node"]
// tsconfig.build.json — extends 위, noEmit:false, outDir "dist", rootDir "src", rewriteRelativeImportExtensions
```
- `noUncheckedIndexedAccess`: 배열 인덱스는 `undefined` 가능 → 테스트에서 `i.checks[0]!` 처럼 단언
- `allowImportingTsExtensions`: import 는 `./types.ts` 처럼 확장자 포함
- `erasableSyntaxOnly`: enum·namespace·파라미터 프로퍼티 금지 — 런처가 타입 지우기만으로 돌리기 때문

## 화면 빌드 (`ui/`)
- React 19 · vite · Tailwind 4 · shadcn(radix-ui·cmdk·lucide). `npm --prefix ui run build` = `tsc --noEmit` + `vite build` + `scripts/stamp.mjs`
- `web/.build-stamp` 가 소스·결과 해시를 묶는다. `npm --prefix ui run verify` 는 다시 빌드해 같은지 대조(`test/web/ui-bundle.test.ts`)
- 화면 도장은 무시된 잡파일까지 해시한다 → 깨끗한 사본에서 빌드

## 게이트 명령 (`.claude/harness.json` `stacks.npm`)
| 단계 | 명령 |
|------|------|
| compile | `npm run typecheck` (= `tsc`) |
| test | `npm run test` (= `tsx --test --test-concurrency=4 "test/**/*.test.ts"`) |
| lint·build | 없음(SKIPPED) |

## 함정 (실측)
- TS 7 은 `types` 기본값이 비어 있다 → `"types": ["node"]` 없으면 `node:test` 등 타입을 못 찾는다
- npm 11 이 esbuild postinstall 을 막는다 — 경고가 나도 tsx 는 동작한다
- caseworker setup 의 위반 주입 clone 은 `node_modules` 가 없어 전역 tsc 로 거짓 실패할 수 있다(caseworker 쪽 제약)
- git autocrlf: 작업 사본은 CRLF. 해시 봉인은 git blob(`git show <sha>:path | sha256sum`) 또는 `-text` 기준. 스크립트로 파일을 고칠 땐 `split("\r\n").join("\n")` 로 정규화 후 치환
- Git Bash 의 `node -e "…"` 인라인은 백슬래시·작은따옴표·`\"` 가 깨진다 → 스크립트 파일로 쓰거나 `execFileSync` 에 인자 배열, 짧은 문서 고치기는 Edit 도구
- Git Bash → `herdr agent prompt <이름> "/new"` 는 MSYS 경로 변환이 붙는다 → `MSYS_NO_PATHCONV=1`
- PowerShell 에서 그냥 `bash` 는 WSL — Git Bash 는 `& "C:\Program Files\Git\bin\bash.exe"`

## 변경 시 주의사항
- NEVER 루트 `dependencies` 에 패키지 추가(런타임 의존성 0 은 결정 4) — 필요하면 사용자와 결정 먼저. 화면 의존성은 `ui/package.json` 에만
- NEVER `src/contract/*.schema.json` 생성(D8 이 막음, JSON Schema 는 D-018 때)
- NEVER `resolveJsonModule` 로 fixture import — 테스트는 `readFileSync` + `JSON.parse`
- NEVER 타입 지우기로 못 도는 문법(enum·namespace·파라미터 프로퍼티)을 `src/` 에 쓰지 않는다
- `.gitignore` 에 `.claude/runtime/` 은 있어야 하고 `.claude/docs/` 는 없어야 한다
