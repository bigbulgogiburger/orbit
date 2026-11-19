// 사람이 읽는 참고 자료. 카드·판정·효력 계산에서는 이 읽기를 부르지 않는다.
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { invocation } from "../runner/git.ts";
import { runArgv } from "../runner/proc.ts";
import { findApproved, readConfig } from "../runner/repos.ts";
import { repoOf, safeRev } from "./gitcards.ts";

export type ChangedFile = { path: string; added: number; deleted: number; kind: "added" | "deleted" | "modified"; binary: boolean };
export type Changes = { files: ChangedFile[]; totals: { files: number; added: number; deleted: number }; truncated: boolean };
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];

export function changesRange(app: App, project: string, root: string, head: unknown, base: unknown) {
  const repo = repoOf(app, project, root);
  if (!findApproved(readConfig(app.home), root, repo.path)) throw new OrbitError("FORBIDDEN", "승인된 저장소에서만 변경을 읽어요");
  const h = safeRev(head), b = safeRev(base);
  if (!h || !b || !OID.test(h) || !OID.test(b)) throw new OrbitError("BAD_INPUT", "변경 범위는 두 커밋의 전체 id 로 정해 주세요");
  return { path: repo.path, head: h, base: b };
}

async function diff(path: string, args: string[]): Promise<string> {
  const call = invocation(args, { configs: ["diff.submodule=short", "core.quotePath=true"] });
  // 기존 셸 없는 비동기 실행기 + git 공용 격리 인자. 원문 오류(절대 경로 포함 가능)는 내보내지 않는다.
  const r = await runArgv("git", call.full, { cwd: path, env: call.env as Record<string, string>, timeoutSec: 15, maxBytes: 16 * 1024 * 1024 });
  if (!r.started || r.exitCode !== 0 || r.timedOut || r.truncated || r.note) throw new OrbitError("UNAVAILABLE", "바뀐 파일을 읽지 못했어요 - 다시 읽어 주세요");
  return r.stdout;
}

/** --raw 와 --numstat 을 한 번에 읽어 종류와 줄 수를 얻는다. -z 경로를 줄·탭으로 쪼개지 않는다. */
export function parseChanges(text: string): ChangedFile[] {
  const parts = text.split("\0");
  const kinds = new Map<string, ChangedFile["kind"]>();
  const files: ChangedFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.startsWith(":")) {
      const status = p.split(" ").at(-1);
      const path = parts[++i];
      if (!path || !["A", "D", "M", "T"].includes(status ?? "")) throw new OrbitError("UNAVAILABLE", "바뀐 파일 목록을 해석하지 못했어요");
      kinds.set(path, status === "A" ? "added" : status === "D" ? "deleted" : "modified");
    } else if (p !== "") {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(p);
      if (!match || !kinds.has(match[3]!)) throw new OrbitError("UNAVAILABLE", "바뀐 파일 목록을 해석하지 못했어요");
      files.push({ path: match[3]!, added: match[1] === "-" ? 0 : Number(match[1]), deleted: match[2] === "-" ? 0 : Number(match[2]), binary: match[1] === "-", kind: kinds.get(match[3]!)! });
    }
  }
  if (files.length !== kinds.size) throw new OrbitError("UNAVAILABLE", "바뀐 파일 목록을 모두 읽지 못했어요");
  return files;
}

export async function readChanges(range: ReturnType<typeof changesRange>): Promise<Changes> {
  const all = parseChanges(await diff(range.path, [...DIFF, "--raw", "--numstat", "-z", range.base, range.head, "--"]));
  const files: ChangedFile[] = [];
  let bytes = 0;
  for (const f of all) {
    bytes += Buffer.byteLength(JSON.stringify(f));
    if (files.length >= 200 || bytes > 250 * 1024) break;
    files.push(f);
  }
  return { files, totals: { files: all.length, added: all.reduce((n, f) => n + f.added, 0), deleted: all.reduce((n, f) => n + f.deleted, 0) }, truncated: files.length !== all.length };
}
