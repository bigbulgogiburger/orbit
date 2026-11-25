// orbit change - 바깥 변경(GitHub PR · GitLab MR)을 받아 이 PC 의 git 객체에 묶고, 호스트 보고를 출처별로 본다(ORB-5). 웹과 같은 함수·같은 규칙.
// 받기·다시 읽기는 호스트에 읽기만 묻는다 - 알림·검사·리뷰·카드를 하나도 시작하지 않고, git 으로 받아 오지도 않는다(받을 명령은 글자로만 보인다).
// 종료 코드: 0 끝남 · 1 규칙상 못 함 · 2 없는 대상·틀린 값·도구 없음 · 64 사용법.
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { App } from "../core/app.ts";
import { DB_FILE } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import type { HeadRef } from "../core/hooks.ts";
import { openApp } from "../daemon/daemon.ts";
import { type HostChange, getHostChange, importHostChange, listHostChanges, refreshHostChange, removeHostChange } from "../tracker/hostchange.ts";
import { externalGate } from "../web/gitcards.ts";
import { hostGaps } from "../web/provenance.ts";
import { EXIT, type Io, UsageError, missingArgument, oneLine, parseArgs, short, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit change add <트래커 id> <번호|주소> [--json]   바깥 변경을 받아요. GitHub PR 이나 GitLab MR 중 그 트래커 저장소의 것만 받아요. 호스트에는 읽기만 물어요
  orbit change list [--tracker id] [--project id] [--json]
  orbit change show <바깥 변경 id> [--json]          묶인 범위와 호스트 보고, 빠졌을 수 있는 것을 봐요
  orbit change refresh <바깥 변경 id> [--json]       다시 읽어요. 사람이 칠 때만 돼요
  orbit change remove <바깥 변경 id>                 이 PC 기록만 지워요`;

const RESULT_MARK: Record<string, string> = { passed: "✓ 성공", failed: "✕ 실패", "not-run": "- 안 돎", unknown: "? 모름" };
const STATE_TEXT: Record<HostChange["state"], string> = { open: "열림", closed: "닫힘", merged: "머지됨", unknown: "상태 모름" };

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

const line = (hc: HostChange): string =>
  `${hc.id}  ${hc.display}  ${STATE_TEXT[hc.state]}  ${oneLine(hc.title, 80)}  ` +
  (hc.status !== "ok" ? `✕ 못 읽음: ${oneLine(hc.message, 120)}` : hc.bound === null ? "이 PC 에 안 묶임" : `범위 ${short(hc.bound.base)}..${short(hc.head ?? "")}`) +
  `  호스트 보고 ${hc.evidence.length}개${hc.headMoved ? "  ⚠ 지난번 뒤 head 가 바뀜" : ""}`;

function detail(hc: HostChange): string {
  const out = [`${hc.display} - ${oneLine(hc.title, 160)} (${STATE_TEXT[hc.state]}${hc.crossRepo === true ? " · 다른 저장소(fork)에서 옴" : ""})`];
  if (hc.url !== null) out.push(`  주소: ${hc.url}`);
  out.push(`  head ${hc.head === null ? "모름" : short(hc.head)}${hc.baseRef === null ? "" : ` · base branch ${hc.baseRef}`}${hc.headMoved ? " · ⚠ 지난번 읽은 뒤 head 가 바뀜" : ""}`);
  out.push(
    hc.bound === null
      ? `  이 PC: 안 묶임 - ${oneLine(hc.unbound ?? "", 200)}`
      : `  이 PC: ${hc.bound.repoName} 범위 ${short(hc.bound.base)}..${short(hc.head ?? "")} · tree ${short(hc.bound.headTree)}${hc.bound.baseFrom === "local" ? " · ⚠ base 는 이 PC branch 로 구함(호스트 범위와 다를 수 있음)" : ""}`,
  );
  if (hc.fetchHint !== null) out.push(`  직접 받으려면(Orbit 은 받아 오지 않는다): ${hc.fetchHint}`);
  out.push("  호스트 보고는 읽어 오기만 했어요. 승인이 아니에요:");
  if (hc.evidence.length === 0) out.push("    (없음)");
  for (const r of hc.evidence) out.push(`    ${RESULT_MARK[r.result] ?? r.result}  ${oneLine(r.scope[0] ?? "?", 80)}  [${r.adapter === undefined || r.adapter === null ? "?" : `${r.adapter.host} ${r.adapter.tool}`}]`);
  out.push("  빠졌을 수 있는 것:");
  for (const g of hostGaps(hc)) out.push(`    · ${oneLine(g, 240)}`);
  out.push(`  마지막 읽음 ${hc.fetchedAt}${hc.status === "ok" ? "" : ` - ✕ ${oneLine(hc.message, 200)}`}`);
  return out.join("\n");
}

/**
 * CLI 검사(orbit check run)의 바깥 코드 문 - 이 설정 폴더에 Orbit 기록(DB)이 있으면 사람이 받은 바깥 변경을 보고, 그 head 면 --trust-external <그 커밋> 이
 * 있어야 돈다(웹의 확인 창과 같은 문 - 커밋이 다르면 돌지 않는다). 기록이 없으면(검사 러너만 쓰는 PC) 받은 바깥 변경도 없다 - 새 기록을 만들지 않는다.
 */
export function cliExternalFence(home: string, env: NodeJS.ProcessEnv, trust: string | null): { app?: App; admit?: (h: HeadRef) => Promise<{ code: "EXTERNAL_HEAD"; message: string } | null>; close: () => void } {
  if (!existsSync(join(home, DB_FILE))) return { close: () => {} };
  const app = openApp(home, env);
  return { app, admit: externalGate(app, actorOf(), trust, "cli"), close: () => app.db.close() };
}

async function changeMain(sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  if (sub === undefined || !["add", "list", "show", "refresh", "remove"].includes(sub)) throw new UsageError(`모르는 명령: change ${sub ?? ""}`.trim());
  const p = parseArgs(rest, { values: ["tracker", "project"], bools: ["json"], maxPos: sub === "add" ? 2 : 1 });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  const need = (i: number, what: string): string => {
    const v = p.pos[i];
    if (v === undefined) throw missingArgument(what);
    return v;
  };
  const actor = actorOf();
  const app = openApp(home, io.env);
  try {
    switch (sub) {
      case "add": {
        const hc = await importHostChange(app, need(0, "트래커 id"), need(1, "PR·MR 번호나 주소"), actor);
        show({ change: hc, gaps: hostGaps(hc) }, `받았다(읽기만): ${line(hc)}\n${detail(hc)}`);
        return EXIT.ok;
      }
      case "list": {
        const xs = listHostChanges(app, { trackerId: str(p.flags.tracker), projectId: str(p.flags.project) });
        show({ changes: xs }, xs.length === 0 ? "받은 바깥 변경이 없다 - orbit change add <트래커 id> <번호>" : xs.map(line).join("\n"));
        return EXIT.ok;
      }
      case "show": {
        const hc = getHostChange(app, need(0, "바깥 변경 id"));
        show({ change: hc, gaps: hostGaps(hc) }, detail(hc));
        return EXIT.ok;
      }
      case "refresh": {
        const hc = await refreshHostChange(app, need(0, "바깥 변경 id"), actor);
        show({ change: hc, gaps: hostGaps(hc) }, `다시 읽었다: ${line(hc)}\n${detail(hc)}`);
        return hc.status === "ok" ? EXIT.ok : EXIT.refused;
      }
      case "remove": {
        removeHostChange(app, need(0, "바깥 변경 id"), actor);
        show({ ok: true }, "이 PC 의 기록만 지웠어요. 호스트는 그대로예요");
        return EXIT.ok;
      }
    }
    throw new UsageError(`모르는 명령: change ${sub}`);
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

registerCommand("change", { usage: USAGE, run: changeMain });
