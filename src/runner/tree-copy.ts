// 확정 commit 의 tree 를 임시 폴더에 푸는 읽기 전용 사본(ORB-198 - 일감 대화의 코드 읽기).
// 검사 러너·위임은 `git worktree add` 로 푼다 - 그 길은 원본 저장소의 `.git/worktrees` 에 쓴다. 대화는 원본 `.git`·설정을 한 글자도 바꾸지 않아야 하므로
// 같은 git 호출 규칙(invocation: 허용 목록 환경·fsmonitor 끔·replace refs 무시)으로 읽기만 하는 두 명령(ls-tree·cat-file --batch)을 쓴다.
// 필터(smudge·LFS·autocrlf)를 돌리지 않는다 - 커밋된 바이트 그대로. 바깥 프로그램(tar 등)을 쓰지 않는다.
// 풀지 않는 것: 심볼릭 링크(120000)·하위 모듈(160000)·Windows 에서 위험한 경로(`..`·`.git` 별칭·예약 이름·`:`·끝 점/공백·대소문자 충돌).
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { workSignal } from "../core/drain.ts";
import { invocation, sha256, tryGitAsync } from "./git.ts";

const READ_TIMEOUT_MS = 60_000;
export const TREE_COPY_LIMITS = { maxFiles: 3000, maxBytes: 30 * 1024 * 1024 } as const;
export type TreeCopyLimits = { maxFiles: number; maxBytes: number };
export type TreeCopy = { ok: true; files: number; bytes: number; skipped: number; digest: string } | { ok: false; reason: string };

type Entry = { path: string; oid: string; size: number };

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)(\..*)?$/i;
const BAD_CHARS = /[\u0000-\u001f<>:"|?*\\]/;

/** 사본에 풀어도 되는 경로인가 - 칸마다 본다. */
export function safeTreePath(p: string): boolean {
  if (p === "" || p.startsWith("/") || p.includes("�")) return false;
  return p.split("/").every((seg) =>
    seg !== "" && seg !== "." && seg !== ".." && !BAD_CHARS.test(seg) && !/[. ]$/.test(seg) && !RESERVED.test(seg)
    && seg.toLowerCase() !== ".git" && !/~\d/.test(seg));
}

/** commit 의 파일 목록(일반 파일만) - 크기는 ls-tree 가 알려 준 값. */
async function listFiles(repo: string, commit: string): Promise<{ entries: Entry[]; skipped: number } | null> {
  const r = await tryGitAsync(repo, ["ls-tree", "-r", "-z", "--long", "--full-tree", commit]);
  if (r.status !== 0) return null;
  const entries: Entry[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const rec of r.stdout.split("\0")) {
    if (rec === "") continue;
    const m = /^(\d{6}) (\w+) ([0-9a-f]{40}(?:[0-9a-f]{24})?) +(-|\d+)\t([\s\S]+)$/.exec(rec);
    if (m === null) return null;
    const [, mode, type, oid, size, path] = m as unknown as [string, string, string, string, string, string];
    const key = path.toLowerCase();
    if (type !== "blob" || (mode !== "100644" && mode !== "100755") || !safeTreePath(path) || seen.has(key)) { skipped++; continue; }
    seen.add(key);
    entries.push({ path, oid, size: Number(size) });
  }
  return { entries, skipped };
}

/** 여러 blob 을 한 번의 `git cat-file --batch` 로 바이트 그대로 읽는다. 상한을 넘으면 끊고 null. */
function readBlobs(repo: string, oids: string[], maxBytes: number): Promise<Map<string, Buffer> | null> {
  return new Promise((resolve) => {
    const signal = workSignal();
    if (signal?.aborted) return resolve(null);
    const { full, env } = invocation(["cat-file", "--batch"]);
    const child = spawn("git", full, { cwd: repo, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let total = 0;
    let over = false;
    const limit = maxBytes + oids.length * 200 + 1024;
    // 종료 신호·시간 상한 - 멈춘 git 이 대화 점유를 붙잡지 않게 끊고 "못 읽음"으로 끝낸다(도구 0개로 계속).
    const stop = () => { over = true; child.kill(); };
    const timer = setTimeout(stop, READ_TIMEOUT_MS);
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (b: Buffer) => {
      total += b.length;
      if (total > limit) { stop(); return; }
      chunks.push(b);
    });
    child.on("error", () => { clearTimeout(timer); resolve(null); });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (over || code !== 0) return resolve(null);
      const buf = Buffer.concat(chunks);
      const out = new Map<string, Buffer>();
      let at = 0;
      for (const oid of oids) {
        const nl = buf.indexOf(0x0a, at);
        if (nl < 0) return resolve(null);
        const head = /^([0-9a-f]+) blob (\d+)$/.exec(buf.subarray(at, nl).toString("latin1"));
        if (head === null || head[1] !== oid) return resolve(null);
        const n = Number(head[2]);
        out.set(oid, buf.subarray(nl + 1, nl + 1 + n));
        at = nl + 1 + n + 1;
      }
      resolve(out);
    });
    child.stdin.on("error", () => { /* 끊긴 뒤 쓰기 - close 에서 판정 */ });
    child.stdin.end(oids.join("\n") + "\n");
  });
}

const digestOf = (files: [string, string][]): string => sha256(files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([p, h]) => `${p}\0${h}`).join("\n"));

/**
 * repo 의 commit tree 를 dest(비어 있는 새 폴더)에 푼다. 파일 수·크기 상한은 풀기 **전에** ls-tree 크기로 판정한다.
 * 실패·상한 초과는 { ok:false, reason } - 부르는 쪽이 "코드를 읽지 않고" 진행한다. 원본 저장소에는 아무것도 쓰지 않는다.
 */
export async function copyTree(repo: string, commit: string, dest: string, limits: TreeCopyLimits = TREE_COPY_LIMITS): Promise<TreeCopy> {
  const listed = await listFiles(repo, commit);
  if (listed === null) return { ok: false, reason: "저장소 파일 목록을 읽지 못했어요" };
  const { entries, skipped } = listed;
  if (entries.length > limits.maxFiles) return { ok: false, reason: `파일이 ${entries.length}개라 상한(${limits.maxFiles}개)을 넘어요` };
  const bytes = entries.reduce((n, e) => n + e.size, 0);
  if (bytes > limits.maxBytes) return { ok: false, reason: `파일 크기 합이 상한(${Math.round(limits.maxBytes / 1024 / 1024)}MB)을 넘어요` };
  const blobs = await readBlobs(repo, [...new Set(entries.map((e) => e.oid))], limits.maxBytes);
  if (blobs === null) return { ok: false, reason: "저장소 파일을 읽지 못했어요" };
  const hashed: [string, string][] = [];
  try {
    for (const e of entries) {
      const data = blobs.get(e.oid) as Buffer;
      const abs = join(dest, ...e.path.split("/"));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, data, { flag: "wx" });
      hashed.push([e.path, sha256(data)]);
    }
  } catch {
    return { ok: false, reason: "사본 폴더에 파일을 풀지 못했어요" };
  }
  return { ok: true, files: entries.length, bytes, skipped, digest: digestOf(hashed) };
}

/** 사본 폴더의 지금 모양(파일 경로·내용) - copyTree 의 digest 와 같은 방식. 파일이 아닌 항목(링크 등)은 그 자체로 다른 값이 된다. */
export async function treeCopyDigest(dir: string): Promise<string> {
  const out: [string, string][] = [];
  const walk = async (abs: string, rel: string): Promise<void> => {
    for (const d of await readdir(abs, { withFileTypes: true })) {
      const r = rel === "" ? d.name : `${rel}/${d.name}`;
      if (d.isDirectory()) await walk(join(abs, d.name), r);
      else if (d.isFile()) out.push([r, sha256(await readFile(join(abs, d.name)))]);
      else out.push([r, "not-a-file"]);
    }
  };
  await walk(dir, "");
  return digestOf(out);
}
