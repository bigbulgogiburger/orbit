// 저장소 붙이기 창의 폴더 찾기(ORB-217) — 이 PC 의 폴더를 한 층만 읽어 준다.
// 비동기 fs 만 쓰고(핸들러 안 무거운 동기 훑기 금지), 하위 폴더는 `.git` 이 있는지만 본다. 경로는 어디에도 기록하지 않는다.
import { access, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, win32 } from "node:path";
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";

export const FOLDER_LIMIT = 300;
export type FolderEntry = { name: string; path: string; repo: boolean };
export type FolderList = {
  platform: NodeJS.Platform;
  home: string;
  path: string;
  parent: string | null;
  isRepo: boolean;
  roots: string[];
  entries: FolderEntry[];
  truncated: boolean;
};

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/** 이 PC 사용자의 홈 폴더 — app.env 를 따라야 시험이 실제 홈을 읽지 않는다. */
export function homeOf(app: App, platform: NodeJS.Platform = process.platform): string {
  const v = platform === "win32" ? app.env.USERPROFILE : app.env.HOME;
  return typeof v === "string" && v !== "" ? v : homedir();
}

async function drives(): Promise<string[]> {
  const letters = Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`);
  const ok = await Promise.all(letters.map(exists));
  return letters.filter((_, i) => ok[i]);
}

export async function listFolders(app: App, input: { path?: unknown; hidden?: boolean }, platform: NodeJS.Platform = process.platform): Promise<FolderList> {
  const home = homeOf(app, platform);
  const raw = input.path === undefined || input.path === null || input.path === "" ? home : input.path;
  if (typeof raw !== "string" || raw.length > 1000 || raw.includes("\0")) throw new OrbitError("BAD_INPUT", "폴더 경로를 확인하세요");
  if (!(platform === "win32" ? win32.isAbsolute(raw) : isAbsolute(raw))) throw new OrbitError("BAD_INPUT", "폴더는 전체 경로로 주세요");
  let path: string;
  try {
    path = await realpath(raw);
    if (!(await stat(path)).isDirectory()) throw new Error("not a folder");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new OrbitError("NOT_FOUND", "그 폴더가 없어요");
    throw new OrbitError("BAD_INPUT", "그 폴더를 읽을 수 없어요");
  }
  let all: { name: string }[];
  try {
    const shown = (await readdir(path, { withFileTypes: true })).filter((d) => input.hidden === true || !d.name.startsWith("."));
    // 바로가기(심볼릭 링크·윈도우 junction)는 대상이 폴더일 때만 넣는다 — 들어가면 realpath 가 실제 경로로 바꾼다.
    const isFolder = await Promise.all(shown.map((d) => d.isDirectory() ? true : d.isSymbolicLink() ? stat(join(path, d.name)).then((s) => s.isDirectory(), () => false) : false));
    all = shown.filter((_, i) => isFolder[i]);
  } catch {
    throw new OrbitError("BAD_INPUT", "그 폴더를 읽을 수 없어요");
  }
  all.sort((a, b) => a.name.localeCompare(b.name));
  const picked = all.slice(0, FOLDER_LIMIT);
  const entries = await Promise.all(picked.map(async (d) => {
    const p = join(path, d.name);
    return { name: d.name, path: p, repo: await exists(join(p, ".git")) };
  }));
  const up = dirname(path);
  return {
    platform, home, path,
    parent: up === path ? null : up,
    isRepo: await exists(join(path, ".git")),
    roots: platform === "win32" ? await drives() : [],
    entries,
    truncated: all.length > picked.length,
  };
}
