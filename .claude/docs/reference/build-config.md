# 빌드 설정

> 참조 시점: `tsconfig.json`·`package.json` 을 고치거나, 설치·타입 검사가 이상할 때, Windows 에서 스크립트를 쓸 때
> 갱신 트리거: Node·TypeScript·tsx 버전이 바뀔 때, 의존성이 추가될 때, 새 플랫폼 함정을 만났을 때

## 개요
- 스캔 경로: `package.json`, `tsconfig.json`, `.gitignore`, `.claude/harness.json`
- Node ≥ 22(실측 v22.17.0), TypeScript 7.0.2, `tsx` 4.x, `@types/node`. **런타임 의존성 0**(devDependencies 만) — DoD D8 이 `dependencies` 가 비었는지 본다
- `"type": "module"`, 빌드 산출물 없음(`noEmit`). 실행은 전부 `tsx`

## 핵심 설정
```json
// tsconfig.json
"target": "ES2023", "module": "NodeNext", "moduleResolution": "NodeNext",
"strict": true, "noUncheckedIndexedAccess": true,
"allowImportingTsExtensions": true, "noEmit": true, "erasableSyntaxOnly": true, "types": ["node"]
```
- `noUncheckedIndexedAccess`: 배열 인덱스는 `undefined` 가능 → 테스트에서 `i.checks[0]!` 처럼 단언
- `allowImportingTsExtensions`: import 는 `./types.ts` 처럼 확장자 포함
- `erasableSyntaxOnly`: enum·namespace·파라미터 프로퍼티 금지 — `bin/orbit.mjs` 가 `node --experimental-strip-types`(타입 지우기만, tsx 없이)로 `src/cli/run.ts` 를 실행하기 때문. Node 22.17 에서 확인
- `package.json`: `bin.orbit` = `bin/orbit.mjs`, `npm run orbit -- <명령>`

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
- Git Bash 의 `node -e "…"` 인라인은 백슬래시·작은따옴표·`\"` 가 깨진다 → 스크립트 파일로 쓰거나 `execFileSync` 에 인자 배열
- Git Bash → `herdr agent prompt <이름> "/new"` 는 MSYS 경로 변환이 붙는다 → `MSYS_NO_PATHCONV=1`

## 변경 시 주의사항
- NEVER `dependencies` 에 패키지 추가(계약은 의존성 0이 결정 4) — 필요하면 사용자와 결정 먼저
- NEVER `src/contract/*.schema.json` 생성(D8 이 막음, JSON Schema 는 D-018 때)
- NEVER `resolveJsonModule` 로 fixture import — 테스트는 `readFileSync` + `JSON.parse`
- `.gitignore` 에 `.claude/runtime/` 은 있어야 하고 `.claude/docs/` 는 없어야 한다
