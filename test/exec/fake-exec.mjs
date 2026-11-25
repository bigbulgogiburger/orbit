// 시험용 가짜 docker·ssh(테스트 파일이 아니라 돌지 않는다). 받은 인자를 기록하고, 정해진 대로 흉내 낸다.
// 사용: node fake-exec.mjs <docker|ssh|taskkill> <설정 JSON 경로> [실제 인자...]   (bin 폴더의 docker·ssh·taskkill(.exe) 가 이렇게 부른다)
// 설정: { log, docker: { version, down, defaultDown, exitWith, rmFails, tamperGit, plantGit, makeGit, contexts, contextDelayMs, contextListArray, sawEnv }, ssh: { map: [[원격 앞머리, 이 PC 폴더]...], fail, home, hangOn, failOn, noGit } }
//  · docker [--context <c>] … - 앞머리 --context 는 기록만 하고 벗긴다. contexts: {이름: 엔진 주소} - `context inspect <c> --format …` 이 그 주소를 답한다(없으면 실패).
//    defaultDown: default 엔진(/var/run/docker.sock)만 없다 - 다른 context 의 version 은 답한다(맥 Docker Desktop 흉내, ORB-249).
//    `context ls --format json` 은 default(unix:///var/run/docker.sock)와 contexts 를 한 줄에 하나씩(docker 28) - contextListArray 면 배열 하나(옛 판).
//  · docker run … -v <src>:/w [-v <src>/.git:/w/.git:ro] [-v <q>:/orbit-q:ro] [-e NAME…] -w /w <image> <명령…> - 컨테이너 대신 이 PC 의 <src> 에서 명령을 돌린다
//    (`sh -c <명령>` 은 이 PC 셸로). 명령 인자의 /w·/orbit-q 경로는 이 PC 폴더로 바꾼다. -e 이름의 값이 이 가짜의 환경에 있으면 컨테이너 안(자식)에도 넘긴다(docker 처럼).
//    sawEnv: 경로를 주면 -e 로 받은 이름과 값이 있었는지(값은 남기지 않음)를 그 파일에 JSON 으로 남긴다.
//    tamperGit: 명령 전에 <src>/.git 을 "gitdir: <값>" 으로 바꾼다(읽기 전용 붙이기를 우회한 컨테이너 흉내)
//    plantGit {path, gitdir, files}: <src>/<path>/.git 을 "gitdir: <gitdir>" 로 만들고 files 를 그 안에 쓴다(서브모듈 자리에 심기).
//    makeGit: 명령 전에 <src>/.GIT 폴더를 만든다(.git 이 없던 작업공간에 컨테이너가 .git 을 심는 흉내 - 대소문자 다른 이름).
//  · docker rm -f <이름> - 이미 끝나 지워진 컨테이너처럼 "No such container"(1). rmFails 면 지우지 못함(1).
//  · ssh … <dest> -- <말…> - 원격 대신 이 PC 에서 돌린다. 원격 경로 앞머리는 map 으로 이 PC 폴더로 바꾸고, `env -C <dir>` 는 그 폴더에서 돈다.
//    원격의 `mkdir -m 700 <경로>` 는 새 폴더를 만들고(이미 있으면 실패), `dd of=<경로>` 는 stdin 을 그 파일에 쓰고, `rm -f|-rf <경로…>` 는 지운다(원격 POSIX 도구 흉내). hangOn: 이 낱말이 든 원격 명령은 답하지 않는다(무응답). hangOnReadyFile 은 그 명령에 닿았을 때 남긴다.
//    hangAfter: 이 낱말이 든 원격 명령은 돌리되 끝나도 답하지 않는다(원격은 했는데 답을 못 받음, #60). hangAfterReadyFile 은 명령과 선택한 잠금이 성공한 뒤 남긴다.
//    `test -e <경로>` 는 있으면 0·없으면 1.
//    lockAfterAdd: worktree add 가 끝난 뒤 그 worktree 를 initializing 으로 잠가 둔다(만들다 죽은 git 흉내).
//    failOn: 이 낱말이 든 원격 명령은 연결 실패(255)로 끝난다.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [tool, configPath, ...argv0] = process.argv.slice(2);
const cfg = JSON.parse(readFileSync(configPath, "utf8"));
appendFileSync(cfg.log, `${JSON.stringify({ tool, argv: argv0 })}\n`);
const win = process.platform === "win32";

function run(cmd, args, cwd, shell, env = process.env, hangAfter = false, afterExit = undefined) {
  const c = spawn(cmd, args, { cwd, stdio: "inherit", shell, windowsHide: true, env });
  c.on("error", (e) => {
    process.stderr.write(`fake: ${String(e)}\n`);
    process.exit(127);
  });
  // hangAfter: 명령은 끝까지 돌렸지만 답이 돌아오지 않는 연결 흉내 - 끝난 뒤에도 이 가짜가 나가지 않는다.
  c.on("exit", (code) => {
    if (code === 0) afterExit?.();
    if (hangAfter) setTimeout(() => process.exit(code ?? 1), 600_000);
    else process.exit(code ?? 1);
  });
}

if (tool === "docker") {
  const d = cfg.docker ?? {};
  let argv = argv0;
  let context = null;
  if (argv[0] === "--context") {
    context = argv[1];
    argv = argv.slice(2);
  }
  if (argv[0] === "version") {
    if (d.down === true || (d.defaultDown === true && (context === null || context === "default")) || (context !== null && context !== "default" && !(d.contexts ?? {})[context])) {
      process.stderr.write("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n");
      process.exit(1);
    }
    process.stdout.write(`${d.version ?? "27.1.0"}\n`);
    process.exit(0);
  }
  if (argv[0] === "context" && argv[1] === "inspect") {
    // contextDelayMs: 느린 docker 흉내 - 이 가짜 프로세스만 그만큼 멈췄다가 답한다(부른 쪽이 그동안 막히는지 보려고).
    if (typeof d.contextDelayMs === "number") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, d.contextDelayMs);
    const host = (d.contexts ?? {})[argv[2]];
    if (host === undefined) {
      process.stderr.write(`context "${argv[2]}" does not exist\n`);
      process.exit(1);
    }
    process.stdout.write(`${host}\n`);
    process.exit(0);
  }
  if (argv[0] === "context" && argv[1] === "ls") {
    const rows = [{ Current: false, Description: "Current DOCKER_HOST based configuration", DockerEndpoint: "unix:///var/run/docker.sock", Error: "", Name: "default" },
      ...Object.entries(d.contexts ?? {}).map(([Name, DockerEndpoint], i) => ({ Current: i === 0, Description: "", DockerEndpoint, Error: "", Name }))];
    process.stdout.write(d.contextListArray === true ? `${JSON.stringify(rows)}\n` : rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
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
    process.stderr.write("fake docker: run·version·rm·context inspect·context ls 만 안다\n");
    process.exit(2);
  }
  if (typeof d.exitWith === "number") process.exit(d.exitWith);
  let i = 1;
  let src = null;
  let q = null;
  let workdir = null;
  const envNames = [];
  const withValue = new Set(["--network", "-v", "-w", "-e", "--user", "--name"]);
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) break;
    if (withValue.has(a)) {
      const v = argv[++i];
      if (a === "-v" && v.endsWith(":/w")) src = v.slice(0, -3);
      if (a === "-v" && v.endsWith(":/orbit-q:ro")) q = v.slice(0, -":/orbit-q:ro".length);
      if (a === "-w") workdir = v;
      if (a === "-e") envNames.push(v);
    }
  }
  const inner = argv.slice(i + 1); // argv[i] 는 이미지
  if (src === null || src === "" || workdir !== "/w") {
    process.stderr.write("fake docker: -v <src>:/w 와 -w /w 가 필요하다\n");
    process.exit(125);
  }
  if (typeof d.tamperGit === "string") {
    rmSync(join(src, ".git"), { force: true }); // Windows 의 .git 은 숨김 파일이라 덮어쓰기가 막힌다 - 지우고 쓴다
    writeFileSync(join(src, ".git"), `gitdir: ${d.tamperGit}\n`);
  }
  if (d.plantGit !== undefined) {
    const at = join(src, d.plantGit.path);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, ".git"), `gitdir: ${d.plantGit.gitdir}\n`);
    for (const [name, text] of Object.entries(d.plantGit.files ?? {})) writeFileSync(join(at, name), text);
  }
  if (d.makeGit === true) mkdirSync(join(src, ".GIT"), { recursive: true });
  // 컨테이너 안 환경: docker 처럼 -e 로 이름을 받은 것만 이 가짜(=docker CLI)의 환경에서 값을 꺼내 넘긴다. 나머지는 이 PC 자식 실행에 필요한 기본만.
  const childEnv = {};
  for (const k of ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "HOME", "USERPROFILE", "ComSpec", "COMSPEC"]) if (process.env[k] !== undefined) childEnv[k] = process.env[k];
  const seen = {};
  for (const n of envNames) {
    seen[n] = process.env[n] !== undefined;
    if (process.env[n] !== undefined) childEnv[n] = process.env[n];
  }
  if (typeof d.sawEnv === "string") writeFileSync(d.sawEnv, JSON.stringify({ names: envNames, present: seen }));
  const mapIn = (w) => (w === "/w" ? src : w.startsWith("/w/") ? join(src, w.slice(3)) : q !== null && w.startsWith("/orbit-q/") ? join(q, w.slice("/orbit-q/".length)) : w);
  if (inner[0] === "sh" && inner[1] === "-c") run(inner[2], [], src, true, childEnv);
  else run(inner[0], inner.slice(1).map(mapIn), src, win, childEnv);
} else if (tool === "ssh") {
  const s = cfg.ssh ?? {};
  const argv = argv0;
  if (argv[0] === "-V") {
    process.stderr.write("OpenSSH_fake_9.9p1, LibreSSL 0.0\n");
    process.exit(0);
  }
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-o" || a === "-p" || a === "-F" || a === "-i") i++;
    else if (!a.startsWith("-")) break;
  }
  if (argv[i + 1] !== "--") {
    process.stderr.write("fake ssh: <dest> -- <명령> 모양이 아니다\n");
    process.exit(2);
  }
  const remoteCmd = argv.slice(i + 2);
  if (typeof s.failure === "string") {
    process.stderr.write(s.failure + "\n");
    process.exit(255);
  }
  // noGit: 서버에 git 이 없는 흉내 - 로그인 셸이 명령을 못 찾으면 127 로 끝난다(MD8 시연 서버).
  if (s.noGit === true && remoteCmd[0] === "git") {
    process.stderr.write("bash: line 1: git: command not found\n");
    process.exit(127);
  }
  if (s.fail === true || (typeof s.failOn === "string" && remoteCmd.includes(s.failOn))) {
    process.stderr.write(`ssh: connect to host ${argv[i]} port 22: Connection refused\n`);
    process.exit(255);
  }
  if (typeof s.hangOn === "string" && remoteCmd.includes(s.hangOn)) {
    // 시험 전제 확인 - 앞 단계가 먼저 시간 초과로 끝나지 않고 정말 이 명령에서 멈췄는지.
    if (typeof s.hangOnReadyFile === "string") writeFileSync(s.hangOnReadyFile, "reached");
    setTimeout(() => process.exit(0), 600_000);
  }
  else {
    const map = (w) => {
      for (const [from, to] of s.map ?? []) if (w === from || w.startsWith(`${from}/`)) return to + w.slice(from.length);
      return w;
    };
    let words = remoteCmd.map((w) => (w.startsWith("of=") ? `of=${map(w.slice(3))}` : map(w)));
    let cwd = s.home ?? process.cwd();
    if (words[0] === "env" && words[1] === "-C") {
      cwd = words[2];
      words = words.slice(3);
    }
    if (words[0] === "dd" && words[1]?.startsWith("of=")) {
      const chunks = [];
      process.stdin.on("data", (c) => chunks.push(c));
      process.stdin.on("end", () => {
        writeFileSync(words[1].slice(3), Buffer.concat(chunks));
        process.stderr.write("0+1 records in\n0+1 records out\n");
        process.exit(0);
      });
    } else if (words[0] === "mkdir" && words[1] === "-m" && words[2] === "700" && words.length === 4) {
      try {
        mkdirSync(words[3], { mode: 0o700 });
      } catch (e) {
        process.stderr.write(`mkdir: cannot create directory ${words[3]}: ${e.code === "EEXIST" ? "File exists" : String(e)}\n`);
        process.exit(1);
      }
      process.exit(0);
    } else if (words[0] === "rm" && (words[1] === "-f" || words[1] === "-rf")) {
      for (const p of words.slice(2)) rmSync(p, { force: true, recursive: words[1] === "-rf" });
      process.exit(0);
    } else if (words[0] === "test" && words[1] === "-e" && words.length === 3) {
      process.exit(existsSync(words[2]) ? 0 : 1);
    } else {
      // lockAfterAdd: 만들다 죽은 git 흉내 - worktree add 뒤 그 worktree 를 initializing 으로 잠근 채 둔다.
      const lock = s.lockAfterAdd === true && words[0] === "git" && words.includes("worktree") && words.includes("add");
      const hang = typeof s.hangAfter === "string" && remoteCmd.includes(s.hangAfter);
      const afterExit = () => {
        if (lock) {
          const r = spawnSync("git", ["-C", words[2], "worktree", "lock", "--reason", "initializing", words[words.length - 2]], { stdio: "ignore", windowsHide: true });
          if (r.status !== 0) return;
        }
        if (hang && typeof s.hangAfterReadyFile === "string") writeFileSync(s.hangAfterReadyFile, "ready");
      };
      run(words[0], words.slice(1), cwd, win, process.env, hang, afterExit);
    }
  }
} else if (tool === "taskkill") {
  // 느린 taskkill 흉내(Windows 시험) - delayMs 만큼 이 가짜만 멈췄다가 진짜 taskkill 로 그대로 끊는다(부른 쪽이 그동안 막히는지 보려고).
  const t = cfg.taskkill ?? {};
  if (typeof t.delayMs === "number") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, t.delayMs);
  // noKill: 끊기에 실패한 taskkill 흉내 - 아무것도 끊지 않고 실패로 끝난다(#59 r3).
  if (t.noKill === true) {
    process.stderr.write("fake taskkill: 끊지 않음\n");
    process.exit(1);
  }
  const real =join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "taskkill.exe");
  run(real, argv0, process.cwd(), false);
} else {
  process.stderr.write(`fake: 모르는 도구 ${tool}\n`);
  process.exit(2);
}
