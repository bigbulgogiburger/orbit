// 사람이 읽는 참고 자료. 카드·판정·효력 계산에서는 이 읽기를 부르지 않는다.
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { safeLog } from "../observe/transport.ts";
import { REPO_IDENTITY_TIMEOUT_SEC, invocation, rootCommitAsync, toplevelAsync } from "../runner/git.ts";
import { runArgv } from "../runner/proc.ts";
import { findApproved, readConfig } from "../runner/repos.ts";
import { repoOf, safeRev } from "./gitcards.ts";
import { maskTruncatedOutput, outputMasker, secretValues } from "../runner/secrets.ts";
import { type LineRange, blobLineMask } from "./patch-secrets.ts";

/** masked: 서버가 가린 본문 줄 수(있을 때만) - 화면이 그 파일 칸에서 이유와 전체를 보는 길을 말한다(#411). */
export type FilePatch = { text: string; binary: boolean; truncated: boolean; masked?: number };
/** hidden: 파일 이름에 비밀 값이 들어 있어 이름을 가린 것(RV1-1) - 내용도 싣지 않는다. */
export type ChangedFile = { path: string; added: number; deleted: number; kind: "added" | "deleted" | "modified"; binary: boolean; hidden?: boolean; patch?: FilePatch };
export type Changes = { files: ChangedFile[]; totals: { files: number; added: number; deleted: number }; truncated: boolean };
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--no-relative"];
const PATCH = ["--patch", "--full-index", "--unified=3"];
const GIT_TIMEOUT_SEC = 15;
const PATCH_BYTES = 200 * 1024;
const PATCH_LINES = 2000;
const unreadable = (): OrbitError => new OrbitError("UNAVAILABLE", "바뀐 파일을 읽지 못했어요 - 다시 읽어 주세요");

async function verifyRoot(top: string, head: string, root: string): Promise<void> {
  let current: string;
  try {
    current = await rootCommitAsync(top, head, REPO_IDENTITY_TIMEOUT_SEC);
  } catch {
    throw unreadable();
  }
  if (current !== root) throw new OrbitError("FORBIDDEN", "승인된 저장소에서만 변경을 읽어요");
}

export async function changesRange(app: App, project: string, root: string, head: unknown, base: unknown) {
  const repo = repoOf(app, project, root);
  if (!findApproved(readConfig(app.home), root, repo.path)) throw new OrbitError("FORBIDDEN", "승인된 저장소에서만 변경을 읽어요");
  const h = safeRev(head), b = safeRev(base);
  if (!h || !b || !OID.test(h) || !OID.test(b)) throw new OrbitError("BAD_INPUT", "변경 범위는 두 커밋의 전체 id 로 정해 주세요");
  // 등록된 경로에 지금 있는 저장소가 승인한 그 저장소인지 - 카드 읽기(readContext)와 같은 확인(RV1-2). 폴더가 다른 저장소로 바뀌었으면 읽지 않는다.
  let top: string;
  try {
    top = await toplevelAsync(repo.path, REPO_IDENTITY_TIMEOUT_SEC);
  } catch {
    throw unreadable();
  }
  await verifyRoot(top, h, root);
  if (!findApproved(readConfig(app.home), root, top)) throw new OrbitError("FORBIDDEN", "승인된 저장소에서만 변경을 읽어요");
  return { path: top, root, head: h, base: b };
}
type Range = Awaited<ReturnType<typeof changesRange>>;

/**
 * git diff 한 번. 출력 상한(16MiB)에 걸리면 목록 읽기는 실패로 던지고, partial(파일 하나의 patch)이면 읽은 앞부분과 잘림 표시를 돌려준다 -
 * 아주 큰 파일이 「다시 읽기」로 영영 실패하지 않게. 상한 자체는 그대로다.
 * boundedPatch 는 표시할 앞부분만 남기고 잘린 경계의 알려진 비밀 조각도 가린다.
 */
async function diffOut(path: string, args: string[], partial: boolean): Promise<{ text: string; truncated: boolean }> {
  const call = invocation(args, { configs: ["diff.submodule=short", "core.quotePath=true"] });
  // 기존 셸 없는 비동기 실행기 + git 공용 격리 인자. 원문 오류(절대 경로 포함 가능)는 내보내지 않는다.
  const r = await runArgv("git", call.full, { cwd: path, env: call.env as Record<string, string>, timeoutSec: GIT_TIMEOUT_SEC, maxBytes: 16 * 1024 * 1024 });
  if (!r.started || r.exitCode !== 0 || r.timedOut || r.note || (r.truncated && !partial)) throw unreadable();
  return { text: r.stdout, truncated: r.truncated };
}

async function diff(path: string, args: string[]): Promise<string> {
  return (await diffOut(path, args, false)).text;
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

/** 비밀 값 가리기로 이름이 바뀌면 가린 이름 + hidden 으로 낸다(RV1-1). */
export async function readChanges(range: Range, mask: (text: string) => string = (t) => t): Promise<Changes> {
  const all = parseChanges(await diff(range.path, [...DIFF, "--raw", "--numstat", "-z", `${range.base}^{commit}`, `${range.head}^{commit}`, "--"]));
  const files: ChangedFile[] = [];
  let bytes = 0;
  for (const raw of all) {
    const name = mask(raw.path);
    const f: ChangedFile = name === raw.path ? raw : { ...raw, path: name, hidden: true };
    bytes += Buffer.byteLength(JSON.stringify(f));
    if (files.length >= 200 || bytes > 250 * 1024) break;
    files.push(f);
  }
  return { files, totals: { files: all.length, added: all.reduce((n, f) => n + f.added, 0), deleted: all.reduce((n, f) => n + f.deleted, 0) }, truncated: files.length !== all.length };
}

function patchPrefix(text: string): string {
  let end = 0;
  let bytes = 0;
  for (let n = 0; n < PATCH_LINES && end < text.length; n++) {
    const newline = text.indexOf("\n", end);
    const next = newline === -1 ? text.length : newline + 1;
    const size = Buffer.byteLength(text.slice(end, next));
    if (bytes + size > PATCH_BYTES) break;
    bytes += size;
    end = next;
  }
  return text.slice(0, end);
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function hunkRanges(lines: readonly string[], side: 1 | 3): LineRange[] {
  const ranges: LineRange[] = [];
  for (const line of lines) {
    const hunk = HUNK.exec(line);
    if (!hunk) continue;
    const start = Number(hunk[side]);
    const count = Math.min(Number(hunk[side + 1] ?? 1), PATCH_LINES);
    if (count > 0) ranges.push({ start, end: start + count - 1 });
  }
  return ranges;
}

async function maskPatchBlocks(path: string, filename: string, section: string): Promise<string | null> {
  const firstHunk = section.indexOf("\n@@ ");
  if (firstHunk === -1) return section;
  const header = section.slice(0, firstHunk);
  const ids = /^index ([0-9a-f]+)\.\.([0-9a-f]+)(?: (\d+))?$/m.exec(header);
  if (!ids || !OID.test(ids[1]!) || !OID.test(ids[2]!)) return null;
  if (ids[3] === "160000" || /^(?:new|deleted) file mode 160000$/m.test(header)) return section;
  const lines = section.slice(firstHunk + 1).split("\n");
  const before = await blobLineMask(path, filename, ids[1]!, hunkRanges(lines, 1), GIT_TIMEOUT_SEC);
  const after = await blobLineMask(path, filename, ids[2]!, hunkRanges(lines, 3), GIT_TIMEOUT_SEC);
  if (before === null || after === null) return null;
  if (!before.stripHeadings && !after.stripHeadings) return section;

  let oldLine = 0, newLine = 0, oldLeft = 0, newLeft = 0;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!;
    const hunk = HUNK.exec(line);
    if (hunk) {
      if (oldLeft !== 0 || newLeft !== 0) return null;
      oldLine = Number(hunk[1]); oldLeft = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]); newLeft = Number(hunk[4] ?? 1);
      // A custom Git hunk heading can repeat text from outside the visible hunk.
      lines[n] = hunk[0];
      continue;
    }
    if (line === "\\ No newline at end of file" || (line === "" && n === lines.length - 1)) continue;
    const prefix = line[0] ?? " "; // Git can omit the prefix on a blank context line.
    const old = prefix === " " || prefix === "-";
    const fresh = prefix === " " || prefix === "+";
    if ((!old && !fresh) || (old && oldLeft-- <= 0) || (fresh && newLeft-- <= 0)) return null;
    const oldMask = old ? before.at(oldLine) : null;
    const newMask = fresh ? after.at(newLine) : null;
    const mask = oldMask ?? newMask;
    if (mask !== null) lines[n] = `${prefix}${mask}`;
    if (old) oldLine++;
    if (fresh) newLine++;
  }
  return `${header}\n${lines.join("\n")}`;
}

/** 가리기 전후를 줄마다 견줘 바뀐 본문 줄(@@ 뒤의 공백·+·- 줄)을 센다. 줄 수가 어긋나면(여러 줄을 한 표시로 가림) 가림 표시가 든 본문 줄을 센다. */
function maskedBodyLines(before: string, after: string, kept: string): number {
  const original = before.split("\n"), shown = kept.split("\n");
  const aligned = original.length === after.split("\n").length;
  let body = false, count = 0;
  for (const [i, line] of shown.entries()) {
    if (line.startsWith("diff --git ")) body = false;
    else if (line.startsWith("@@")) body = true;
    else if (body && /^[ +-]/.test(line) && (aligned ? line !== original[i] : line.includes("[가림"))) count++;
  }
  return count;
}

const patchSections = (raw: string): string[] => raw.split(/(?<=\n)(?=diff --git )/).filter(s => s !== "");

async function boundedPatch(path: string, filename: string, raw: string, binary: boolean, values: string[], cut = false): Promise<FilePatch | null> {
  if (binary) return { text: "", binary: true, truncated: false };
  // 보이지 않는 줄까지 관측 가리개로 훑지 않는다. 줄 사이에서 자르면 비밀 대입을 중간에서 끊지 않는다.
  // On a byte cut Git may have stopped halfway through a line.
  const complete = cut && !raw.endsWith("\n") ? raw.slice(0, raw.lastIndexOf("\n") + 1) : raw;
  const prefix = patchPrefix(complete);
  if (prefix === "" || (cut && prefix === raw && !prefix.endsWith("\n"))) return null;
  const truncated = cut || prefix !== raw;
  let masked: string;
  try {
    let inspected = "";
    for (const section of patchSections(prefix)) {
      const safe = await maskPatchBlocks(path, filename, section);
      if (safe === null) return null;
      inspected += safe;
    }
    if (inspected !== prefix) {
      // A mask spanning a newline makes it unsafe to match the two passes by line.
      const original = prefix.split("\n");
      const known = outputMasker(values)(prefix).split("\n");
      const blocks = inspected.split("\n");
      if (known.length !== original.length || blocks.length !== original.length) return null;
      for (const [i, line] of original.entries()) {
        if (blocks[i] === line || known[i] === line) continue;
        // Both masks touch this diff line. Keep just its diff marker so a
        // fragment of a known value cannot survive in the retained key prefix.
        const marker = line[0];
        if ((marker !== "+" && marker !== "-" && marker !== " ") || blocks[i]?.[0] !== marker) return null;
        blocks[i] = marker + "[가림]";
      }
      inspected = blocks.join("\n");
    }
    // 대입 구분자·키 블록 머리·AWS ID 머리가 없는 긴 평문은 값 가리기만 해도 된다.
    // safeLog 의 반환값은 제어·방향 문자를 지운 글이다 - diff 는 그 글자가 바뀐 것도 보여야 하므로(화면이 <U+…> 로 표시) 지우기 전 글을 쓴다.
    let unstripped: string | null = null;
    masked = /[=:]|-----BEGIN |AKIA|ASIA/.test(inspected) ? (safeLog(inspected, values, (t) => { unstripped = t; }), unstripped ?? "") : outputMasker(values)(inspected);
  } catch (e) {
    // 자른 경계에 개인 키 블록의 끝이 걸린 경우도 같은 규칙으로 읽지 못함이다.
    if (e instanceof OrbitError && e.code === "HOLD") return null;
    throw e;
  }
  if (truncated) masked = maskTruncatedOutput(masked, values);
  const shown = patchPrefix(masked);
  const hidden = maskedBodyLines(prefix, masked, shown);
  return { text: shown.replace(/\n$/, ""), binary: false, truncated: truncated || shown !== masked, ...(hidden > 0 ? { masked: hidden } : {}) };
}

/** 작은 변경만 전체 patch 를 한 번 읽어 파일별로 요약에 싣는다. */
export async function changesWithPatches(app: App, range: Range): Promise<Changes> {
  const values = secretValues(app.env);
  const summary = await readChanges(range, outputMasker(values));
  const small = !summary.truncated && summary.totals.files > 0 && summary.totals.files <= 5 && summary.totals.added + summary.totals.deleted <= 80;
  // 전체 patch 를 못 읽거나(상한·실패) 파일별로 나누지 못하면 이미 읽은 목록은 그대로 두고 patch 없이 돌려준다 - 화면은 파일별 펼치기 길로 읽는다.
  let raw: string | undefined;
  if (small) {
    try {
      raw = await diff(range.path, [...DIFF, ...PATCH, `${range.base}^{commit}`, `${range.head}^{commit}`, "--"]);
    } catch (e) {
      if (!(e instanceof OrbitError)) throw e;
    }
  }
  const sections = raw === undefined ? [] : patchSections(raw);
  // JSON 이스케이프까지 포함한 응답 상한. 전부 싣지 못하면 큰 변경과 같은 펼치기 길로 간다.
  let remaining = 250 * 1024 - Buffer.byteLength(JSON.stringify(summary));
  for (const [i, file] of summary.files.entries()) {
    if (sections.length !== summary.files.length) break;
    if (file.hidden) continue;
    const patch = await boundedPatch(range.path, file.path, sections[i]!, file.binary, values);
    if (patch === null) continue;
    const size = Buffer.byteLength(JSON.stringify(patch));
    if (size <= remaining) { file.patch = patch; remaining -= size; }
  }
  await verifyRoot(range.path, range.head, range.root);
  return summary;
}

export async function readFilePatch(app: App, range: Range, path: string | null): Promise<FilePatch> {
  const all = parseChanges(await diff(range.path, [...DIFF, "--raw", "--numstat", "-z", `${range.base}^{commit}`, `${range.head}^{commit}`, "--"]));
  const file = all.find(f => f.path === path);
  const values = secretValues(app.env);
  const visible = file && outputMasker(values)(file.path) === file.path ? file : undefined;
  const out = visible && !visible.binary
    ? await diffOut(range.path, ["--literal-pathspecs", ...DIFF, ...PATCH, `${range.base}^{commit}`, `${range.head}^{commit}`, "--", visible.path], true)
    : null;
  const patch = out?.text.startsWith("diff --git ") && visible ? await boundedPatch(range.path, visible.path, out.text, false, values, out.truncated) : null;
  await verifyRoot(range.path, range.head, range.root);
  if (!visible) throw new OrbitError("NOT_FOUND", "이 범위에서 바뀐 파일이 아니에요");
  if (out === null) return { text: "", binary: true, truncated: false };
  // 목록에 있는 바뀐 파일인데 diff 머리가 없으면(비 UTF-8 경로가 디코드에서 바뀌어 git 이 아무것도 못 찾는 등) 빈 성공이 아니라 못 읽음이다.
  if (!out.text.startsWith("diff --git ")) throw new OrbitError("UNAVAILABLE", "이 파일의 바뀐 줄을 읽지 못했어요 - 터미널에서 git diff 로 봐요");
  if (patch === null) throw unreadable();
  return patch;
}
