// orbit budget - 예산 정책·비용 원장을 터미널에서 본다·정한다. 웹과 같은 함수·같은 규칙을 쓴다.
// 바꾸는 명령(set·rm)은 사람이 터미널에서 직접 칠 때만 받는다 - 에이전트·파이프가 예산을 풀거나 무제한으로 바꾸지 못하게.
import { userInfo } from "node:os";
import { type BudgetView, METRIC_LABEL, WINDOW_LABEL, budgetOverview, createBudget, deleteBudget, fmtMetric, listBudgets, updateBudget } from "../budget/budget.ts";
import { BUDGET_METRICS, BUDGET_SCOPES, BUDGET_WINDOWS, listCosts, windowRange } from "../budget/ledger.ts";
import { OrbitError } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { EXIT, type Io, UsageError, missingArgument, humanAtTerminal, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit budget list [--json]                      예산 정책별 쓴 양과 남은 양, 상태(UTC 기준)
  orbit budget set --scope global|project|agent [--id 대상] --metric runs|tokens|wall_ms|usd --window day|month
                   (--limit N | --unlimited) [--soft 80] [--alert-only]   정책 만들기·고치기는 사람이 터미널에서만
  orbit budget rm <정책 id>                       정책 지우기는 사람이 터미널에서만
  orbit budget costs [--project id] [--agent id] [--json]   이번 달(UTC) 비용 원장`;

const STATE_TEXT: Readonly<Record<BudgetView["state"], string>> = {
  unlimited: "무제한",
  ok: "여유",
  soft: "soft 도달",
  hard: "한도 - 멈춤",
  over: "한도 넘음(알림만)",
  unpriced: "가격 모름 - 막힘",
  "unknown-usage": "사용량 모름 - 창 끝까지 못 셈",
  unsettled: "미정산 실행 - 막힘",
};

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

const policyLine = (v: BudgetView): string =>
  `${v.id}  ${v.scopeName} · ${METRIC_LABEL[v.metric]} ${WINDOW_LABEL[v.window]}  ${v.unlimited ? "무제한" : `${fmtMetric(v.metric, v.used)} / ${fmtMetric(v.metric, v.limit)}`}  [${STATE_TEXT[v.state]}]${v.hardStop ? "" : " (알림만)"}`;

async function budgetMain(sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  if (sub === undefined || !["list", "set", "rm", "costs"].includes(sub)) throw new UsageError(`모르는 명령: budget ${sub ?? ""}`.trim());
  const p = parseArgs(rest, { values: ["scope", "id", "metric", "window", "limit", "soft", "project", "agent"], bools: ["json", "unlimited", "alert-only"], maxPos: 1 });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  if ((sub === "set" || sub === "rm") && !humanAtTerminal(io)) {
    io.err("거절됨: 예산은 사람이 터미널에서 직접 바꿔요. 에이전트나 파이프로는 바꾸지 않아요. 웹 화면에서도 바꿀 수 있어요\n");
    return EXIT.refused;
  }
  const app = openApp(home, io.env);
  try {
    switch (sub) {
      case "list": {
        const o = budgetOverview(app);
        const lines = o.policies.map(policyLine);
        if (o.unset.global) lines.unshift(`예산 미설정(위임 막힘) - 전체 정책이 없어요${o.unset.projects.length > 0 ? `. 정책 없는 프로젝트: ${o.unset.projects.map((x) => x.name).join(", ")}` : ""}`);
        show(o, lines.length === 0 ? "정책이 없다" : lines.join("\n"));
        return EXIT.ok;
      }
      case "set": {
        const scope = str(p.flags.scope);
        const metric = str(p.flags.metric);
        const window = str(p.flags.window);
        if (scope === undefined || !(BUDGET_SCOPES as readonly string[]).includes(scope)) throw new UsageError(`--scope 는 ${BUDGET_SCOPES.join("·")}`);
        if (metric === undefined || !(BUDGET_METRICS as readonly string[]).includes(metric)) throw new UsageError(`--metric 은 ${BUDGET_METRICS.join("·")}`);
        if (window === undefined || !(BUDGET_WINDOWS as readonly string[]).includes(window)) throw new UsageError(`--window 는 ${BUDGET_WINDOWS.join("·")}`);
        const unlimited = p.flags.unlimited === true;
        const limit = str(p.flags.limit);
        if (unlimited === (limit !== undefined)) throw new UsageError("--limit N 과 --unlimited 중 하나만 주세요");
        const soft = str(p.flags.soft);
        const scopeId = str(p.flags.id) ?? null;
        const cur = listBudgets(app).find((b) => b.scope === scope && b.scopeId === (scope === "global" ? null : scopeId) && b.metric === metric && b.window === window);
        const patch = { unlimited, ...(limit === undefined ? {} : { limit }), ...(soft === undefined ? {} : { softPct: soft }), hardStop: p.flags["alert-only"] !== true };
        const b = cur === undefined ? createBudget(app, { scope, scopeId, metric, window, ...patch }, actorOf()) : updateBudget(app, cur.id, cur.version, patch, actorOf());
        show({ budget: b }, `${cur === undefined ? "만들었다" : "고쳤다"}: ${b.id} ${METRIC_LABEL[b.metric]} ${WINDOW_LABEL[b.window]} ${b.unlimited ? "무제한" : fmtMetric(b.metric, b.limit)}`);
        return EXIT.ok;
      }
      case "rm": {
        const id = p.pos[0];
        if (id === undefined) throw missingArgument("정책 id");
        deleteBudget(app, id, actorOf());
        show({ ok: true }, `지웠다: ${id}`);
        return EXIT.ok;
      }
      case "costs": {
        const m = windowRange("month", app.now());
        const r = listCosts(app, { from: m.start, to: m.end, projectId: str(p.flags.project), agentId: str(p.flags.agent) });
        const t = r.totals;
        const head = `이번 달(UTC) 실행 ${t.runs}회 · 토큰 ${t.tokens.toLocaleString("en-US")} · 금액 ${fmtMetric("usd", t.usd)} · 가격 모름 ${t.unpriced}건 · 구독 ${t.subscription}건`;
        show(r, [head, ...r.events.map((e) => `${e.at}  ${e.runId}  ${e.brain ?? "-"}  [${e.status}]  ${e.usd === null ? "-" : fmtMetric("usd", e.usd)}  ${e.usageKnown ? `토큰 ${((e.inTok ?? 0) + (e.outTok ?? 0)).toLocaleString("en-US")}` : "토큰 모름"}`)].join("\n"));
        return EXIT.ok;
      }
    }
    throw new UsageError(`모르는 명령: budget ${sub}`);
  } catch (e) {
    if (e instanceof OrbitError) {
      io.err(`거절됨(${e.code}): ${e.message}\n`);
      return e.code === "BAD_INPUT" || e.code === "NOT_FOUND" || e.code === "UNAVAILABLE" ? EXIT.refused : EXIT.notPass;
    }
    throw e;
  } finally {
    app.db.close();
  }
}

registerCommand("budget", { usage: USAGE, run: budgetMain });
