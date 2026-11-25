// 시험용 두뇌 - 실제 모델 없이 정해진 시나리오대로 움직인다(시험·데모·UAT 용). 화면에는 늘 "시험용"으로 보인다.
// options.scenario: ok(답만) · edit(파일 고침) · fail(실패) · hang(무활동) · truncate(최종 결과 없음) · slow(지연 뒤 완료)
//   · deny(쓰기를 시도했다가 거부당하고 아무것도 쓰지 않음 - 읽기 전용 확인 시험용)
//   · steps(정해진 간격으로 읽기 신호, options.intervalMs · options.steps)
// options.edits: [{path, content}] - 작업공간 안 상대 경로만. options.usdPerRun: 비용(예산 시험용, 기본 0.01).
// options.reply: 완료 때 낼 최종 글(정해진 답이 필요한 시험 - 스킬 요약·만들기 등, 512KB 까지). 없으면 기본 문장.
// options.replies: 지시문 안의 표식 → 고정 답. 첫 일치 항목을 쓰며, 없으면 reply 로 돌아간다.
import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { activityTool } from "./activity.ts";
import type { BrainAdapter } from "./registry.ts";
import { type BrainRun, emptyRun } from "./types.ts";

const sleep = (ms: number, signal?: AbortSignal): Promise<boolean> =>
  new Promise((res) => {
    if (signal?.aborted === true) return res(false);
    const abort = (): void => { clearTimeout(t); res(false); };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      res(true);
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });

/** `.git` 을 가리킬 수 있는 칸인가 - Windows 는 대소문자(`.GIT`)·끝 점/공백(`.git.`)·8.3 짧은 이름(`GIT~1`)도 같은 곳이다. */
const gitAlias = (part: string): boolean => part.replace(/[. ]+$/, "").toLowerCase() === ".git" || /~\d/.test(part);

/** 작업공간 밖을 가리키는 경로는 거절한다. 글자뿐 아니라 실제 경로(링크·junction 을 따라간 곳)로도 본다. */
export function insideWorkspace(cwd: string, rel: string): string | null {
  if (typeof rel !== "string" || rel === "" || isAbsolute(rel) || rel.includes("\0") || rel.includes(":")) return null; // `:` = 드라이브·대체 스트림
  const abs = resolve(cwd, rel);
  const r = relative(cwd, abs);
  if (r === "" || r.startsWith("..") || isAbsolute(r) || r.split(/[\\/]/).some(gitAlias)) return null;
  let real: string;
  try {
    real = realpathSync(cwd);
  } catch {
    return null;
  }
  // 이미 있는 가장 가까운 조상 폴더의 실제 경로가 작업공간 안이어야 한다(링크를 따라 밖으로 새지 않게).
  let dir = dirname(abs);
  while (!existsSync(dir)) {
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  const rr = relative(real, realpathSync(dir));
  if (rr.startsWith("..") || isAbsolute(rr)) return null;
  // 작업공간 아래 경로의 칸마다 실제 항목을 본다(lstat 은 링크를 따라가지 않는다):
  // 링크·junction(끊어진 것 포함)이 끼어 있으면 거절, 마지막 칸이 다른 곳과 내용을 나눠 쓰는 하드 링크 파일이면 거절.
  const parts = r.split(/[\\/]/);
  let p = cwd;
  for (let i = 0; i < parts.length; i++) {
    p = resolve(p, parts[i] as string);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(p);
    } catch {
      break; // 여기부터 없다 - 새로 만든다
    }
    const last = i === parts.length - 1;
    if (st.isSymbolicLink()) return null;
    if (!last && !st.isDirectory()) return null;
    if (last && (!st.isFile() || st.nlink > 1)) return null;
  }
  return abs;
}

const SCENARIOS: readonly string[] = ["ok", "edit", "fail", "hang", "truncate", "slow", "deny", "steps"];

function stepOption(value: unknown, fallback: number, min: number, max: number): number | null {
  if (value === undefined) return fallback;
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

export const fakeAdapter: BrainAdapter = {
  kind: "fake",
  async run(p, task): Promise<BrainRun> {
    const readOnly = p.permission === "read-only";
    const scenario = typeof p.options.scenario === "string" ? p.options.scenario : readOnly ? "ok" : "edit";
    // 모르는 시나리오(오타 등)는 완료로 치지 않는다(fail-closed).
    if (!SCENARIOS.includes(scenario)) return { ...emptyRun("failed", "시험 시나리오를 확인해 주세요"), providerStopped: true };
    const usd = typeof p.options.usdPerRun === "number" ? p.options.usdPerRun : 0.01;
    const now = (): string => new Date().toISOString();
    task.onEvent?.({ kind: "init", text: `fake:${scenario}`, at: now() });
    if (scenario === "hang") {
      const ok = await sleep(Math.min(p.inactivitySec, p.timeoutSec) * 1000, task.signal);
      return { ...emptyRun(ok ? "inactivity" : "cancelled", ok ? "시험용 모델이 멈췄어요" : "실행을 중단했어요"), providerStopped: true };
    }
    if (scenario === "slow") {
      const ms = typeof p.options.delayMs === "number" ? p.options.delayMs : 1500;
      if (!(await sleep(ms, task.signal))) return { ...emptyRun("cancelled", "실행을 중단했어요"), providerStopped: true };
    }
    let stepEvents = 0;
    if (scenario === "steps") {
      const interval = stepOption(p.options.intervalMs, 1000, 10, 120_000);
      const count = stepOption(p.options.steps, 5, 1, 120);
      if (interval === null || count === null) return { ...emptyRun("failed", "시험용 모델의 진행 간격과 횟수를 확인해 주세요"), providerStopped: true };
      const deadline = performance.now() + p.timeoutSec * 1000;
      const idleLimit = p.inactivitySec * 1000;
      for (let i = 0; i < count; i++) {
        const remaining = deadline - performance.now();
        if (!(await sleep(Math.min(interval, remaining, idleLimit), task.signal))) return { ...emptyRun("cancelled", "실행을 중단했어요"), providerStopped: true };
        if (performance.now() >= deadline) return { ...emptyRun("timeout", "시험용 모델의 실행 시간이 지났어요"), providerStopped: true };
        if (interval >= idleLimit) return { ...emptyRun("inactivity", "시험용 모델이 멈췄어요"), providerStopped: true };
        const file = i % 2 === 0 ? "README.md" : "src/example.ts";
        task.onEvent?.({ kind: "tool", text: `read ${file}`, at: now(), activityTool: activityTool("Read", file) });
        stepEvents++;
      }
    }
    if (scenario === "truncate") return { ...emptyRun("unparseable", "최종 결과를 받지 못했어요"), events: 3 };
    if (scenario === "fail") {
      return { ...emptyRun("failed", "시험용 모델이 실패를 보고했어요"), providerStopped: true, usage: { in: 50, out: 5, cacheRead: 0, cacheWrite: 0 }, usageComplete: true, cost: { usd, status: "estimated" } };
    }
    if (scenario === "deny") {
      // 읽기 전용 두뇌 흉내: 쓰기 도구를 부르고 권한 오류로 거부당한다(아무것도 쓰지 않는다).
      const targets = (Array.isArray(p.options.edits) ? (p.options.edits as { path: unknown }[]).map((e) => String(e.path)) : ["ORBIT_FAKE.md"]).slice(0, 20);
      for (const t of targets) {
        task.onEvidence?.({ kind: "tool", rawText: `write ${t}`, truncated: false });
        task.onEvidence?.({ kind: "error", rawText: `거부(permission denied): 읽기 전용이라 ${t} 에 쓸 수 없어요`, truncated: false });
        task.onEvent?.({ kind: "tool", text: `write ${t}`, at: now() });
        task.onEvent?.({ kind: "error", text: `거부(permission denied): 읽기 전용이라 ${t} 에 쓸 수 없어요`, at: now() });
      }
      const text = `시험용 모델의 쓰기 요청 ${targets.length}번이 거부됐어요`;
      task.onEvent?.({ kind: "text", text, at: now() });
      // ORB-200: 읽기 전용일 때만 거부를 근거로 싣는다(fake 는 개발 모드에서만 돈다).
      const denials = readOnly ? [{ tool: "write", count: targets.length }] : [];
      return { ...emptyRun("completed", ""), error: null, exitCode: 0, finalText: text, events: 2 + 2 * targets.length, providerStopped: true, model: "fake", log: `fake scenario=deny\n${text}\n`, usage: { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 }, usageComplete: true, cost: { usd, status: "estimated" }, ...(denials.length > 0 && targets.length > 0 ? { denials } : {}) };
    }
    const changed: string[] = [];
    // 읽기 전용 프로필은 쓰지 않는다 - 쓰라는 시나리오면 완료로 치지 않는다(fail-closed).
    if (scenario === "edit" && readOnly) return { ...emptyRun("failed", "읽기 전용 모델이 파일 쓰기 시나리오를 받았어요"), providerStopped: true };
    if (scenario === "edit") {
      const edits = Array.isArray(p.options.edits) ? (p.options.edits as { path: string; content: string }[]) : [{ path: "ORBIT_FAKE.md", content: `# 시험용 모델이 쓴 파일\n\n${task.prompt.slice(0, 200)}\n` }];
      for (const e of edits.slice(0, 20)) {
        const abs = insideWorkspace(task.cwd, e.path);
        if (abs === null || typeof e.content !== "string") return { ...emptyRun("failed", "쓸 경로나 파일 내용을 확인해 주세요"), providerStopped: true };
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, e.content);
        changed.push(e.path);
        task.onEvent?.({ kind: "tool", text: `write ${e.path}`, at: now(), activityTool: activityTool("Write", e.path) });
      }
    }
    // ORB-133: 지시문 표식별 고정 답 - 실제 모델 없이 만들기·시험·채점 시나리오를 재현한다.
    const replies = typeof p.options.replies === "object" && p.options.replies !== null ? p.options.replies as Record<string, unknown> : {};
    const matched = Object.entries(replies).find(([marker]) => task.prompt.includes(marker))?.[1];
    const answer = typeof matched === "string" ? matched : p.options.reply;
    const reply = typeof answer === "string" ? answer.slice(0, 512 * 1024) : null;
    const finalText = reply ?? (changed.length > 0 ? `시험용 모델이 파일 ${changed.length}개를 고쳤어요. ${changed.join(", ")}` : "시험용 모델이 할 일을 읽었어요. 고친 파일은 없어요.");
    task.onEvent?.({ kind: "text", text: finalText, at: now() });
    return {
      outcome: "completed",
      exitCode: 0,
      signal: null,
      finalText,
      events: 3 + changed.length + stepEvents,
      usage: { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 },
      usageComplete: true,
      cost: { usd, status: "estimated" },
      providerStopped: true,
      sessionKey: null,
      model: "fake",
      error: null,
      log: `fake scenario=${scenario}\n${finalText}\n`,
    };
  },
  probe(p) {
    return {
      status: "pass",
      checks: [
        { code: "FAKE", level: "warn", message: "시험용 모델이에요. 데모와 시험에만 써요" },
        { code: "SCENARIO", level: "info", message: `시나리오: ${String(p.options.scenario ?? (p.permission === "read-only" ? "ok" : "edit"))}` },
      ],
      version: "fake-1",
      at: new Date().toISOString(),
    };
  },
};
