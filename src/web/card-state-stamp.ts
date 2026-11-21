import { createHash } from "node:crypto";
import { type BigIntStats, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Policy } from "../contract/types.ts";
import { AGENTS_FILE } from "../runner/agents.ts";
import type { RepoContext } from "../runner/context.ts";
import { pinPath, policyUnchanged } from "../runner/policy.ts";

const MAX_PATHS = 128;
const MAX_BYTES = 2 * 1024 * 1024;
const statOf = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const identity = (stat: BigIntStats | undefined): string | null => stat === undefined ? null
  : `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;

/** Attention reads use the live Git context and the bytes of every mutable card input. */
export function cardStateStamp(ctx: RepoContext, home: string, policy: Policy, profile?: string): string | null {
  if (ctx.diff == null || Buffer.byteLength(ctx.diff) > MAX_BYTES || ctx.patchId === "unknown") return null;
  const { diff, ...context } = ctx;
  const hash = createHash("sha256").update(JSON.stringify([context, policy, profile])).update("\0").update(diff).update("\0");
  let remaining = MAX_BYTES;
  const observed = new Map<string, string | null>();
  const visit = (path: string, depth: number): boolean => {
    if (observed.size >= MAX_PATHS) return false;
    const stat = statOf(path);
    const tag = identity(stat);
    observed.set(path, tag);
    hash.update(JSON.stringify([path, tag]));
    if (stat === undefined) return true;
    if (stat.isDirectory() && depth > 0) {
      return readdirSync(path).sort().every(name => visit(join(path, name), depth - 1));
    }
    if (!stat.isFile() || stat.size > BigInt(remaining)) return false;
    const bytes = readFileSync(path);
    if (BigInt(bytes.length) !== stat.size) return false;
    remaining -= bytes.length;
    hash.update(bytes);
    return true;
  };

  try {
    const { store } = ctx;
    const storeRoot = statOf(store.dir);
    if (storeRoot !== undefined && !storeRoot.isDirectory()) return null;
    // Store readers also accept CLI writes, which need not produce a daemon event.
    if (!visit(store.decisions, 2) || !visit(store.receipts, 1) || !visit(store.reviews, 1)
      || !visit(join(store.dir, "resolutions"), 1) || !visit(join(store.dir, "human-reviews"), 1)
      || !visit(join(home, AGENTS_FILE), 0) || !visit(join(home, "config.json"), 0)
      || !visit(pinPath(home, ctx.repo.rootCommit), 0)) return null;
    if (identity(statOf(store.dir)) !== identity(storeRoot)) return null;
    for (const [path, tag] of observed) if (identity(statOf(path)) !== tag) return null;
    return policyUnchanged(home, ctx.repo.rootCommit, policy) ? hash.digest("hex") : null;
  } catch {
    return null;
  }
}
