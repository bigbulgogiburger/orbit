// 머지 게이트 시험 도우미 — 정책·검사·가짜 AI 리뷰가 갖춰진 실제 임시 저장소(main = base, feat = head 를 체크아웃)를 프로젝트에 붙인다.
// (*.test.ts 가 아니라서 테스트로 돌지 않는다. 임시 폴더는 러너 도우미가 만들고 web 도우미의 cleanup 이 지운다.)
import assert from "node:assert/strict";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { answerGitCard, applyGitCard, cardState, issueGitCard } from "../../src/web/gitcards.ts";
import { cardScenario } from "../runner/helpers.ts";
import { memApp } from "../web/helpers.ts";

const IDENTITY = ["user.name=Test", "user.email=test@example.invalid", "commit.gpgsign=false"];

export async function mergeWorld(o: Parameters<typeof cardScenario>[0] = { check: "pass", review: "clean" }) {
  const s = await cardScenario(o);
  const app = memApp({ home: s.home });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: s.dir, actor: "test" });
  return { s, app, owner, project, projectId: project.id, path: s.dir };
}

export type World = Awaited<ReturnType<typeof mergeWorld>>;

/** 이 변경의 git 결정 카드를 발급하고 답한다(apply 면 적용까지). */
export function decide(w: World, answer: "approve" | "reject" | "hold" = "approve", apply = true): void {
  const { app, s, owner, projectId, path } = w;
  const issued = issueGitCard(app, path, "test", { head: s.head, base: s.base });
  const st = cardState(app, path, s.head, s.base);
  assert.equal(st.available, true, st.reason ?? "");
  answerGitCard(app, projectId, path, owner, { answer, seenViewHash: st.viewHash, cardId: st.cardId, head: s.head, base: s.base });
  if (apply) applyGitCard(app, projectId, path, "test", { cardId: st.cardId, version: issued.version, head: s.head, base: s.base });
}

export const oidOf = (dir: string, rev: string): string => git(dir, ["rev-parse", rev]).trim();

/** main 을 작업 폴더를 건드리지 않고 한 커밋 앞으로(내용은 그대로) — "대상 가지가 그 사이 움직임". */
export function moveMain(dir: string): string {
  const tip = oidOf(dir, "refs/heads/main");
  const c = git(dir, ["commit-tree", `${tip}^{tree}`, "-p", tip, "-m", "moved"], { configs: IDENTITY }).trim();
  git(dir, ["update-ref", "refs/heads/main", c, tip]);
  return c;
}

export { IDENTITY };
