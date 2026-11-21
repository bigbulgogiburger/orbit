// ORB-217 — 저장소 붙이기의 폴더 찾기: 서버가 이 PC 의 폴더를 한 층 읽어 주고(전체 owner 만), 예시 경로는 운영체제를 따른다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import type { Project } from "../../src/org/projects.ts";
import { addPerson } from "../../src/org/projects.ts";
import { FOLDER_LIMIT, homeOf, listFolders, type FolderList } from "../../src/web/folders.ts";
import { foldersUrl, latestGate, repoPathExample } from "../../ui/src/lib/folders.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

function fakeHome(): string {
  const home = mkdtempSync(join(tmpdir(), "orbit-orb217-home-"));
  mkdirSync(join(home, "alpha", ".git"), { recursive: true });
  mkdirSync(join(home, "beta"));
  mkdirSync(join(home, ".secret-stuff"));
  writeFileSync(join(home, "note.txt"), "파일은 목록에 안 나온다");
  symlinkSync(join(home, "alpha"), join(home, "linked"), process.platform === "win32" ? "junction" : "dir"); // 폴더 바로가기는 나온다
  try {
    symlinkSync(join(home, "note.txt"), join(home, "note-link")); // 파일 바로가기는 안 나온다
  } catch (e) {
    // Windows 는 개발자 모드·관리자 권한 없이 파일 바로가기를 못 만든다(EPERM, junction 은 폴더만).
    // 그때는 "파일 바로가기는 목록에 안 나온다" 확인만 빠지고 나머지 확인은 그대로 돈다 — 맥·리눅스에서는 늘 확인한다.
    if (!(process.platform === "win32" && (e as NodeJS.ErrnoException).code === "EPERM")) throw e;
  }
  return home;
}

async function world() {
  const app = memApp();
  const home = fakeHome();
  app.env = { ...app.env, HOME: home, USERPROFILE: home };
  const ws = await serve(app);
  const owner = addPerson(app, { name: "주인" }, "test");
  const alice = addPerson(app, { name: "앨리스", role: "approver" }, "test"); // 프로젝트 owner 지만 전체 owner 는 아님
  const viewer = addPerson(app, { name: "보기", role: "viewer" }, "test");
  const o = client(ws, await login(app, ws, owner.id));
  const a = client(ws, await login(app, ws, alice.id));
  const v = client(ws, await login(app, ws, viewer.id));
  const p = (await o.post("/api/projects", { name: "알파" })).json as Project;
  assert.equal((await o.put(`/api/projects/${p.id}/members/${alice.id}`, { role: "owner" })).status, 200);
  return { app, home: realpathSync(home), o, a, v };
}

test("ORB-217 owner lists the home folder one level: folders only, git repos marked, hidden folders hidden by default", async () => {
  const w = await world();
  const r = await w.o.get("/api/fs/dirs");
  assert.equal(r.status, 200);
  const l = r.json as FolderList;
  assert.equal(l.path, w.home);
  assert.equal(l.parent, dirname(w.home));
  assert.equal(l.platform, process.platform);
  assert.deepEqual(l.entries.map((e) => [e.name, e.repo]), [["alpha", true], ["beta", false], ["linked", true]]);
  assert.equal(l.entries[0]!.path, join(w.home, "alpha"));
  assert.equal(l.isRepo, false);
  assert.equal(l.truncated, false);
  const shown = (await w.o.get(foldersUrl(null, true))).json as FolderList;
  assert.deepEqual(shown.entries.map((e) => e.name), [".secret-stuff", "alpha", "beta", "linked"]);
  // 바로가기로 들어가면 실제 경로로 보여 준다.
  assert.equal(((await w.o.get(foldersUrl(join(w.home, "linked"), false))).json as FolderList).path, join(w.home, "alpha"));
});

test("ORB-217 owner walks into a folder; the repo folder itself is marked", async () => {
  const w = await world();
  const l = (await w.o.get(foldersUrl(join(w.home, "alpha"), false))).json as FolderList;
  assert.equal(l.isRepo, true);
  assert.deepEqual(l.entries, []);
});

test("ORB-217 bad paths are refused: relative 400, missing 404, a file 400", async () => {
  const w = await world();
  assert.equal((await w.o.get(foldersUrl("alpha", false))).status, 400);
  assert.equal((await w.o.get(foldersUrl(join(w.home, "없는-폴더"), false))).status, 404);
  assert.equal((await w.o.get(foldersUrl(join(w.home, "note.txt"), false))).status, 400);
});

test("ORB-217 only the global owner sees folder names - project owner and viewer get 403", async () => {
  const w = await world();
  for (const c of [w.a, w.v]) {
    const r = await c.get("/api/fs/dirs");
    assert.equal(r.status, 403);
    assert.doesNotMatch(r.text, /alpha|beta/);
  }
});

test("ORB-217 big folders are capped and say so", async () => {
  const app = memApp();
  const home = mkdtempSync(join(tmpdir(), "orbit-orb217-big-"));
  for (let i = 0; i < FOLDER_LIMIT + 5; i++) mkdirSync(join(home, `d${String(i).padStart(4, "0")}`));
  app.env = { ...app.env, HOME: home, USERPROFILE: home };
  const l = await listFolders(app, {});
  assert.equal(l.entries.length, FOLDER_LIMIT);
  assert.equal(l.truncated, true);
  assert.equal(homeOf({ ...app, env: { USERPROFILE: "C:\\Users\\me", HOME: "/x" } }, "win32"), "C:\\Users\\me");
  assert.equal(homeOf({ ...app, env: { USERPROFILE: "C:\\Users\\me", HOME: "/x" } }, "darwin"), "/x");
});

test("ORB-217 session tells the platform and the path example follows it", async () => {
  const w = await world();
  assert.equal(((await w.o.get("/api/session")).json as { platform: string }).platform, process.platform);
  assert.equal(repoPathExample("win32"), "D:\\work\\my-repo");
  assert.equal(repoPathExample("darwin"), "/Users/me/work/my-repo");
  assert.equal(repoPathExample("linux"), "/home/me/work/my-repo");
  assert.equal(repoPathExample(undefined), "/home/me/work/my-repo");
});

test("ORB-217 first setup and the top 'new' menu share one repo form with the folder picker (owner only)", () => {
  const ui = (f: string) => readFileSync(new URL(`../../ui/src/${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const dialogs = ui("components/create-dialogs.tsx");
  assert.match(dialogs, /placeholder: repoPathExample\(session\?\.platform\)/);
  assert.match(dialogs, /\.\.\.\(owner \? \{ pick: \(value: string, set: \(v: string\) => void\) => <FolderPicker value=\{value\} onPick=\{set\} \/> \} : \{\}\)/);
  assert.doesNotMatch(dialogs, /D:\\\\work\\\\my-repo/);
  assert.match(ui("components/first-setup.tsx"), /openCreate\("repo", \{ stay: "1" \}\)/);
  assert.match(ui("components/spec-form.tsx"), /f\.pick\?\.\(String\(vals\[f\.name\] \?\? ""\), \(v\) => set\(f\.name, v\)\)/);
  const picker = ui("components/folder-picker.tsx");
  assert.match(picker, /foldersUrl\(path, showHidden\)/);
  assert.match(picker, /git 저장소/);
  assert.match(picker, /숨김 폴더 보기/);
  for (const step of ["setList(next)", "setError(", "setBusy(false)"]) assert.ok(picker.includes(`if (gate.isLatest(seq)) ${step}`), step);
  assert.match(picker, /const seq = gate\.start\(\);/);
});

test("ORB-217 a late answer from an older folder request does not win over the newer one", async () => {
  // 화면의 load() 와 같은 순서: 요청마다 start(), 답이 오면 isLatest 일 때만 반영.
  const gate = latestGate();
  const shown: string[] = [];
  let release!: (v: string) => void;
  const slow = new Promise<string>((r) => { release = r; });
  const load = async (answer: Promise<string>) => { const seq = gate.start(); const v = await answer; if (gate.isLatest(seq)) shown.push(v); };
  const older = load(slow); // 홈 → 느린 답
  await load(Promise.resolve("새 폴더")); // 그 사이 다른 폴더로 이동 → 먼저 옴
  release("옛 폴더"); await older; // 옛 답이 늦게 도착
  assert.deepEqual(shown, ["새 폴더"]);
  const g = latestGate(); const a = g.start(); const b = g.start();
  assert.equal(g.isLatest(a), false);
  assert.equal(g.isLatest(b), true);
});

test("ORB-241 후속(S030·S103): 모니터링 SSH 실행 파일 자리글도 이 PC 운영체제 예시 - 맥·리눅스에 Windows 경로가 보이지 않는다", async () => {
  const { sshPathExample } = await import("../../ui/src/lib/folders.ts");
  assert.equal(sshPathExample("win32"), "C:\\Program Files\\Git\\usr\\bin\\ssh.exe");
  for (const p of ["darwin", "linux", undefined]) assert.equal(sshPathExample(p), "/usr/bin/ssh", String(p));
  const o = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(o, /input\("sshPath", "SSH 실행 파일 \(비우면 PATH 의 ssh\)",\n\s+"text", sshPathExample\(session\?\.platform\),/); // ORB-367: 뒤에 도움말 한 줄이 붙는다
  assert.doesNotMatch(o, /Program Files/, "Windows 경로가 고정 자리글로 남았다");
});
