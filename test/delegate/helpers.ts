// 위임 시험 도우미 — 임시 git 저장소(정책·TAP 검사 포함)를 승인한 프로젝트·담당 에이전트·일감이 있는 앱을 만든다. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
// 앱은 데몬 모듈(daemon.ts → 모든 API)을 읽지 않고 표만 만든다 — 다른 기능 모듈의 입장 검사가 끼지 않게(대역은 stubAdmissions 로만).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ensureApprovals } from "../../src/approvals/approvals.ts";
import { ensureBrains, listBrains, saveBrain } from "../../src/brains/index.ts";
import { type App } from "../../src/core/app.ts";
import { makeApp } from "../helpers/app.ts";
import { ensureAudit } from "../../src/core/audit.ts";
import { type Db, openDb } from "../../src/core/db.ts";
import { type AdmissionRequest, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { ensureDelegate } from "../../src/delegate/index.ts";
import { ensureNotify } from "../../src/notify/notify.ts";
import { type Agent, createAgent } from "../../src/org/agents.ts";
import { type Person, type Project, addPerson, addRepo } from "../../src/org/projects.ts";
import { type Run, getRun } from "../../src/org/runs.ts";
import { ensureRuns } from "../../src/org/runs.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { type WorkItem, createWork } from "../../src/org/work.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { cleanupAll, initRepo, projectFiles, tapScript, tmp } from "../runner/helpers.ts";

/** 시험이 켜고 끄는 막음 — 위임 입장 검사에 끼운다(이름이 다른 레인과 겹치지 않는다). */
export const gate: { block: ((r: AdmissionRequest) => boolean) | null } = { block: null };

/** 이 레인이 등록하지 않는 필수 입장 검사만 대역으로 채운다(이미 있으면 그대로). 채운 이름을 돌려준다. */
export function stubAdmissions(): string[] {
  const filled: string[] = [];
  for (const n of ["estop", "unattended", "budget"]) {
    if (!hasAdmission(n)) {
      registerAdmission(n, () => ({ ok: true }));
      filled.push(n);
    }
  }
  if (!hasAdmission("t-delegate-gate")) registerAdmission("t-delegate-gate", (_a, r) => (gate.block?.(r) === true ? { ok: false, code: "TEST_GATE", reason: "시험이 막았다" } : { ok: true }));
  return filled;
}

const dbs: Db[] = [];
export function cleanup(): void {
  for (const d of dbs.splice(0)) {
    try {
      d.close();
    } catch {
      /* 이미 닫힘 */
    }
  }
  gate.block = null;
  cleanupAll();
}

export type World = { app: App; home: string; dir: string; base: string; project: Project; agent: Agent; work: WorkItem; owner: Person };

export type WorldOpts = { brain?: string; reviewBrain?: string | null; autoStart?: boolean; body?: string; env?: NodeJS.ProcessEnv; createdBy?: "owner" | string; source?: "local" | "github"; reviewProfile?: (home: string) => void };

/** main 에 정책(TAP 3개 통과)이 든 저장소 · 그 저장소를 승인한 프로젝트 · 담당(lead) · 할 일 하나. */
export function world(o: WorldOpts = {}): World {
  const home = tmp("orbit-dlg-home-");
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home, db, env: o.env ?? process.env });
  ensureAudit(app);
  ensureOrg(app);
  ensureRuns(app);
  ensureApprovals(app);
  ensureBrains(app);
  ensureNotify(app);
  ensureDelegate(app);
  app.bus.lastSeq();
  const owner = addPerson(app, { name: "주인" }, "test");
  const { dir, head: base } = initRepo(projectFiles(tapScript({ pass: 3 }), undefined, { "README.md": "# 시험 저장소\n" }));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  o.reviewProfile?.(home);
  if (o.brain !== undefined && !listBrains(app).some((b) => b.name === o.brain)) fakeBrain(app, o.brain, "ok");
  const agent = createAgent(app, { name: "lead-one", projectId: project.id, role: "lead", brain: o.brain ?? "fake", reviewBrain: o.reviewBrain ?? null, autoPickup: true, autoStart: o.autoStart === true }, "test");
  const createdBy = o.createdBy === undefined || o.createdBy === "owner" ? `person:${owner.id}` : o.createdBy;
  const work = createWork(
    app,
    { projectId: project.id, title: "README 에 한 줄 더하기", body: o.body ?? "README 끝에 안내 한 줄을 더한다.", ...(o.source === "github" ? { source: "github", externalRef: "gh-1" } : {}) },
    createdBy,
  );
  return { app, home, dir, base, project, agent, work, owner };
}

/** 시험용 두뇌(fake) — 시나리오별. 시간 제한은 프로필 하한(10초). */
export function fakeBrain(app: App, name: string, scenario: string, options: Record<string, unknown> = {}): string {
  saveBrain(app, { name, kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario, ...options } }, "test");
  return name;
}

/** 브랜치 ref 가 가리키는 커밋(없으면 null). */
export function refOf(dir: string, ref: string): string | null {
  try {
    return git(dir, ["rev-parse", "--verify", "--quiet", ref]).trim();
  } catch {
    return null;
  }
}

/** 위임 작업공간 폴더(Orbit 홈 아래)와 예전 자리(저장소 .git 안)에 남은 것(끝나면 둘 다 비어야 한다). */
export function leftoverWorktrees(w: { app: App; dir: string }): string[] {
  const ls = (d: string): string[] => {
    try {
      return readdirSync(d);
    } catch {
      return [];
    }
  };
  return [...ls(join(w.app.home, "worktrees")), ...ls(join(commonDir(w.dir), "orbit", "worktrees"))];
}

export async function waitFor(pred: () => boolean, ms = 20_000, what = "조건"): Promise<void> {
  const until = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > until) throw new Error(`${what} 을 기다리다 시간이 다 됐다`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const runOf = (app: App, id: string): Run => getRun(app, id);
