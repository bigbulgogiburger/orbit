// 일감 대화 시험 도우미(ORB-198) — *.test.ts 가 아니라서 시험으로 돌지 않는다.
// 승인된 git 저장소 하나(추적 안 된 .env 가 작업 폴더에 있다)를 가진 프로젝트 · 그 프로젝트 담당 에이전트 · 그 에이전트의 두뇌(시험용 fake, 읽기 전용).
// proved: 그 두뇌의 읽기 전용 확인 기록을 지금 지문으로 심는다("stale" 이면 낡은 지문, false 면 안 심음).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getBrain, saveBrain } from "../../src/brains/index.ts";
import { ensureReadOnlyProbes, fingerprintOfAsync } from "../../src/brains/readonly-probe.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { initRepo } from "../runner/helpers.ts";
import { memApp } from "../web/helpers.ts";
import { ask } from "./helpers.ts";

export const FILES = { "README.md": "# 가게 저장소\n", "src/shop.ts": "export const shop = 1;\n" };
export const ENV_SECRET = "ORB198_UNTRACKED_DOTENV_VALUE";

export type WorkWorldOpts = { reply?: string; replies?: Record<string, string>; options?: Record<string, unknown>; proved?: boolean | "stale"; repos?: 1 | 2; budget?: false; permission?: "read-only" | "workspace-write" };

export async function workWorld(o: WorkWorldOpts = {}) {
  const app = memApp();
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  if (o.budget !== false) createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const { dir } = initRepo(FILES);
  writeFileSync(join(dir, ".env"), `TOKEN=${ENV_SECRET}\n`); // 추적 안 된 파일 — 사본에 들어가면 안 된다
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  if (o.repos === 2) addRepo(app, { repoDir: initRepo({ "OTHER.md": "다른 저장소\n" }).dir, projectId: project.id, actor: "test" });
  saveBrain(app, { name: "reader", kind: "fake", permission: o.permission ?? "read-only", options: { scenario: "ok", reply: o.reply ?? ask("무엇을 할까요?"), replies: o.replies ?? {}, ...o.options } }, "test");
  if (o.proved !== undefined && o.proved !== false) {
    ensureReadOnlyProbes(app);
    const fp = o.proved === "stale" ? "0".repeat(64) : await fingerprintOfAsync(app, getBrain(app, "reader"));
    app.db.prepare("INSERT INTO brain_readonly_probes(profile,fingerprint,verdict,ok,reasons,at) VALUES (?,?, 'proved',1,'[]',?)").run("reader", fp, app.now().toISOString());
  }
  const agent = createAgent(app, { name: "shop-lead", projectId: project.id, role: "lead", brain: "reader", instructions: "## 할 일\n가게 코드를 돌본다" }, "test");
  return { app, owner, project, agent, dir, actor: owner.id };
}

export const answer = (text: string) => JSON.stringify({ answer: text });
export const workDraft = (d: Record<string, unknown>, fill: Record<string, string> = {}, notes = "초안이에요") => JSON.stringify({ fill, draft: d, notes });
export const GOOD_FILL = { goal: "README 에 설치 방법을 적는다", done: "README 에 설치 절이 있다" };
