// orbit sm — SI/SM 확장을 터미널에서: 고객사·SLA 정책·요청 접수·응답·공수·월간 보고서. 웹과 같은 함수·같은 규칙을 쓴다.
// 공수 확정은 카드만 여기서 내고, 답·적용은 웹 화면(승인 카드)에서 한다 — 확정은 사람이 본 카드를 적용해야 된다.
import { writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { resolve } from "node:path";
import { OrbitError } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { personByName } from "../org/projects.ts";
import {
  addTimeEntry,
  createCustomer,
  createSlaPolicy,
  fmtMinutes,
  linkProjectCustomer,
  listCustomers,
  listRequests,
  listSlaPolicies,
  listTimeEntries,
  monthlyReport,
  monthRange,
  reportFile,
  requestTimeConfirm,
  respondWork,
  submitRequest,
  timeSummary,
} from "../sism/index.ts";
import { EXIT, type Io, UsageError, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit sm customer list|add <이름> [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--contact 담당자] [--sla 정책id]
  orbit sm sla list|add <이름> [--p1 응답/해결(분)] [--p2 …] [--p3 …] [--p4 …] [--business-hours] [--utc-offset 분]
  orbit sm link <프로젝트 id> --customer <고객사 id|none>      프로젝트를 고객사에 잇기
  orbit sm request <제목> --project <id> --kind incident|change|inquiry [--priority P1~P4] [--body 내용] [--reporter 이름]
  orbit sm requests [--project id] [--customer id] [--all] [--json]   (기본은 열린 요청만)
  orbit sm respond <일감 id>                       첫 응답을 기록
  orbit sm time add <분> --project <id> --by <이름> [--date YYYY-MM-DD] [--work 일감id] [--note 메모]
  orbit sm time list|confirm [--project id] [--month YYYY-MM] [--json]   confirm: "공수 확정" 카드를 냄(답·적용은 웹에서)
  orbit sm report --customer <id> --month YYYY-MM [--format md|html|json] [--out 파일]   월간 운영 보고서(UTC 기준)`;

/** 기본 SLA 시한(분) — 응답/해결. */
const DEFAULT_TARGETS: Readonly<Record<string, [number, number]>> = { P1: [30, 240], P2: [60, 480], P3: [240, 1440], P4: [480, 4320] };

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

function targetOf(v: string | undefined, p: string): { respondMin: number; resolveMin: number } {
  if (v === undefined) {
    const d = DEFAULT_TARGETS[p] as [number, number];
    return { respondMin: d[0], resolveMin: d[1] };
  }
  const m = /^(\d{1,6})\/(\d{1,6})$/.exec(v);
  if (m === null) throw new UsageError(`--${p.toLowerCase()} 는 응답분/해결분 꼴이어야 한다(예: 30/240)`);
  return { respondMin: Number(m[1]), resolveMin: Number(m[2]) };
}

async function smMain(sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  const subs = ["customer", "sla", "link", "request", "requests", "respond", "time", "report"];
  if (sub === undefined || !subs.includes(sub)) throw new UsageError(`모르는 명령: sm ${sub ?? ""}`.trim());
  const p = parseArgs(rest, {
    values: ["start", "end", "contact", "sla", "p1", "p2", "p3", "p4", "utc-offset", "customer", "project", "kind", "priority", "body", "reporter", "by", "date", "work", "note", "month", "format", "out"],
    bools: ["json", "business-hours", "all"],
    maxPos: 2,
  });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  const need = (i: number, what: string): string => {
    const v = p.pos[i];
    if (v === undefined) throw new UsageError(`${what} 를 알려 주세요`);
    return v;
  };
  const flag = (name: string, what: string): string => {
    const v = str(p.flags[name]);
    if (v === undefined) throw new UsageError(`--${name} (${what}) 를 알려 주세요`);
    return v;
  };
  const actor = actorOf();
  const app = openApp(home, io.env);
  try {
    const action = sub === "customer" || sub === "sla" || sub === "time" ? need(0, "할 일(list·add…)") : "";
    switch (`${sub} ${action}`.trim()) {
      case "customer list": {
        const xs = listCustomers(app);
        show({ customers: xs }, xs.length === 0 ? "고객사가 없다 — orbit sm customer add <이름>" : xs.map((c) => `${c.id}  ${c.name}  계약 ${c.contractStart ?? "?"}~${c.contractEnd ?? "?"}  SLA ${c.slaPolicyName ?? "없음"}  프로젝트 ${c.projects.length}개`).join("\n"));
        return EXIT.ok;
      }
      case "customer add": {
        const c = createCustomer(app, { name: need(1, "고객사 이름"), contractStart: str(p.flags.start), contractEnd: str(p.flags.end), contact: str(p.flags.contact), slaPolicyId: str(p.flags.sla) }, actor);
        show({ customer: c }, `만들었다: ${c.id} ${c.name}`);
        return EXIT.ok;
      }
      case "sla list": {
        const xs = listSlaPolicies(app);
        show({ policies: xs }, xs.length === 0 ? "SLA 정책이 없다 — orbit sm sla add <이름>" : xs.map((x) => `${x.id}  ${x.name}  ${x.businessHours ? "업무 시간" : "24시간"}  ${(["P1", "P2", "P3", "P4"] as const).map((k) => `${k} ${x.targets[k].respondMin}/${x.targets[k].resolveMin}분`).join(" · ")}`).join("\n"));
        return EXIT.ok;
      }
      case "sla add": {
        const targets = Object.fromEntries((["P1", "P2", "P3", "P4"] as const).map((k) => [k, targetOf(str(p.flags[k.toLowerCase()]), k)]));
        const off = str(p.flags["utc-offset"]);
        const x = createSlaPolicy(app, { name: need(1, "정책 이름"), targets, businessHours: p.flags["business-hours"] === true, utcOffsetMin: off === undefined ? undefined : off }, actor);
        show({ policy: x }, `만들었다: ${x.id} ${x.name}`);
        return EXIT.ok;
      }
      case "link": {
        const c = flag("customer", "고객사 id 또는 none");
        const pr = linkProjectCustomer(app, need(0, "프로젝트 id"), c === "none" ? null : c, actor);
        show({ project: pr }, `${pr.name}: 고객사 ${pr.customerId ?? "없음"}`);
        return EXIT.ok;
      }
      case "request": {
        const r = submitRequest(app, { projectId: flag("project", "프로젝트 id"), kind: flag("kind", "incident·change·inquiry"), priority: str(p.flags.priority) ?? "P3", title: need(0, "요청 제목"), body: str(p.flags.body), reporter: str(p.flags.reporter) }, actor);
        show(
          { item: r.item, request: r.request, warnings: r.warnings },
          [`받았다: ${r.item.id} [${r.item.priority}] ${r.item.title}`, `  응답 기한 ${r.request.respondBy ?? "없음"} · 해결 기한 ${r.request.resolveBy ?? "없음"} (UTC)`, ...r.warnings.map((w) => `  경고: ${w}`)].join("\n"),
        );
        return EXIT.ok;
      }
      case "requests": {
        const xs = listRequests(app, { projectId: str(p.flags.project), customerId: str(p.flags.customer), open: p.flags.all !== true });
        show({ requests: xs }, xs.length === 0 ? "요청이 없다" : xs.map((x) => `${x.workItemId}  [${x.priority}·${x.status}] ${x.title}  응답 ${x.respond} · 해결 ${x.resolve}`).join("\n"));
        return EXIT.ok;
      }
      case "respond": {
        const r = respondWork(app, need(0, "일감 id"), actor);
        show({ item: r.item, already: r.already }, r.already ? `이미 응답했다: ${r.item.respondedAt ?? "?"}` : `응답을 기록했다: ${r.item.respondedAt ?? "?"}`);
        return EXIT.ok;
      }
      case "time add": {
        const by = flag("by", "누구의 공수인지 — 사람 이름");
        const person = personByName(app, by);
        if (person === null) throw new OrbitError("NOT_FOUND", `그런 사람이 없다: ${by} — orbit person add`);
        const e = addTimeEntry(app, { projectId: flag("project", "프로젝트 id"), personId: person.id, minutes: need(1, "공수(분)"), date: str(p.flags.date), workItemId: str(p.flags.work), note: str(p.flags.note) }, actor);
        show({ entry: e }, `적었다(미확정): ${e.id} ${e.date} ${e.personName} ${fmtMinutes(e.minutes)} — 확정은 orbit sm time confirm 으로 카드를 받아 웹에서`);
        return EXIT.ok;
      }
      case "time list": {
        const month = monthRange(str(p.flags.month) ?? app.now().toISOString().slice(0, 7)).month;
        const projectId = str(p.flags.project);
        const xs = listTimeEntries(app, { projectId, month });
        const s = timeSummary(app, { month, projectIds: projectId === undefined ? undefined : [projectId] });
        show(
          { month, entries: xs, summary: s },
          [
            `${month} 확정 ${fmtMinutes(s.confirmedMinutes)} (${s.mm} M/M, 1 M/M = ${s.mmHours}시간) · 미확정(추정) ${fmtMinutes(s.claimedMinutes)} ${s.claimedCount}건`,
            ...xs.map((e) => `  ${e.id}  ${e.date}  ${e.personName}  ${fmtMinutes(e.minutes)}  [${e.status === "confirmed" ? "확정" : "미확정"}]${e.corrects === null ? "" : ` 정정(${e.corrects})`}`),
          ].join("\n"),
        );
        return EXIT.ok;
      }
      case "time confirm": {
        const a = requestTimeConfirm(app, { projectId: flag("project", "프로젝트 id"), month: flag("month", "YYYY-MM") }, actor);
        show({ approval: a }, `카드를 냈다: ${a.id} — ${a.title}\n  답·적용은 웹 화면의 승인 카드(#/approvals/${a.id})에서 하세요. 적용해야 확정됩니다.`);
        return EXIT.ok;
      }
      case "report": {
        const r = monthlyReport(app, { customerId: flag("customer", "고객사 id"), month: flag("month", "YYYY-MM") });
        const format = str(p.flags.format) ?? "md";
        if (format !== "md" && format !== "html" && format !== "json") throw new UsageError("--format 은 md·html·json");
        const body = format === "json" ? `${JSON.stringify(r, null, 2)}\n` : reportFile(r, format).body;
        const out = str(p.flags.out);
        if (out === undefined) io.out(body);
        else {
          writeFileSync(resolve(io.cwd, out), body, "utf8");
          io.out(`보고서를 썼다: ${resolve(io.cwd, out)}\n`);
        }
        return EXIT.ok;
      }
    }
    throw new UsageError(`모르는 명령: sm ${sub} ${action}`.trim());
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

registerCommand("sm", { usage: USAGE, run: smMain });
