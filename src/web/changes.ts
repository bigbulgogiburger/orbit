// 사람이 읽는 참고 자료. 카드·판정·효력 계산에서는 이 읽기를 부르지 않는다.
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { invocation } from "../runner/git.ts";
import { runArgv } from "../runner/proc.ts";
import { findApproved, readConfig } from "../runner/repos.ts";
import { repoOf, safeRev } from "./gitcards.ts";
import { outputMasker, secretValues } from "../runner/secrets.ts";

export type FilePatch = { text: string; binary: boolean; truncated: boolean };
export type ChangedFile = { path: string; added: number; deleted: number; kind: "added" | "deleted" | "modified"; binary: boolean; patch?: FilePatch };
export type Changes = { files: ChangedFile[]; totals: { files: number; added: number; deleted: number }; truncated: boolean };
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--no-relative"];

export function changesRange(app: App, project: string, root: string, head: unknown, base: unknown) {
  const repo = repoOf(app, project, root);
  if (!findApproved(readConfig(app.home), root, repo.path)) throw new OrbitError("FORBIDDEN", "승인된 저장소에서만 변경을 읽어요");
  const h = safeRev(head), b = safeRev(base);
  if (!h || !b || !OID.test(h) || !OID.test(b)) throw new OrbitError("BAD_INPUT", "변경 범위는 두 커밋의 전체 id 로 정해 주세요");
  return { path: repo.path, head: h, base: b };
}

/**
 * git diff 한 번. 출력 상한(16MiB)에 걸리면 목록 읽기는 실패로 던지고, partial(파일 하나의 patch)이면 읽은 앞부분과 잘림 표시를 돌려준다 -
 * 아주 큰 파일이 「다시 읽기」로 영영 실패하지 않게. 상한 자체는 그대로다.
 * 잘린 끝에 걸친 비밀 값의 반쪽은 가리기가 못 알아볼 수 있지만, boundedPatch 가 앞 200KiB 만 남기므로 16MiB 끝은 나가지 않는다.
 */
async function diffOut(path: string, args: string[], partial: boolean): Promise<{ text: string; truncated: boolean }> {
  const call = invocation(args, { configs: ["diff.submodule=short", "core.quotePath=true"] });
  // 기존 셸 없는 비동기 실행기 + git 공용 격리 인자. 원문 오류(절대 경로 포함 가능)는 내보내지 않는다.
  const r = await runArgv("git", call.full, { cwd: path, env: call.env as Record<string, string>, timeoutSec: 15, maxBytes: 16 * 1024 * 1024 });
  if (!r.started || r.exitCode !== 0 || r.timedOut || r.note || (r.truncated && !partial)) throw new OrbitError("UNAVAILABLE", "바뀐 파일을 읽지 못했어요 - 다시 읽어 주세요");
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

export async function readChanges(range: ReturnType<typeof changesRange>): Promise<Changes> {
  const all = parseChanges(await diff(range.path, [...DIFF, "--raw", "--numstat", "-z", `${range.base}^{commit}`, `${range.head}^{commit}`, "--"]));
  const files: ChangedFile[] = [];
  let bytes = 0;
  for (const f of all) {
    bytes += Buffer.byteLength(JSON.stringify(f));
    if (files.length >= 200 || bytes > 250 * 1024) break;
    files.push(f);
  }
  return { files, totals: { files: all.length, added: all.reduce((n, f) => n + f.added, 0), deleted: all.reduce((n, f) => n + f.deleted, 0) }, truncated: files.length !== all.length };
}

function boundedPatch(raw: string, binary: boolean, mask: (text: string) => string, cut = false): FilePatch {
  if (binary) return { text: "", binary: true, truncated: false };
  const masked = mask(raw);
  const lines = masked.replace(/\n$/, "").split("\n");
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const size = Buffer.byteLength(line) + 1;
    if (kept.length >= 2000 || bytes + size > 200 * 1024) break;
    kept.push(line);
    bytes += size;
  }
  // 한 줄 자체가 상한보다 크더라도 앞부분은 보인다. 가린 뒤에만 자른다.
  if (kept.length === 0 && masked !== "") kept.push(Buffer.from(masked).subarray(0, 200 * 1024).toString("utf8"));
  return { text: kept.join("\n"), binary: false, truncated: cut || kept.length < lines.length || Buffer.byteLength(masked) > 200 * 1024 };
}

/** 작은 변경만 전체 patch 한 번을 요약에 싣는다. 합쳐 git 두 번, HTTP 한 번. */
export async function changesWithPatches(app: App, range: ReturnType<typeof changesRange>): Promise<Changes> {
  const summary = await readChanges(range);
  if (summary.truncated || summary.totals.files === 0 || summary.totals.files > 5 || summary.totals.added + summary.totals.deleted > 80) return summary;
  // 전체 patch 를 못 읽거나(상한·실패) 파일별로 나누지 못하면 이미 읽은 목록은 그대로 두고 patch 없이 돌려준다 - 화면은 파일별 펼치기 길로 읽는다.
  let raw: string;
  try {
    raw = await diff(range.path, [...DIFF, "--patch", "--unified=3", `${range.base}^{commit}`, `${range.head}^{commit}`, "--"]);
  } catch (e) {
    if (e instanceof OrbitError) return summary;
    throw e;
  }
  const sections = raw.split(/(?=^diff --git )/m).filter(s => s !== "");
  if (sections.length !== summary.files.length) return summary;
  const mask = outputMasker(secretValues(app.env));
  // JSON 이스케이프까지 포함한 응답 상한. 전부 싣지 못하면 큰 변경과 같은 펼치기 길로 간다.
  let remaining = 250 * 1024 - Buffer.byteLength(JSON.stringify(summary));
  summary.files.forEach((file, i) => {
    const patch = boundedPatch(sections[i]!, file.binary, mask);
    const size = Buffer.byteLength(JSON.stringify(patch));
    if (size <= remaining) { file.patch = patch; remaining -= size; }
  });
  return summary;
}

export async function readFilePatch(app: App, range: ReturnType<typeof changesRange>, path: string | null): Promise<FilePatch> {
  const all = parseChanges(await diff(range.path, [...DIFF, "--raw", "--numstat", "-z", `${range.base}^{commit}`, `${range.head}^{commit}`, "--"]));
  const file = all.find(f => f.path === path);
  if (!file) throw new OrbitError("NOT_FOUND", "이 범위에서 바뀐 파일이 아니에요");
  if (file.binary) return { text: "", binary: true, truncated: false };
  const out = await diffOut(range.path, ["--literal-pathspecs", ...DIFF, "--patch", "--unified=3", `${range.base}^{commit}`, `${range.head}^{commit}`, "--", file.path], true);
  // 목록에 있는 바뀐 파일인데 diff 머리가 없으면(비 UTF-8 경로가 디코드에서 바뀌어 git 이 아무것도 못 찾는 등) 빈 성공이 아니라 못 읽음이다.
  if (!out.text.startsWith("diff --git ")) throw new OrbitError("UNAVAILABLE", "이 파일의 바뀐 줄을 읽지 못했어요 - 터미널에서 git diff 로 봐요");
  return boundedPatch(out.text, false, outputMasker(secretValues(app.env)), out.truncated);
}
