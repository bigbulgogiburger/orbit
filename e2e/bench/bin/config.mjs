import { existsSync, lstatSync, readFileSync, realpathSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const defaultFile = fileURLToPath(new URL("../bench.config.json", import.meta.url));
const toolsDir = dirname(defaultFile);
const pathInside = (root, path) => {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
};

// Check real paths even when the output has yet to be created.
function realLocation(path) {
  try { return realpathSync(path); }
  catch (error) {
    if (error.code !== "ENOENT" || dirname(path) === path) throw error;
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("측정 경로가 끊긴 연결을 가리킵니다.");
    return join(realLocation(dirname(path)), relative(dirname(path), path));
  }
}

function gitRoot(path) {
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

export function loadConfig(file = process.env.BENCH_CONFIG ?? defaultFile) {
  let raw;
  try { raw = JSON.parse(readFileSync(file, "utf8")); }
  catch {
    throw new Error("bench.config.json을 읽을 수 없습니다. bench.config.example.json을 복사하고 값과 JSON 형식을 확인하세요.");
  }
  const string = (key) => {
    const value = raw?.[key];
    if (typeof value !== "string" || !value.trim()) throw new Error(`bench.config.json의 ${key} 값을 채우세요.`);
    return value;
  };
  const existingPath = (key, directory) => {
    const value = string(key);
    const stat = isAbsolute(value) && statSync(value, { throwIfNoEntry: false });
    if (!stat || !(directory ? stat.isDirectory() : stat.isFile())) {
      throw new Error(`bench.config.json의 ${key}에 실제 ${directory ? "폴더" : "실행 파일"}의 절대 경로를 넣으세요.`);
    }
    return realpathSync(value);
  };
  const repoDir = existingPath("repoDir", true);
  if (gitRoot(repoDir) !== repoDir) throw new Error("repoDir에 제품 Git 저장소의 루트를 넣으세요.");
  const workDir = existingPath("workDir", true);
  const sourceRepo = gitRoot(realpathSync(toolsDir));
  if (gitRoot(workDir) || pathInside(workDir, repoDir) || (sourceRepo && pathInside(workDir, sourceRepo))) {
    throw new Error("workDir에 저장소와 겹치지 않는 별도 작업 폴더를 넣으세요.");
  }
  const buildDir = realLocation(resolve(workDir, string("buildDir")));
  if (buildDir === workDir || !pathInside(workDir, buildDir) || gitRoot(buildDir)) {
    throw new Error("buildDir에 workDir 아래의 전용 빌드 폴더를 넣으세요.");
  }
  for (const name of ["homes", "homes-meta", "logs", "repos", "runs", "runtime", "tls", "sshd", "report-src"]) {
    if (realLocation(join(workDir, name)) !== join(workDir, name)) throw new Error(`workDir의 ${name} 폴더 연결을 확인하세요.`);
  }
  const browserPath = existingPath("browserPath", false);
  const openssl = string("openssl");
  const ports = {};
  for (const key of ["broker", "driver", "ssh", "webhook", "gitlab", "daemonStart", "daemonEnd", "jenkinsOffset", "cdpStart", "cdpEnd"]) {
    const value = raw.ports?.[key];
    const min = key === "jenkinsOffset" ? 1 : 5000;
    if (!Number.isInteger(value) || value < min || value > 65535) {
      throw new Error(`bench.config.json의 ports.${key}에 ${min}~65535 숫자를 넣으세요(벤치마크 포트).`);
    }
    ports[key] = value;
  }
  const ranges = [
    ...["broker", "driver", "ssh", "webhook", "gitlab"].map((key) => [ports[key], ports[key]]),
    [ports.daemonStart, ports.daemonEnd],
    [ports.daemonStart + ports.jenkinsOffset, ports.daemonEnd + ports.jenkinsOffset],
    [ports.cdpStart, ports.cdpEnd],
  ].sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < ranges.length; i++) {
    const [start, end] = ranges[i];
    if (start > end || end > 65535 || (i && ranges[i - 1][1] >= start)) throw new Error("bench.config.json의 포트 범위가 겹치거나 유효하지 않습니다.");
  }
  return { workDir, buildDir, repoDir, browserPath, openssl, ports };
}

export function workPath(workDir, path) {
  const target = resolve(path);
  if (target === workDir || !pathInside(workDir, target) || realLocation(target) !== target.replaceAll("/", sep)) {
    throw new Error("측정 파일은 workDir의 실제 하위 경로에 두세요.");
  }
  return target;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  const [field, checkout] = process.argv.slice(2);
  if (["workDir", "buildDir", "repoDir"].includes(field)) {
    console.log(config[field].replaceAll("\\", "/"));
  } else if (field === "--link-build-deps" && checkout) {
    // The temporary worktree borrows only the root compiler dependencies.
    symlinkSync(join(config.repoDir, "node_modules"), join(workPath(config.workDir, checkout), "node_modules"), process.platform === "win32" ? "junction" : "dir");
  } else if (field === "--unlink-build-deps" && checkout) {
    // The shell cleans up the temporary Git worktree after its dependency link is detached.
    const link = join(workPath(config.workDir, checkout), "node_modules");
    if (!lstatSync(link).isSymbolicLink()) throw new Error("빌드 의존성 연결을 확인하세요.");
    unlinkSync(link);
  } else {
    throw new Error("사용법: config.mjs <workDir|buildDir|repoDir>");
  }
}
