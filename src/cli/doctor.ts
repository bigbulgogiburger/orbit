// orbit doctor(ORB-17) — 이 PC 에서 Orbit 이 돌 준비가 됐는지, 그리고 Orbit 이 바깥으로 보내는 곳이 어디인지를 한 번에 본다.
// 설정을 바꾸지 않고 바깥에 닿지 않는다 — 실행 파일 찾기·git `--version`·설정 폴더·DB 읽기만(DB 가 없으면 빈 DB 를 만든다). 두뇌·리뷰 CLI 는 실행하지 않는다
// (그 CLI 가 무엇을 하는지 Orbit 이 모른다 — 키를 넘기거나 바깥에 닿을 수 있다. 검진은 화면의 두뇌 검진). 비밀은 환경변수 이름과 "있음/없음"만 보인다
// (Slack 은 비밀 주소에서 호스트만 꺼내 보인다 — 경로가 비밀이다).
// Orbit 이 스스로 보내는 곳(텔레메트리·업데이트 확인·오류 보고)은 없다 — 바깥으로 나가는 코드는 test/build/egress.test.ts 가 정해 둔 자리에만 있다.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { orbitConfig } from "../brains/orbit.ts";
import { codexTrustSnapshot, orbitTrustPaths } from "../brains/codex-trust.ts";
import { listBrains, probeBrain } from "../brains/registry.ts";
import { type BrainProfile, CODEX_WEAK_ISOLATION } from "../brains/types.ts";
import { versionOf, which } from "../brains/stream.ts";
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { runningDaemon } from "../daemon/client.ts";
import { openApp } from "../daemon/daemon.ts";
import { lastDoctor, listLocations } from "../exec/index.ts";
import { DEFAULT_TELEGRAM_API, listChannels } from "../gateway/store.ts";
import { loadAgents, usesUnelevatedSandbox } from "../runner/agents.ts";
import { childEnv } from "../runner/secrets.ts";
import { runArgv } from "../runner/proc.ts";
import { cliStatusOf, listSources } from "../observe/store.ts";
import { listProjects } from "../org/projects.ts";
import { normalizePath, readConfig } from "../runner/repos.ts";
import { listTrackers } from "../tracker/tracker.ts";
import { targets as deployTargets } from "../deploy/store.ts";
import { presence as deployPresence } from "../deploy/credentials.ts";
import { VERSION } from "../version.ts";
import { EXIT, type Io, oneLine, parseArgs } from "./common.ts";
import { registerCommand } from "./registry.ts";

export type Level = "ok" | "warn" | "fail" | "info";
/** unknown: 상태를 확인하지 못한 항목(모름은 통과가 아니다) — 요약이 따로 센다. JSON 에는 그런 항목에만 붙는다. */
export type DoctorItem = { section: string; name: string; level: Level; detail: string; unknown?: true };
/** Orbit 이 바깥으로 보내는 곳 하나 — 무엇이(what) 어디로(to) 언제(when). 사람이 켠 것만 생긴다. */
export type Egress = { what: string; to: string; when: string };
export type DoctorReport = { version: string; items: DoctorItem[]; egress: Egress[]; telemetry: "none" };

const MIN_NODE = [22, 13] as const;

const hostOf = (url: string | undefined): string => {
  if (url === undefined) return "?";
  try {
    return new URL(url).host;
  } catch {
    return "?";
  }
};

/** 실행 파일을 띄우는 두뇌 종류의 기본 실행 파일 — doctor 는 이것들을 실행하지 않고 찾기만 한다. 여기 없는 종류는 검진(probeBrain)이 실행 없이 끝나는 것만 둔다. */
const CLI_OF: Readonly<Record<string, string>> = { "claude-code": "claude", codex: "codex" };
const NO_EXEC_PROBE: ReadonlySet<string> = new Set(["orbit", "fake"]);
const cliOf = (b: BrainProfile): string => b.cli ?? CLI_OF[b.kind] ?? b.kind;

/** docker 이미지 이름의 레지스트리 — docker 와 같은 규칙(distribution/reference): 첫 칸에 . 이나 : 이 있거나, localhost 거나, 대문자가 있으면 그것, 아니면 Docker Hub(docker.io). */
export function registryOf(image: string): string {
  const slash = image.indexOf("/");
  const first = slash < 0 ? "" : image.slice(0, slash);
  return first !== "" && (first.includes(".") || first.includes(":") || first === "localhost" || first !== first.toLowerCase()) ? first : "docker.io";
}

/** 묶음의 런타임 의존성 수(package.json) — 0 이어야 폐쇄망에서 npm 없이 돈다. */
function runtimeDeps(): number | null {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { dependencies?: Record<string, string> };
    return Object.keys(pkg.dependencies ?? {}).length;
  } catch {
    return null;
  }
}

export async function doctorReport(app: App, home: string, env: NodeJS.ProcessEnv): Promise<DoctorReport> {
  const items: DoctorItem[] = [];
  const egress: Egress[] = [];
  const add = (section: string, name: string, level: Level, detail: string, unknown = false): void => {
    items.push({ section, name, level, detail, ...(unknown ? { unknown: true as const } : {}) });
  };
  // 실행 파일 찾기·--version 은 검사 자식과 같은 허용 목록 환경으로(토큰을 넘기지 않는다).
  const cenv = childEnv(env);

  // ── 실행 환경
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  const nodeOk = major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
  add("실행 환경", "Node.js", nodeOk ? "ok" : "fail", `${process.versions.node}${nodeOk ? "" : ` - ${MIN_NODE.join(".")} 이상이 필요하다`} · ${process.platform}-${process.arch}`);
  const deps = runtimeDeps();
  // 묶음 정보를 못 읽으면 모름이다 - 통과로 세지 않는다(RV1-5)
  add("실행 환경", "Orbit 묶음", deps === 0 ? "ok" : deps === null ? "info" : "warn", `${VERSION} · 런타임 의존성 ${deps ?? "확인 못 함"}${deps === null ? "" : "개"}${deps === 0 ? "(npm 없이 돈다)" : ""}`, deps === null);
  const git = which("git", cenv);
  const gitVer = git === null ? null : versionOf("git", cenv);
  // 찾았지만 버전을 못 읽으면(실행 실패) 돈다고 말하지 않는다 - 모름(RV1-5)
  add("실행 환경", "git", git === null ? "fail" : gitVer === null ? "info" : "ok", git === null ? "PATH 에서 찾지 못했다 - git 이 있어야 검사·카드가 돈다" : `${gitVer ?? "버전을 읽지 못했다(실행되는지 확인 못 함)"} (${git})`, git !== null && gitVer === null);

  // ── 설정 폴더·데몬
  add("설정", "설정 폴더", "info", `${home}${env.ORBIT_HOME !== undefined && env.ORBIT_HOME !== "" ? " (ORBIT_HOME)" : ""}`);
  try {
    rmSync(mkdtempSync(join(home, ".doctor-")), { recursive: true, force: true });
    add("설정", "쓰기", "ok", "설정 폴더에 쓸 수 있다");
  } catch (e) {
    add("설정", "쓰기", "fail", `설정 폴더에 쓰지 못했다: ${(e as Error).message}`);
  }
  const d = await runningDaemon(home);
  add("설정", "데몬", d === null ? "info" : "ok", d === null ? "떠 있지 않다 - orbit up 으로 띄운다" : `떠 있다 · 127.0.0.1:${d.port} · pid ${d.pid}`);

  // ── 두뇌·리뷰 에이전트(없어도 된다 — 검사·카드·머지 게이트는 두뇌 없이 돈다)
  const trust = codexTrustSnapshot(env);
  const paths = orbitTrustPaths(trust, home);
  add("모델", "Codex 저장소 신뢰", "info", paths === null
    ? "사용자 Codex trust 항목을 확인하지 못했다(설정 읽기 실패 또는 크기 상한 초과) - 자동 수정하지 않는다"
    : `알아본 표 기준, Orbit 시험·위임 저장소로 보이는 trusted 항목 ${paths.length}개(경로 이름으로 추정, Orbit이 만들었다는 증거는 아님). ${paths.join(" · ")} · ${trust.file}에서 사용자가 검토한다. 자동 삭제하지 않는다`, paths === null);
  for (const b of listBrains(app)) {
    if (b.unsupported) continue;
    if (b.kind === "codex" && b.windowsSandbox === "unelevated") add("모델", `${b.name} Windows 샌드박스`, "warn", CODEX_WEAK_ISOLATION);
    if (!NO_EXEC_PROBE.has(b.kind)) {
      // CLI 두뇌: 실행하지 않고 찾기만(허용 목록 환경 — 모델 키·토큰 없이). 버전·로그인 확인은 화면의 두뇌 검진이 그 CLI 를 실행해 한다.
      const cli = cliOf(b);
      const at = which(cli, cenv);
      add("모델", b.name, at === null ? "warn" : "ok", `${b.label} · ${at === null ? `${cli} 을 PATH 에서 찾지 못했다` : `${cli} 찾음 (${at}) - 실행해 보지는 않았다(헬스 체크는 화면의 모델 헬스 체크)`}`);
      if (at !== null) egress.push({ what: `모델 CLI ${b.name}`, to: "그 CLI 가 스스로 정한 곳(모델 회사 서버 등)", when: "이 모델로 위임·요약을 돌릴 때" });
      continue;
    }
    const p = await probeBrain(app, b);
    const why = p.checks.find((c) => c.level === "error")?.message ?? p.checks.find((c) => c.level === "warn")?.message;
    add("모델", b.name, p.status === "pass" ? "ok" : "warn", `${b.label} · ${p.status === "pass" ? `사용 가능${p.version === null ? "" : ` (${p.version})`}` : `${p.status === "warn" ? "주의" : "사용 불가"}${why === undefined ? "" : ` - ${why}`}`}`);
    if (b.kind === "orbit") {
      const c = orbitConfig(b);
      if (!("error" in c)) egress.push({ what: `Orbit 모델 ${b.name}(모델 API, 키 이름 ${c.keyEnv})`, to: c.host, when: "이 모델로 위임·리뷰·요약을 돌릴 때" });
    }
  }
  let agents: ReturnType<typeof loadAgents> | null = null;
  try {
    agents = loadAgents(home);
  } catch (e) {
    add("리뷰 에이전트", "agents.json", "fail", `읽지 못했다: ${(e as Error).message}`);
  }
  for (const a of agents?.byName.values() ?? []) {
    const at = which(a.cli, cenv);
    const weak = usesUnelevatedSandbox(a);
    add("리뷰 에이전트", a.name, at === null || weak ? "warn" : "ok", `${at === null ? `${a.cli} 을 PATH 에서 찾지 못했다` : `${a.cli} (${at})${agents?.defaultName === a.name ? " · 기본" : ""}`}${weak ? ` · ${CODEX_WEAK_ISOLATION}` : ""}`);
    if (at !== null) egress.push({ what: `리뷰 CLI ${a.name}`, to: "그 CLI 가 스스로 정한 곳(모델 회사 서버 등)", when: "AI 리뷰를 돌릴 때(diff 만 준다)" });
  }

  // ── 실행 장소(검진은 orbit exec doctor — 여기서는 마지막 결과만)
  const last = lastDoctor(app);
  for (const l of listLocations(app)) {
    if (l.kind === "local") continue;
    const t = last[l.kind];
    add("실행 환경", l.name, t === null ? "info" : t.ok ? "ok" : "warn", `${l.kind} · ${t === null ? "아직 헬스 체크 안 함(orbit exec doctor)" : t.ok ? `마지막 헬스 체크 사용 가능 (${t.version ?? "?"})` : `마지막 헬스 체크 사용 불가 - ${t.reason ?? ""}`}`, t === null);
    if (l.kind === "ssh") egress.push({ what: `ssh 실행 환경 ${l.name}`, to: `${l.config.host}${l.config.port === null ? "" : `:${l.config.port}`}`, when: "이 장소를 고른 모델이 돌 때" });
    if (l.kind === "docker") {
      // docker run 은 이미지가 이 PC 에 없으면 레지스트리에서 받는다(컨테이너의 --network none 과 상관없다) — 폐쇄망이면 docker load 로 미리 넣어 둔다.
      egress.push({ what: `docker 실행 환경 ${l.name}의 이미지 ${l.config.image}`, to: `${registryOf(l.config.image)}(이미지 레지스트리)`, when: "이 장소에서 처음 돌 때 이미지가 이 PC 에 없으면 docker 가 받는다" });
      if (l.config.context !== null) egress.push({ what: `docker 실행 환경 ${l.name}의 context ${l.config.context}`, to: "그 docker context 가 가리키는 docker 엔진", when: "이 장소를 쓸 때 docker CLI 가 그 엔진에 붙는다" });
      if (l.config.brainNetwork === "bridge") egress.push({ what: `docker 실행 환경 ${l.name}의 모델(bridge)`, to: "컨테이너 안 모델이 정한 곳", when: "이 장소에서 모델이 돌 때(검사는 늘 네트워크 없음)" });
    }
  }

  // ── 알림 창구·트래커(사람이 켠 것)
  for (const ch of listChannels(app)) {
    // Slack 은 비밀 환경변수에 든 웹훅 주소로 보낸다 — 경로가 비밀이라 호스트만 꺼낸다(비밀이 없으면 ?).
    const slackUrl = ch.kind === "slack" && ch.secretEnv !== null ? env[ch.secretEnv] : undefined;
    const to = ch.kind === "webhook" ? hostOf(ch.config.url) : ch.kind === "telegram" ? hostOf(ch.config.apiBase ?? DEFAULT_TELEGRAM_API) : hostOf(slackUrl === "" ? undefined : slackUrl);
    const missing = ch.enabled && ch.secretEnv !== null && !env[ch.secretEnv];
    const secret = !ch.enabled || ch.secretEnv === null ? "" : ` · 비밀 ${ch.secretEnv} ${missing ? "없음 - 환경변수에 비밀 값을 넣어 주세요" : "있음"}`;
    add("알림 채널", ch.name, missing ? "warn" : "info", `${ch.kind} → ${to} · ${ch.enabled ? "켜짐" : "꺼짐 - 알림을 보내지 않아요"}${secret}`);
    if (ch.enabled) egress.push({ what: `알림 채널 ${ch.name}(${ch.kind})`, to, when: "알림을 보낼 때(카드 본문은 보내지 않는다)" });
  }
  for (const t of listTrackers(app)) {
    const to = t.kind === "github" ? t.auth === "token" ? "api.github.com" : "gh CLI 가 설정한 GitHub 호스트" : hostOf(t.config.baseUrl);
    add("트래커", t.display, "info", `${t.kind} → ${to} · ${t.intervalMin}분마다${t.tokenEnv === null ? "" : ` · 토큰 ${t.tokenEnv} ${t.tokenPresent ? "있음" : "없음"}`}${t.emailEnv === null ? "" : ` · 이메일 ${t.emailEnv} ${t.emailPresent ? "있음" : "없음"}`}`);
    egress.push({ what: `트래커 ${t.display}(${t.kind})`, to, when: (t.kind === "jira" ? `인증·서버 정보 확인 또는 이슈를 가져올 때(${t.intervalMin}분마다, 읽기만)` : `이슈를 가져올 때(${t.intervalMin}분마다)·댓글을 남길 때`) + (t.exportNew ? " · 새 이슈를 이슈로 만들 때(요약·Orbit 링크만, ORB-236)" : "") });
  }

  // ── 병합 결과 올리기(ORB-199) — 승인된 저장소가 있으면 통틀어 한 줄. 여기서 git 을 띄우지 않고 원격 주소도 읽지 않는다(주소에 자격 정보가 들어 있을 수 있다).
  // 승인 저장소는 설정 파일(`orbit repo add`·`repo list` 와 같은 readConfig — 프로젝트로 옮기기 전에도 있다) 또는 프로젝트의 저장소. 읽기만 한다(syncProjects 안 부름).
  // 읽지 못하면 모르는 것이라 줄을 낸다(빠뜨리지 않는 쪽).
  const anyRepo = (read: () => boolean): boolean => {
    try {
      return read();
    } catch {
      return true;
    }
  };
  if (anyRepo(() => readConfig(home).repos.length > 0) || anyRepo(() => listProjects(app, { includeArchived: true }).some((p) => p.repos.length > 0))) {
    egress.push({ what: "git push(merge 결과 올리기)", to: "각 저장소에 git 으로 정해 둔 원격", when: "사람이 merge 뒤 push 를 누를 때만 - 미리 보기 때 원격 브랜치 끝을 읽고(ls-remote), 확인하면 그 commit 을 올린다. 강제·삭제·태그 없음" });
  }

  const sources = listSources(app);
  const candidates = new Set<string>(["ssh", ...(process.platform === "win32" ? ["C:\\Windows\\System32\\OpenSSH\\ssh.exe", "C:\\Program Files\\Git\\usr\\bin\\ssh.exe"] : []), ...sources.flatMap((s) => s.connection.kind === "ssh" && s.connection.sshPath ? [s.connection.sshPath] : [])]);
  for (const path of candidates) {
    const found = which(path, childEnv(env));
    if (found === null) continue;
    const v = await runArgv(found, ["-V"], { cwd: home, env: childEnv(env), timeoutSec: 5, maxBytes: 2000 });
    add("모니터링 SSH", found, v.exitCode === 0 ? "ok" : "warn", (v.stdout + v.stderr).replace(/[\r\n]+/g, " ").slice(0, 160));
  }
  for (const s of sources) {
    const c = s.connection;
    let to: string; let when: string;
    switch (c.kind) {
      case "ssh":
        to = `${"alias" in c.target ? `SSH 설정 별칭 ${c.target.alias}` : `${c.target.host}:${c.target.port}`} (사용자가 정한 곳만)`;
        when = "전체 owner가 연결 시험을 누르면 이 PC에서 이름을 찾고 SSH 포트의 TCP 연결을 확인해요. 하트비트·연결 확인·진단에서 읽어요. 서버 조치는 적용된 사람 카드로 한 번만 실행해요."; break;
      case "cloudwatch":
        to = `${c.region} 리전 logs (aws CLI, 사용자가 정한 곳만)`;
        when = "CloudWatch 로그 읽기·진단만 (배포·쓰기 없음)"; break;
      case "cli-template":
        to = `${c.cloud} CLI 명령 템플릿 (켜진 템플릿만, 읽기만)`;
        when = "적용 뒤 시험 읽기, 켜진 템플릿의 하트비트·진단만"; break;
      default: throw new OrbitError("HOLD", "모르는 모니터링 소스 종류");
    }
    egress.push({ what: `모니터링 소스 ${s.name}`, to, when });
    add("모니터링", s.name, s.status === "unreadable" ? "warn" : "info", `${c.kind} · ${s.status}${s.problem ? ` · ${s.problem}` : ""}`);
    // 관측 CLI(ORB-144): which()·versionOf() 가 아니라 실제 읽기와 같은 resolveExecutable 로 찾기만 — 실행·설치·로그인 확인 없음.
    const cli = cliStatusOf(app, s, cenv);
    if (cli === null) continue;
    const login = cli.loginCommand === null ? "" : ` · 설치 뒤 로그인 ${cli.loginCommand}`;
    if (cli.state === "missing") add("모니터링 CLI", s.name, "warn", `${cli.cli} 을 이 PC 에서 찾지 못했다 - 설치 안내 ${cli.installUrl}${login} (Orbit은 설치·실행하지 않는다)`);
    else if (cli.loginNeeded) add("모니터링 CLI", s.name, "warn", `${cli.cli} ${cli.state === "found" ? `찾음 (${cli.path})` : "확인 못 함"} · 마지막 읽기·시험이 로그인 실패 - ${cli.loginCommand}`);
    else if (cli.keysRejected) add("모니터링 CLI", s.name, "warn", `${cli.cli} ${cli.state === "found" ? `찾음 (${cli.path})` : "확인 못 함"} · ${cli.message}`);
    else if (cli.state === "unknown") add("모니터링 CLI", s.name, "info", `${cli.cli} · ${cli.message}`, true);
    else add("모니터링 CLI", s.name, "ok", `${cli.cli} 찾음 (${cli.path}) - 실행해 보지는 않았다`);
  }
  for (const target of deployTargets(app)) {
    const to = new URL(target.endpoint).origin;
    const detail = `Jenkins · ${target.transport.kind} · ${to}`;
    if (!target.enabled || target.archived || target.deleting) {
      add("배포", target.name, "info", `${detail} · 꺼짐 - 배포를 요청하지 않아요`);
      if (!target.archived && !target.deleting) egress.push({ what: `Jenkins 배포 ${target.name}`, to, when: "배포 꺼짐. 사람이 대상을 확인할 때 GET" });
      continue;
    }
    const present = await deployPresence(app, target.id);
    const state = (v: boolean | null) => v === null ? "확인 못 함" : v ? "있음" : "없음";
    const missing = present.token === false || present.username === false;
    const unknown = present.token === null || present.username === null;
    const next = [missing ? "빠진 인증 값을 넣어 주세요" : null, unknown ? "시크릿 저장소를 확인해 주세요" : null].filter(Boolean).join(". ");
    add("배포", target.name, missing ? "warn" : "info", `${detail} · 켜짐 · token ref deploy/${target.id}/token ${state(present.token)} · username ref ${state(present.username)}${next === "" ? "" : ` · ${next}`}`, unknown);
    egress.push({ what: `Jenkins 배포 ${target.name}`, to, when: "대상 확인·카드 발급은 GET, 적용된 사람 카드의 실행 요청은 많아야 한 번. 상태는 GET 조회" });
  }
  const vault = await app.vault.status();
  add("시크릿 저장소", "OS 자격 증명 저장소", vault.ok ? "ok" : "warn", vault.ok ? `${vault.backend} · 사용 가능` : "사용 불가 - 환경변수 이름 방식(GitHub 은 gh 로그인)을 사용하세요");

  return { version: VERSION, items, egress, telemetry: "none" };
}

const MARK: Record<Level, string> = { ok: "✓", warn: "!", fail: "✕", info: "·" };

/** JSON은 진단 원본 그대로 두고 터미널에 내는 문장만 다듬어요. */
function politeText(text: string): string {
  const words: [string, string][] = [
    ["필요하다", "필요해요"], ["찾지 못했다", "찾지 못했어요"], ["쓰지 못했다", "쓰지 못했어요"],
    ["쓸 수 있다", "쓸 수 있어요"], ["떠 있지 않다", "떠 있지 않아요"], ["떠 있다", "떠 있어요"],
    ["띄운다", "띄워요"], ["확인하지 못했다", "확인하지 못했어요"], ["자동 수정하지 않는다", "자동 수정하지 않아요"],
    ["실행해 보지는 않았다", "실행해 보지는 않았어요"], ["읽지 못했다", "읽지 못했어요"],
    ["설치·실행하지 않는다", "설치·실행하지 않아요"], ["보내지 않는다", "보내지 않아요"],
    ["돈다", "돌아요"], ["받는다", "받아요"], ["붙는다", "붙어요"], ["diff 만 준다", "diff 만 줘요"],
    ["commit 을 올린다", "commit 을 올려요"], ["요청이 없다", "요청이 없어요"], ["곳(사용 통계·업데이트 확인·오류 보고)이 없다", "곳(사용 통계·업데이트 확인·오류 보고)이 없어요"],
    ["사용하세요", "사용해 주세요"],
  ];
  for (const [from, to] of words) text = text.replaceAll(from, to);
  return text;
}

function detailText(i: DoctorItem): string {
  if (i.name === "Codex 저장소 신뢰") {
    const count = /trusted 항목 (\d+)개/.exec(i.detail)?.[1];
    if (count === "0") return "Codex가 믿기로 기록한 폴더 중 Orbit 작업 폴더로 보이는 것은 0개예요";
    if (count !== undefined) {
      const paths = i.detail.slice(i.detail.indexOf("아님). ") + "아님). ".length)
        .replace("에서 사용자가 검토한다. 자동 삭제하지 않는다", "에서 필요 없는 신뢰 기록인지 검토해 주세요. Orbit은 자동으로 삭제하지 않아요");
      return `Codex가 믿기로 기록한 폴더 중 Orbit 작업 폴더로 보이는 것이 ${count}개예요(경로 이름으로 추정했어요. Orbit이 만든 폴더인지는 확인하지 못했어요). ${paths}`;
    }
  }
  return politeText(i.detail);
}

export function doctorText(r: DoctorReport): string {
  const items: DoctorItem[] = [];
  const ssh = new Map<string, number>();
  const rank: Record<Level, number> = { info: 0, ok: 1, warn: 2, fail: 3 };
  for (const i of r.items) {
    if (i.section !== "모니터링 SSH") { items.push(i); continue; }
    const path = normalizePath(i.name);
    const index = ssh.get(path);
    if (index === undefined) { ssh.set(path, items.length); items.push(i); }
    else if (rank[i.level] > rank[items[index]!.level]) items[index] = i;
  }
  const failed = items.filter((i) => i.level === "fail");
  const warnings = items.filter((i) => i.level === "warn").length;
  // 모름은 통과가 아니다 — 확인하지 못한 항목이 있으면 '준비됐어요'라고 하지 않는다.
  const unknown = items.filter((i) => i.unknown === true);
  const unknownCount = `확인 못 한 것 ${unknown.length}${unknown.length === 0 ? "" : `(${unknown.map((i) => oneLine(i.name, 60)).join(" · ")})`}`;
  const summary = failed.length > 0
    ? `막힌 것이 ${failed.length}개 있어요: ${failed.map((i) => oneLine(`${i.name} - ${detailText(i)}`)).join(" · ")} · 확인할 것 ${warnings} · ${unknownCount}`
    : unknown.length > 0 ? `아직 확인하지 못한 것이 있어요 - 막힌 것 0 · 확인할 것 ${warnings} · ${unknownCount}`
      : warnings > 0 ? `확인할 항목이 있어요 - 막힌 것 0 · 확인할 것 ${warnings} · ${unknownCount}`
        : `준비됐어요 - 막힌 것 0 · 확인할 것 0 · ${unknownCount}`;
  const out: string[] = [`Orbit ${r.version} 진단`, summary];
  let section = "";
  for (const i of items) {
    if (i.section !== section) {
      section = i.section;
      out.push("", `[${section}]`);
    }
    out.push(`  ${MARK[i.level]} ${i.name.padEnd(14)} ${detailText(i)}`);
  }
  out.push("", "[바깥으로 보낼 수 있는 곳 - 사람이 켜거나 위임할 때만]");
  if (r.egress.length === 0) out.push("  · 없음 - 이 PC 밖으로 나가는 요청이 없어요");
  for (const e of r.egress) out.push(`  · ${e.what} → ${e.to} · ${politeText(e.when)}`);
  out.push("", "[텔레메트리] 없음 - Orbit이 스스로 보내는 곳(사용 통계·업데이트 확인·오류 보고)이 없어요");
  out.push("", "[다음에 할 일]");
  if (failed.length > 0) out.push(`  ${failed.map((i) => i.name).join(" · ")} 항목을 해결한 뒤 다시 확인해 주세요: orbit doctor`);
  if (!r.items.some((i) => i.section === "모델" && i.level === "ok" && i.name !== "Codex 저장소 신뢰")) {
    out.push("  모델로 쓸 CLI를 설치하거나 화면의 모델에서 연결해 주세요: orbit help brain");
  }
  const daemon = r.items.find((i) => i.section === "설정" && i.name === "데몬");
  const port = daemon?.detail.match(/127\.0\.0\.1:(\d+)/)?.[1];
  out.push(port !== undefined ? `  화면을 열려면 orbit open · 화면: http://127.0.0.1:${port}`
    : daemon?.detail.startsWith("떠 있지 않다") ? "  Orbit을 띄운 뒤 화면을 열어 주세요: orbit up → orbit open"
      : "  데몬 상태를 확인하지 못했어요 - orbit status로 확인해 주세요");
  return `${out.join("\n")}\n`;
}

async function doctorMain(args: readonly string[], io: Io, home: string): Promise<number> {
  const p = parseArgs(args, { values: [], bools: ["json"], maxPos: 0 });
  const app = openApp(home, io.env);
  try {
    const r = await doctorReport(app, home, io.env);
    io.out(p.flags.json === true ? `${JSON.stringify(r, null, 2)}\n` : doctorText(r));
    return r.items.some((i) => i.level === "fail") ? EXIT.notPass : EXIT.ok;
  } finally {
    app.db.close();
  }
}

registerCommand("doctor", {
  usage: "  orbit doctor [--json]                           이 PC 준비 상태(Node·git·설정·데몬·모델·리뷰 에이전트·실행 환경)와 바깥으로 보내는 곳 · 텔레메트리 없음 (✕ 가 있으면 종료 1)",
  run: (sub, rest, io, home) => doctorMain(sub === undefined ? rest : [sub, ...rest], io, home),
});
