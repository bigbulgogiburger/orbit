// 정책 = 검사 규칙표. head(검사 대상)가 고칠 수 없도록 base 커밋 또는 사용자 고정본에서만 읽는다.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Policy } from "../contract/types.ts";
import { atomicWrite } from "./fsx.ts";
import { blobOid, blobText, sha256 } from "./git.ts";

export const POLICY_PATH = ".orbit/policy.json";
const DEFAULT_TIMEOUT_SEC = 900;

export type PolicyCommand = { name: string; run: string; report: "tap" | "none" };
export type PolicyFile = {
  schemaVersion: 0;
  commands: PolicyCommand[];
  minRun: number;
  maxSkipped: number;
  timeoutSec: number;
  /** 사용자 폴더에서 임시 책상으로 연결(junction)해 올 폴더 이름. 폴더 한 단계만. */
  borrow: string[];
};

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyError";
  }
}

const bad = (msg: string): never => {
  throw new PolicyError(msg);
};

function asObject(v: unknown, where: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) bad(`${where}: 객체여야 한다`);
  return v as Record<string, unknown>;
}

function noUnknownKeys(o: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(`${where}: 모르는 키 '${k}'`);
}

function int(v: unknown, where: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) bad(`${where}: ${min}~${max} 정수여야 한다`);
  return v as number;
}

const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const BORROW_RE = /^[A-Za-z0-9._-]{1,100}$/;

export function parsePolicy(text: string): PolicyFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return bad("정책 파일이 JSON 이 아니다");
  }
  const o = asObject(raw, "정책");
  noUnknownKeys(o, ["schemaVersion", "commands", "minRun", "maxSkipped", "timeoutSec", "borrow"], "정책");
  if (o.schemaVersion !== 0) bad("정책.schemaVersion: 0 이어야 한다");

  if (!Array.isArray(o.commands) || o.commands.length < 1 || o.commands.length > 8) bad("정책.commands: 1~8개 배열이어야 한다");
  const commands: PolicyCommand[] = (o.commands as unknown[]).map((c, i) => {
    const where = `정책.commands[${i}]`;
    const co = asObject(c, where);
    noUnknownKeys(co, ["name", "run", "report"], where);
    if (typeof co.name !== "string" || !NAME_RE.test(co.name)) bad(`${where}.name: 소문자·숫자·-, 32자 이하여야 한다`);
    if (typeof co.run !== "string" || co.run.trim() === "" || co.run.length > 500 || /[\r\n\0]/.test(co.run)) {
      bad(`${where}.run: 한 줄짜리 명령(500자 이하)이어야 한다`);
    }
    if (co.report !== "tap" && co.report !== "none") bad(`${where}.report: "tap" 또는 "none" 이어야 한다`);
    return { name: co.name as string, run: co.run as string, report: co.report as "tap" | "none" };
  });
  const names = commands.map((c) => c.name);
  if (new Set(names).size !== names.length) bad("정책.commands: 이름이 겹친다");
  if (commands.filter((c) => c.report === "tap").length !== 1) bad('정책.commands: report 가 "tap" 인 명령이 정확히 1개여야 한다');

  const minRun = int(o.minRun, "정책.minRun", 1, 1_000_000);
  const maxSkipped = int(o.maxSkipped, "정책.maxSkipped", 0, 1_000_000);
  const timeoutSec = o.timeoutSec === undefined ? DEFAULT_TIMEOUT_SEC : int(o.timeoutSec, "정책.timeoutSec", 1, 3600);

  let borrow: string[] = [];
  if (o.borrow !== undefined) {
    if (!Array.isArray(o.borrow) || o.borrow.length > 8) bad("정책.borrow: 8개 이하 배열이어야 한다");
    borrow = (o.borrow as unknown[]).map((b, i) => {
      if (typeof b !== "string" || !BORROW_RE.test(b) || b === "." || b === ".." || b.toLowerCase() === ".git") {
        bad(`정책.borrow[${i}]: 폴더 이름 한 단계여야 한다(경로·'..'·.git 불가)`);
      }
      return b as string;
    });
    if (new Set(borrow).size !== borrow.length) bad("정책.borrow: 이름이 겹친다");
  }
  return { schemaVersion: 0, commands, minRun, maxSkipped, timeoutSec, borrow };
}

export type ResolvedPolicy = { file: PolicyFile; contract: Policy };
export type PolicyResolution =
  | { ok: true; value: ResolvedPolicy }
  | { ok: false; code: "NO_POLICY" | "BAD_POLICY" | "NO_BASE"; message: string };

export type PolicyContext = { repoDir: string; home: string; rootCommit: string; baseCommit: string };

export const pinPath = (home: string, rootCommit: string): string => join(home, "pins", `${rootCommit}.json`);

function toContract(file: PolicyFile, fingerprint: string, source: "protected-base" | "user-pinned"): ResolvedPolicy {
  return { file, contract: { fingerprint, source, protection: "tool-path", minRun: file.minRun, maxSkipped: file.maxSkipped } };
}

/** 사용자 고정본 > base 커밋의 `.orbit/policy.json`. 둘 다 없으면 NO_POLICY. 읽은 쪽이 틀렸으면 다른 쪽으로 넘어가지 않고 BAD_POLICY(닫힌 채로 실패). */
export function resolvePolicy(ctx: PolicyContext): PolicyResolution {
  const pin = pinPath(ctx.home, ctx.rootCommit);
  if (existsSync(pin)) {
    const bytes = readFileSync(pin);
    try {
      return { ok: true, value: toContract(parsePolicy(bytes.toString("utf8")), `sha256:${sha256(bytes)}`, "user-pinned") };
    } catch (e) {
      return { ok: false, code: "BAD_POLICY", message: `고정한 정책이 틀렸다: ${(e as Error).message}` };
    }
  }
  const oid = blobOid(ctx.repoDir, ctx.baseCommit, POLICY_PATH);
  if (oid === null) {
    return { ok: false, code: "NO_POLICY", message: `정책이 없다: base 커밋에 ${POLICY_PATH} 가 없고 고정한 정책도 없다` };
  }
  try {
    return { ok: true, value: toContract(parsePolicy(blobText(ctx.repoDir, oid)), `blob:${oid}`, "protected-base") };
  } catch (e) {
    return { ok: false, code: "BAD_POLICY", message: `base 의 정책이 틀렸다: ${(e as Error).message}` };
  }
}

/** head 가 정책 파일을 base 와 다르게 만들었나(적용되지는 않지만 알려 준다). */
export function headChangesPolicy(repoDir: string, baseCommit: string, headCommit: string): boolean {
  return blobOid(repoDir, baseCommit, POLICY_PATH) !== blobOid(repoDir, headCommit, POLICY_PATH);
}

/** 정책 파일을 검사한 뒤 내용 그대로 고정한다. 지문을 돌려준다. */
export function pinPolicy(home: string, rootCommit: string, text: string): string {
  parsePolicy(text);
  atomicWrite(pinPath(home, rootCommit), text);
  return `sha256:${sha256(Buffer.from(text, "utf8"))}`;
}
