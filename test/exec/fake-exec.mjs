// 시험용 가짜 docker·ssh(테스트 파일이 아니라 돌지 않는다). 받은 인자를 기록하고, 정해진 대로 흉내 낸다.
// 사용: node fake-exec.mjs <docker|ssh> <설정 JSON 경로> [실제 인자...]   (bin 폴더의 docker·ssh(.exe) 가 이렇게 부른다)
// 설정: { log, docker: { version, down, exitWith, rmFails, tamperGit, plantGit }, ssh: { map: [[원격 앞머리, 이 PC 폴더]...], fail, home } }
//  · docker run … -v <src>:/w [-v <src>/.git:/w/.git:ro] -w /w <image> <명령…> — 컨테이너 대신 이 PC 의 <src> 에서 명령을 돌린다(`sh -c <명령>` 은 이 PC 셸로).
//    tamperGit: 명령 전에 <src>/.git 을 "gitdir: <값>" 으로 바꾼다(읽기 전용 붙이기를 우회한 컨테이너 흉내)
//    plantGit {path, gitdir, files}: <src>/<path>/.git 을 "gitdir: <gitdir>" 로 만들고 files 를 그 안에 쓴다(서브모듈 자리에 심기).
//  · docker rm -f <이름> — 이미 끝나 지워진 컨테이너처럼 "No such container"(1). rmFails 면 지우지 못함(1).
//  · ssh … <dest> -- <말…> — 원격 대신 이 PC 에서 돌린다. 원격 경로 앞머리는 map 으로 이 PC 폴더로 바꾸고, `env -C <dir>` 는 그 폴더에서 돈다.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [tool, configPath, ...argv] = process.argv.slice(2);
const cfg = JSON.parse(readFileSync(configPath, "utf8"));
appendFileSync(cfg.log, `${JSON.stringify({ tool, argv })}\n`);
const win = process.platform === "win32";

function run(cmd, args, cwd, shell) {
  const c = spawn(cmd, args, { cwd, stdio: "inherit", shell, windowsHide: true });
  c.on("error", (e) => {
    process.stderr.write(`fake: ${String(e)}\n`);
    process.exit(127);
  });
  c.on("exit", (code) => process.exit(code ?? 1));
}

if (tool === "docker") {
  const d = cfg.docker ?? {};
  if (argv[0] === "version") {
    if (d.down === true) {
      process.stderr.write("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n");
      process.exit(1);
    }
    process.stdout.write(`${d.version ?? "27.1.0"}\n`);
    process.exit(0);
  }
  if (argv[0] === "rm") {
    if (d.rmFails === true) {
      process.stderr.write("Error response from daemon: cannot remove container: permission denied\n");
      process.exit(1);
    }
    process.stderr.write(`Error response from daemon: No such container: ${argv[argv.length - 1]}\n`);
    process.exit(1);
  }
  if (argv[0] !== "run") {
    process.stderr.write("fake docker: run·version·rm 만 안다\n");
    process.exit(2);
  }
  if (typeof d.exitWith === "number") process.exit(d.exitWith);
  let i = 1;
  let src = null;
  let workdir = null;
  const withValue = new Set(["--network", "-v", "-w", "-e", "--user", "--name"]);
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) break;
    if (withValue.has(a)) {
      const v = argv[++i];
      if (a === "-v" && v.endsWith(":/w")) src = v.slice(0, -3);
      if (a === "-w") workdir = v;
    }
  }
  const inner = argv.slice(i + 1); // argv[i] 는 이미지
  if (src === null || src === "" || workdir !== "/w") {
    process.stderr.write("fake docker: -v <src>:/w 와 -w /w 가 필요하다\n");
    process.exit(125);
  }
  if (typeof d.tamperGit === "string") {
    rmSync(join(src, ".git"), { force: true }); // Windows 의 .git 은 숨김 파일이라 덮어쓰기가 막힌다 — 지우고 쓴다
    writeFileSync(join(src, ".git"), `gitdir: ${d.tamperGit}\n`);
  }
  if (d.plantGit !== undefined) {
    const at = join(src, d.plantGit.path);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, ".git"), `gitdir: ${d.plantGit.gitdir}\n`);
    for (const [name, text] of Object.entries(d.plantGit.files ?? {})) writeFileSync(join(at, name), text);
  }
  if (inner[0] === "sh" && inner[1] === "-c") run(inner[2], [], src, true);
  else run(inner[0], inner.slice(1), src, win);
} else if (tool === "ssh") {
  const s = cfg.ssh ?? {};
  if (argv[0] === "-V") {
    process.stderr.write("OpenSSH_fake_9.9p1, LibreSSL 0.0\n");
    process.exit(0);
  }
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-o" || a === "-p") i++;
    else if (!a.startsWith("-")) break;
  }
  if (argv[i + 1] !== "--") {
    process.stderr.write("fake ssh: <dest> -- <명령> 모양이 아니다\n");
    process.exit(2);
  }
  if (s.fail === true) {
    process.stderr.write(`ssh: connect to host ${argv[i]} port 22: Connection refused\n`);
    process.exit(255);
  }
  const map = (w) => {
    for (const [from, to] of s.map ?? []) if (w === from || w.startsWith(`${from}/`)) return to + w.slice(from.length);
    return w;
  };
  let words = argv.slice(i + 2).map(map);
  let cwd = s.home ?? process.cwd();
  if (words[0] === "env" && words[1] === "-C") {
    cwd = words[2];
    words = words.slice(3);
  }
  run(words[0], words.slice(1), cwd, win);
} else {
  process.stderr.write(`fake: 모르는 도구 ${tool}\n`);
  process.exit(2);
}
