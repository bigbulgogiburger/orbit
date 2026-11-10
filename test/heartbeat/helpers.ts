// 하트비트 시험 도우미 — 정책·TAP 이 든 임시 저장소를 프로젝트로 붙이고 담당 에이전트를 둔 세계, 무인 허용 카드 접수·적용. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
import { cpSync, existsSync } from "node:fs";
import { applyApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { listBrains, saveBrain } from "../../src/brains/index.ts";
import type { App } from "../../src/core/app.ts";
import "../../src/heartbeat/index.ts";
import { type Agent, createAgent } from "../../src/org/agents.ts";
import { type Person, type Project, addPerson, addRepo } from "../../src/org/projects.ts";
import { commit, initRepo, projectFiles, tapScript, tmp } from "../runner/helpers.ts";
import { memApp } from "../web/helpers.ts";

export type World = { app: App; home: string; dir: string; owner: Person; project: Project; root: string; lead: Agent; budgetId: string; commit: (files?: Record<string, string>) => string };

let n = 0;
let repoTemplate: string | undefined;

/** main 에 정책(node tap.mjs → 통과 3)이 든 저장소 + 승인 + 프로젝트 + 담당 에이전트. */
export function world(o: { now?: () => Date; agent?: Record<string, unknown>; files?: Record<string, string>; reviewProfile?: (home: string) => void } = {}): World {
  let dir: string;
  if (o.files === undefined) {
    // 같은 기본 이력만 한 번 준비한다. 시험은 .git 까지 복사한 자기 저장소와 새 home·DB 를 쓴다.
    if (repoTemplate === undefined || !existsSync(repoTemplate)) repoTemplate = initRepo(projectFiles(tapScript({ pass: 3 }))).dir;
    dir = tmp();
    cpSync(repoTemplate, dir, { recursive: true });
  } else {
    ({ dir } = initRepo(projectFiles(tapScript({ pass: 3 }), undefined, o.files)));
  }
  const home = tmp("orbit-hb-home-");
  const app = memApp({ home, now: o.now });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  const root = (project.repos[0] as Project["repos"][number]).rootCommit;
  o.reviewProfile?.(home);
  const requested = o.agent?.brain;
  if (typeof requested === "string" && !listBrains(app).some((b) => b.name === requested)) saveBrain(app, { name: requested, kind: "fake", permission: "workspace-write", options: { scenario: "ok" } }, "test");
  const lead = createAgent(app, { name: `lead-${++n}`, projectId: project.id, role: "lead", ...(o.agent ?? {}) }, "test");
  // 예산 미설정은 통과가 아니다(D-025, ORB-29 입장 검사) — 하트비트 시험은 "무제한" 을 명시한 전체 예산 위에서 시작한다.
  const budget = createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  return { app, home, dir, owner, project, root, lead, budgetId: budget.id, commit: (files = { [`f${++n}.txt`]: `${n}\n` }) => commit(dir, files, `c${n}`) };
}

/** "무인 로컬 실행 허용" 카드를 내고 owner 가 승인을 접수한다. apply 가 참이면 적용까지(효력은 적용된 답만). */
export function unattendedCard(w: World, apply = true): string {
  const card = requestUnattendedLocal(w.app, w.project.id, true, "test");
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  if (apply) applyApproval(w.app, card.id, "test");
  return card.id;
}
