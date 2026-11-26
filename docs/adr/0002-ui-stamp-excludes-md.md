# ADR-002: 화면 빌드 도장은 `ui/` 안의 `.md` 문서를 해시하지 않는다

> Status: Accepted
> Date: 2026-11-26
> Scope: sub-ui (`ui/scripts/stamp.mjs` · `test/web/ui-bundle.test.ts`)
> 고친 것: [ADR-001](0001-nested-claude-md.md) 의 대가 "`ui/CLAUDE.md` 를 고치면 화면을 다시 빌드한다"

## Context
- ADR-001 로 `ui/CLAUDE.md` 를 만들었는데, 화면 도장 `web/.build-stamp` 의 `source` 해시는 `ui/` 아래에서 점으로 시작하지 않는 파일을 모두 넣는다. 그래서 `ui/CLAUDE.md` 의 글 한 줄만 고쳐도 `test/web/ui-bundle.test.ts` 가 "ui 소스가 바뀌었는데 web/ 를 다시 빌드하지 않았다" 로 깨졌다
- 다시 빌드한 커밋은 `web/.build-stamp` 가 바뀌어 문서만 바꾼 커밋(`docs_only_paths`: `docs/**` · `**/*.md`)으로 인정받지 못하고, push 전에 전체 게이트(이 PC 약 55분)를 불렀다
- `ui/src` 의 코드는 `.md` 를 import 하지 않는다(`?raw` · `import.meta.glob` · `assetsInclude` 없음). 그런데 **Tailwind 4 는 `@source` 를 적지 않으면 `ui/` 아래 `.md` 까지 훑어 클래스를 줍는다** - 리뷰에서 `ui-copy.md` 에만 있던 `after:-inset-[7px]` 가 배포 CSS 에 들어 있던 것을 찾았다. 그래서 `.md` 를 도장에서 빼려면 Tailwind 가 먼저 `.md` 를 읽지 않아야 한다
- 도장이 지키려는 것은 "번들이 소스와 맞는가"이지 문서가 아니다
- 사용자가 #443(`/organize-claude-md nested be/fe full`) 진행 중 이 안을 골랐다

## Decision
0. `ui/src/index.css` 에 `@source not "../**/*.md";` 를 둔다 - Tailwind 가 문서에서 클래스를 줍지 않는다(이번 빌드에서 문서에만 있던 `after:-inset-[7px]` 규칙 하나가 CSS 에서 빠졌다). 시험이 이 줄을 지킨다
1. `ui/scripts/stamp.mjs` 의 `sourceFiles` 는 `node_modules` · 점 이름에 더해 **`public/` 밖에서 이름이 `.md` 로 끝나는 파일**(대소문자 무관)을 뺀다. 폴더는 빼지 않고, `public/` 은 vite 가 `web/` 로 그대로 복사하니 남긴다
2. 같은 규칙을 따로 계산하는 `test/web/ui-bundle.test.ts` 의 `sourceEntries` 도 같이 뺀다
3. 빠지는 것은 `.md` 하나다. `.mdx`, `.md` 이름 폴더 안의 파일, `public/*.md`, 공용 파일은 그대로 도장을 바꾼다(시험 `#443 stamp.mjs` 가 임시 `ui/` 로 하나씩 본다)
4. 같이 막은 빈틈: 화면이 값으로 다시 내보내는 `src/deploy/parameter-secrets.ts`(`ui/src/lib/deploy-guide.ts:3`)가 번들에 드는데 공용 파일 목록에 없어, 이 파일만 고치면 빌드를 잊어도 시험이 못 잡았다. 두 곳의 목록에 더했다

## Consequences
- 좋은 점: `ui/CLAUDE.md` · 앞으로 `ui/` 에 둘 문서를 고쳐도 화면을 다시 빌드하지 않고, 문서만 바꾼 커밋으로 끝난다
- 대가: 이 결정을 넣는 커밋 한 번은 도장 규칙이 바뀌어 `web/.build-stamp` 를 다시 만들고 전체 게이트를 돈다
- 대가: 만약 화면이 `.md` 를 번들에 넣게 되면(예: `?raw` import) 그 파일은 도장 밖이라 빌드를 잊어도 시험이 못 잡는다 → 그때는 이 결정을 다시 연다. `index.css` 의 `@source not` 줄을 지워도 같은 빈틈이 생긴다(시험이 그 줄을 지킨다)

## Alternatives Considered
- **매번 다시 빌드**: `ui/CLAUDE.md` 를 고칠 때마다 전체 게이트 → 문서 정리 비용이 너무 큼, 기각
- **`ui/CLAUDE.md` 를 고치지 않고 참조 문서에만 적기**: `ui/CLAUDE.md` 의 낡은 사실(페이지 수 · 시험 수)이 남음, 기각
- **`CLAUDE.md` 한 이름만 빼기**: `ui/` 의 다른 문서가 생기면 같은 일이 되풀이됨 → `.md` 전체

## Related
- [ADR-001](0001-nested-claude-md.md) · `ui/scripts/stamp.mjs` · `test/web/ui-bundle.test.ts` · [ui.md](../../ui/.claude/docs/reference/ui.md)
