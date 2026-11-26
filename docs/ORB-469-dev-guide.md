# MSA M1 개발 가이드 (#469 #470 #471 #472 #473, 에픽 #468)

기획: `docs/planning/msa-v1.md`(에픽 #468 본문과 같음). 가정 A1~A7 은 사용자 확인 전.

## 데이터 계약 (레인 셋이 같은 이름을 쓴다)

### DB - `src/org/schema.ts` 의 `migrate(app.db, "org", [...])` 배열 **끝에 한 단계 추가**
```sql
ALTER TABLE work_items ADD COLUMN repo_root TEXT;
ALTER TABLE work_items ADD COLUMN promise_note TEXT NOT NULL DEFAULT '';
ALTER TABLE project_repos ADD COLUMN base_branch TEXT;
CREATE TABLE work_deps (
  work_id TEXT NOT NULL REFERENCES work_items(id), depends_on TEXT NOT NULL REFERENCES work_items(id),
  created_at TEXT NOT NULL, PRIMARY KEY (work_id, depends_on), CHECK (work_id <> depends_on));
CREATE INDEX work_deps_on ON work_deps(depends_on);
```

### `src/org/work.ts`
- `WorkItem` 에 `repoRoot: string | null` · `promiseNote: string` · `dependsOn: string[]`(앞 이슈 id, 만든 순서).
- `createWork` 입력: `repoRoot?` · `dependsOn?` · `promiseNote?`(+ 지금 있는 `parentId`). `updateWork` 입력: `repoRoot?`(null 로 비우기) · `dependsOn?`(통째 바꾸기) · `promiseNote?` - 지금처럼 version 검사.
- 검사: `repoRoot` 는 그 프로젝트 저장소 중 하나(아니면 BAD_INPUT "이 프로젝트에 붙은 저장소가 아니에요"). `dependsOn` 은 같은 프로젝트 · 자기 자신 금지 · 고리 금지(BAD_INPUT "먼저 끝나야 할 이슈가 서로 기다려요") · 최대 20. `promiseNote` 최대 2000자.
- `export function waitingOn(app, w: WorkItem): { id: string; title: string; status: WorkStatus }[]` - 앞 이슈 중 `done` 이 아닌 것(취소 포함 - 취소는 통과가 아니다).
- `WorkFilter` 에 `parentId?: string`.
- 감사(audit)에 바뀐 칸 이름만(값은 그대로 지금 규칙).

### `src/org/projects.ts`
- 저장소 타입에 `baseBranch: string | null`.
- `export function repoBranch(p: Project, repo: { baseBranch: string | null }): string` = `repo.baseBranch ?? p.watchBranches[0] ?? "main"`.
- `export function setRepoBranch(app, projectId, root, branch: string | null, actor)` - 브랜치 이름 모양 검사(git ref 이름 규칙의 안전한 부분집합 `/^[A-Za-z0-9._\/-]{1,200}$/`, `..` · 앞 `-` 금지). 감사 한 줄.

### 웹 API (`src/web/api/`)
- `POST /api/work` 본문에 `repoRoot` · `dependsOn` · `parentId` · `promiseNote` 받기. `PATCH /api/work/:id` 에 `repoRoot` · `dependsOn` · `promiseNote`.
- `GET /api/work?parentId=` 하위 이슈 목록. 이슈 상세 응답에 `repoRoot` · `promiseNote` · `dependsOn` · `waitingOn`.
- `PATCH /api/projects/:id/repos/:root` 본문 `{ baseBranch: string | null }` - 권한은 프로젝트 설정 바꾸기와 같은 검사.
- 프로젝트 응답의 저장소 줄에 `baseBranch` 와 `branchMissing`(감시가 그 브랜치를 못 찾았는지, 레인 2 가 채움 - 없으면 false).

## 동작 (레인 2)
- `repoFor(app, projectId, root?)`: root 가 없으면 호출자가 넘긴 이슈의 `repoRoot`. `RepoChoice.branch = repoBranch(p, repo)`. 저장소가 여럿인데 둘 다 없으면 지금처럼 BAD_INPUT 이 아니라 **HOLD** "어느 저장소 일인지 정해 주세요 - 이슈에서 저장소를 골라 주세요"(next: 이슈 화면).
- 위임 시작(`beginDelegate`) · 착수 카드 만들기(`snapshotFor`) · 착수 카드 적용: `waitingOn` 이 있으면 HOLD "먼저 끝나야 할 이슈가 있어요: <제목> 외 N개". 착수 카드 스냅샷에 이슈의 repoRoot 가 들어간다(지금 필드).
- 자동 집기(`nextPickup`): 기다리는 이슈는 건너뛴다(다음 후보). 저장소를 못 정하는 이슈(여럿 · 비어 있음)도 건너뛰고, 그 사실은 이슈 쪽에 이유로 보이게(지금 skipped 기록 길 재사용).
- 하트비트 감시(`reconcile.ts`): 저장소마다 `repoBranch` 를 본다. 못 찾으면 말없이 continue 하지 말고 그 저장소의 `branchMissing` 을 참으로 남긴다(찾으면 거짓) - 저장 위치는 레인 2 가 정한다(예: project_repos 에 열 하나 더 또는 메모리 표). 알림 폭주 금지(바뀔 때만).
- 위임 지시문(`promptFor`)에 앞 이슈 블록 - `dependsOn` 중 done 인 것마다:
  ```
  ## 앞 이슈에서 바뀐 것
  ### <앞 이슈 제목> (저장소 <이름>)
  - 약속 메모: <promiseNote 또는 "없음">
  - 커밋 범위: <base 7자>..<head 7자>   (마지막으로 성공한 위임 run 의 refs 에서. 없으면 줄을 뺀다)
  - 바뀐 파일(최대 30): a.ts, b.ts ...    (그 저장소에서 git diff --name-only base..head, 실패하면 줄을 뺀다)
  - 요약: <그 run 요약 첫 5줄>
  ```
  비밀 가림(`maskFor` · `maskOrbitAuth`)을 지나서. 앞 이슈가 없으면 블록 자체가 없다. 모델이 만든 글을 사실처럼 꾸미지 않는다(요약은 "요약:" 머리 그대로).

## 화면 (레인 3)
- `ui/src/lib/types.ts`: WorkItem · 저장소 줄 필드 사본.
- 이슈 화면(`ui/src/pages/work.tsx`): 저장소 고르기(프로젝트 저장소가 둘 이상일 때, 하나면 이름만), 「먼저 끝나야 할 이슈」 고르기(같은 프로젝트 이슈, 여러 개), 약속 메모 칸, 기다림 표지("❗ 먼저: <제목>"), 위임 버튼이 저장소가 정해지면 동작(CLI 안내 문구 대신 "저장소를 먼저 골라 주세요").
- 하위 이슈: 이슈 화면에 하위 이슈 목록(제목 · 저장소 · 상태 · 기다림)과 「하위 이슈 더하기」(제목 · 저장소 · 먼저 칸).
- 이슈 목록 · 홈: 기다리는 이슈에 작은 표지.
- 프로젝트 화면 저장소 줄: 기본 브랜치 보이기 · 바꾸기, `branchMissing` 이면 이유 한 줄.
- 화면 시험이 소스 글자를 많이 읽는다 - 바꾸기 전에 `grep -rl "pages/work.tsx" test` 로 닿는 시험부터.

## 지킬 것
- HOLD 기본 · 모름은 통과 아님(저장소 · 앞 이슈를 모르면 착수 안 함). 효력은 적용된 카드 답만. 카드 viewHash 에 든 글을 말투로 바꾸지 않는다.
- 런타임 의존성 0, 호스트 독립, 비밀 규칙. 화면 글 해요체 · 긴 줄표(U+2014) 금지 · 「버튼」.
- 옛 데이터: 저장소 칸 없는 이슈 + 저장소 하나인 프로젝트는 지금과 똑같이 동작.
- 테스트를 약하게 고쳐 초록 만들기 금지. 새 동작마다 시험, 고친 것을 되돌리면 깨지는지(약화 사본) 확인.
