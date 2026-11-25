// 실행 장소 도구 건강검진 - docker·ssh 가 이 PC 에 있고 답하는지. 없는 도구를 "가능"으로 보이지 않는다(실패·시간 초과·이상한 답은 모두 사용 불가).
// 실행과 같은 방법(셸 없이, PATH 에서만 찾은 실행 파일, docker 는 같은 --context)으로 묻는다 - 검진은 되는데 실행은 못 하는 엇갈림이 없게. 결과는 표에 남겨 화면에 보인다.
// 장소 검진(#41)은 그 장소만의 것도 본다: docker 는 그 context 의 엔진이 이 PC 인지(원격 엔진은 쓸 수 없음)·두뇌 네트워크가 열렸는지(경고),
// ssh 는 그 호스트에 실제로 닿고 원격 저장소가 있는지(BatchMode - 암호를 묻지 않는다).
import { tmpdir } from "node:os";
import type { App } from "../core/app.ts";
import { assertActive, runForApp } from "../core/drain.ts";
import { audit } from "../core/audit.ts";
import { all, run } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { josa } from "../core/josa.ts";
import { runArgv } from "../runner/proc.ts";
import { childEnv, outputMasker, secretValues } from "../runner/secrets.ts";
import { maskedOutput, outputMask } from "./output.ts";
import { type DockerConfig, type ExecLocation, ensureExec, getLocation, setDockerContext } from "./store.ts";
import { contextInspectArgs, contextListArgs, dockerHead, engineProblem, localContexts, remoteWords, sshBase } from "./wrap.ts";
import { prepareSshPin } from "./ssh-pin.ts";

export const EXEC_TOOLS = ["docker", "ssh"] as const;
export type ExecTool = (typeof EXEC_TOOLS)[number];
const missingTool = (tool: ExecTool): string =>
  `이 PC에서 ${tool} 실행 파일을 찾지 못했어요. ${tool}${josa(tool, "을", "를")} 설치하고 Orbit을 다시 띄워 주세요. 실행 환경에서 「연결 확인」을 눌러 주세요.`;
/** detail: 실패했을 때 docker 가 낸 원문(가린 뒤, 화면의 접힌 '자세히') - 표에는 남기지 않는다(지금 검진에만). */
export type ToolDoctor = { tool: ExecTool; ok: boolean; version: string | null; reason: string | null; at: string; detail?: string | null; unreachable?: true };
/**
 * warnings: 쓸 수는 있지만 사람이 알아야 하는 것(두뇌가 네트워크에 나감 등) - 화면·CLI 에 그대로 보인다.
 * suggestContext(ORB-249): context 를 비운 docker 장소가 default 엔진에 닿지 못했을 때, 이 PC 에 있는 다른 이 PC 엔진 context(맥 Docker Desktop 의 desktop-linux·colima 등).
 * 원격(tcp·ssh) context 는 제안하지 않는다. 없으면 null.
 */
export type LocationDoctor = { location: string; kind: ExecLocation["kind"]; ok: boolean; reason: string | null; tool: ToolDoctor | null; warnings: string[]; suggestContext: string | null; detail: string | null; at?: string; commitMissing?: true; unreachable?: true };

// ORB-297 S61: 장소 검진 마지막 결과 - 이 데몬이 켜져 있는 동안만 기억한다(새로 고침 뒤에도 보이게, ORB-272 연결 확인과 같은 방식).
// 데몬을 다시 켜면 엔진·네트워크가 달라졌을 수 있어 '아직 검진 안 함'으로 돌아간다. 검진을 시작할 때의 장소(id·종류·설정·만든 시각)
// 지문과 함께 남겨, 검진 중·뒤에 설정(context 등)이 바뀌거나 지우고 다시 만들면 옛 결과가 따라오지 않는다. 가린 글만 남는다(비밀 값 없음).
const lastLocationDoctors = new WeakMap<App, Map<string, { print: string; result: LocationDoctor }>>();
const locationPrint = (loc: ExecLocation): string => JSON.stringify({ id: loc.id, kind: loc.kind, config: loc.config, createdAt: loc.createdAt });
/** 그 장소의 마지막 검진 결과 - 지금 설정에서 나온 것만. 없으면 null(화면: 검진 표지 없음). */
export function lastLocationDoctor(app: App, loc: ExecLocation): LocationDoctor | null {
  const m = lastLocationDoctors.get(app)?.get(loc.id);
  return m && m.print === locationPrint(loc) ? m.result : null;
}

export function rememberLocationDoctor(app: App, loc: ExecLocation, result: LocationDoctor): void {
  const m = lastLocationDoctors.get(app) ?? new Map<string, { print: string; result: LocationDoctor }>();
  lastLocationDoctors.set(app, m);
  m.set(loc.id, { print: locationPrint(loc), result });
  app.bus.emit("exec", {});
}

export const DOCTOR_TIMEOUT_SEC = 20;
/** 서버 셸이 명령을 찾지 못했을 때의 종료 코드(POSIX 127) - git 자신은 이 코드로 끝나지 않는다. 셸이 git 을 찾지 못했다는 뜻 - 설치되지 않았거나, ssh 로 들어온 셸의 PATH 에 없다(MD8). */
export const GIT_NOT_FOUND = 127;
export const SSH_NOT_ISOLATED = "격리 아님 - 모델만 원격에서 돌고 검사는 이 PC 에서 돌아요";

/** 두뇌가 바깥에 나가는 docker 장소의 경고 문구 - 목록·검진·CLI 가 같은 말을 쓴다. */
export const BRIDGE_WARNING = "모델이 네트워크에 나감(bridge) - 모델 컨테이너가 바깥(모델 API·사내망·이 PC 에서 열린 포트 등)에 닿고 모델에게 허락한 모델 키가 안으로 가요. 격리 판정은 파일 기준이라 그대로이고, 검사는 늘 네트워크 없음";

/** 한 줄 요약 - 한국어 Windows ssh 가 CP949 바이트를 8진 표기로 내보낸 부분은 사람이 못 읽으니 안내로 바꾼다. */
export const firstLine = (s: string, values?: readonly string[]): string => {
  const mask = values === undefined ? (text: string): string => text : outputMasker(values);
  return mask((mask(s).split(/\r?\n/).find((l) => l.trim() !== "") ?? "")
    .replace(/(?:\\[0-7]{3}[\s.]*){2,}/g, "(글자가 깨진 OS 메시지) ")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .trim())
    .slice(0, 200);
};

/** 실패 원문(접힌 '자세히') - 가리고 제어 문자만 지운다. 한 줄 요약보다 길게(끝이 잘리지 않게, 상한 2000자). */
export const detailText = (s: string, values: readonly string[]): string | null => {
  const mask = outputMasker(values);
  const t = mask(mask(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g, " ").replace(/\r?\n+/g, "\n").trim()).slice(0, 2000);
  return t === "" ? null : t;
};

/** 도구 하나를 묻는다(20초 제한). docker 는 서버(데몬) 버전까지 받아야 사용 가능이다 - 늘 context 를 못 박는다(없으면 default = 이 PC). */
export async function checkTool(app: App, tool: ExecTool, docker: Pick<DockerConfig, "context"> = { context: null }): Promise<ToolDoctor> {
  return runForApp(app, () => checkToolWork(app, tool, docker));
}

async function checkToolWork(app: App, tool: ExecTool, docker: Pick<DockerConfig, "context">): Promise<ToolDoctor> {
  const at = (): string => app.now().toISOString();
  const env = childEnv(app.env);
  const values = secretValues(app.env);
  const mask = outputMasker(values);
  const args = tool === "docker" ? [...dockerHead(docker), "version", "--format", "{{.Server.Version}}"] : ["-V"];
  const r = await runArgv(tool, args, { cwd: tmpdir(), env, timeoutSec: DOCTOR_TIMEOUT_SEC, maxBytes: 64 * 1024 });
  const text = maskedOutput(r, values);
  const no = (reason: string): ToolDoctor => ({ tool, ok: false, version: null, reason: mask(reason), at: at() });
  if (!r.started) return no(missingTool(tool)); // ORB-432 F11: 다음 행동
  if (r.timedOut) return { ...no(`${DOCTOR_TIMEOUT_SEC}초 안에 답이 없어요`), ...(tool === "docker" ? { unreachable: true } : {}) };
  if (tool === "docker") {
    const v = firstLine(text.stdout, values);
    if (r.exitCode !== 0) {
      // 요약은 해요체 한국어, docker 원문은 detail(화면의 접힌 '자세히') - ORB-249: 영어 원문이 200자에서 잘려 보이던 문제.
      const line = firstLine(r.stderr);
      const daemon = !/permission denied|access (?:is )?denied/i.test(line) &&
        /(?:cannot|failed to|error during|unable to) connect|connection refused|timed out|i\/o timeout/i.test(line);
      const where = docker.context === null ? "이 PC 의 기본 docker 엔진(context default)" : `docker context ${docker.context} 의 엔진`;
      const summary = daemon
        ? `데몬 꺼짐 - ${where}에 닿지 못했어요. Docker Desktop·Colima 가 꺼져 있거나, 이 PC 가 다른 context 를 쓰고 있을 수 있어요`
        : `docker 가 실패했어요(종료 코드 ${String(r.exitCode)})`;
      return { ...no(summary), ...(daemon ? { unreachable: true } : {}), detail: detailText(text.stderr, values) };
    }
    if (!/^\d+\.\d+/.test(firstLine(r.stdout))) return no(firstLine(`알 수 없는 답 - 서버 버전을 읽지 못했어요${firstLine(r.stdout) === "" ? "" : `: ${text.stdout}`}`, values));
    return { tool, ok: true, version: v, reason: null, at: at() };
  }
  // ssh -V 는 버전을 stderr 에 쓴다.
  const v = firstLine(`${text.stderr}\n${text.stdout}`, values);
  if (r.exitCode !== 0) return no(firstLine(`실패(종료 코드 ${String(r.exitCode)}) - ${text.stderr || text.stdout || "출력 없음"}`, values));
  if (firstLine(`${r.stderr}\n${r.stdout}`) === "") return no("알 수 없는 답 - 버전을 읽지 못했어요");
  return { tool, ok: true, version: v, reason: null, at: at() };
}

/** 검진하고 결과를 남긴다(도구 표 - 이 PC 의 기본 엔진·ssh 클라이언트). */
export async function doctorTool(app: App, tool: ExecTool, actor: string): Promise<ToolDoctor> {
  assertActive(app);
  ensureExec(app);
  const d = await checkTool(app, tool);
  record(app, d);
  audit(app, actor, "exec.doctor", tool, { ok: d.ok });
  app.bus.emit("exec", {});
  return d;
}

function record(app: App, d: ToolDoctor): void {
  run(
    app.db,
    "INSERT INTO exec_doctor (tool, ok, version, reason, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tool) DO UPDATE SET ok = excluded.ok, version = excluded.version, reason = excluded.reason, at = excluded.at",
    d.tool, d.ok ? 1 : 0, d.version, d.reason, d.at,
  );
}

/** Orbit 이 docker CLI 에 넘기지 않는 데몬 환경 이름 - 있으면 사람이 헷갈리지 않게 알린다. */
const IGNORED_DOCKER_ENV = ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CERT_PATH", "DOCKER_TLS_VERIFY"];

/** 실행 장소 하나의 검진 - local 은 늘 쓸 수 있다(이 PC). */
export async function doctorLocation(app: App, key: string, actor: string): Promise<LocationDoctor> {
  return runForApp(app, () => doctorLocationWork(app, key, actor));
}

async function doctorLocationWork(app: App, key: string, actor: string): Promise<LocationDoctor> {
  const values = secretValues(app.env);
  const mask = outputMasker(values);
  const loc = getLocation(app, key);
  if (loc.kind === "local") return { location: mask(loc.name), kind: loc.kind, ok: true, reason: null, tool: null, warnings: [], suggestContext: null, detail: null };
  ensureExec(app);
  const env = childEnv(app.env);
  const warnings: string[] = [];
  let tool: ToolDoctor;
  let reason: string | null = null;
  let suggestContext: string | null = null;
  let sshDetail: string | null = null;
  let unreachable: true | undefined;
  if (loc.kind === "docker") {
    // context 를 고른 장소는 그 엔진이 이 PC 인지 먼저 본다(엔진 메타데이터만 읽는 로컬 명령) - 원격 엔진이면 그쪽에 접속(version)하지도 않는다.
    if (loc.config.context !== null) {
      const r = await runArgv("docker", contextInspectArgs(loc.config.context), { cwd: tmpdir(), env, timeoutSec: DOCTOR_TIMEOUT_SEC, maxBytes: 64 * 1024 });
      reason = !r.started ? missingTool("docker") : engineProblem(loc.config.context, { ok: !r.timedOut && r.exitCode === 0, stdout: r.stdout, stderr: r.stderr }, outputMask(r, values));
    }
    tool = reason === null ? await checkTool(app, "docker", loc.config) : { tool: "docker", ok: false, version: null, reason, at: app.now().toISOString() };
    unreachable = tool.unreachable;
    if (loc.config.context === null) record(app, tool); // 기본 엔진 검진만 도구 표에 남긴다(context 장소는 그 장소의 것)
    if (loc.config.context === null && !tool.ok && reason === null) {
      // default 엔진에 못 닿았으면 이 PC 의 다른 이 PC 엔진 context 를 찾아 제안한다(맥 Docker Desktop = desktop-linux, ORB-249). 목록만 읽는다 - 그 엔진에 접속하지 않는다.
      const l = await runArgv("docker", [...contextListArgs], { cwd: tmpdir(), env, timeoutSec: DOCTOR_TIMEOUT_SEC, maxBytes: 256 * 1024 });
      if (l.started && !l.timedOut && l.exitCode === 0) suggestContext = localContexts(l.stdout)[0] ?? null;
    }
    if (loc.config.brainNetwork === "bridge") warnings.push(BRIDGE_WARNING);
    const set = Object.keys(app.env).filter((k) => IGNORED_DOCKER_ENV.includes(k.toUpperCase()) && (app.env[k] ?? "") !== "");
    if (set.length > 0) warnings.push(`데몬 환경의 ${set.join("·")} 는 docker 에 넘기지 않아요 - 다른 엔진을 쓰려면 이 실행 환경의 context 칸에 그 이름을 적어 주세요. 이 PC 엔진만 쓸 수 있어요`);
  } else {
    tool = await checkTool(app, "ssh");
    record(app, tool);
    warnings.push(SSH_NOT_ISOLATED);
    if (tool.ok) {
      // 원격에 실제로 닿고 원격 저장소가 있는가 - 위임 때와 같은 앞머리(BatchMode)·같은 말 규칙.
      const pin = await prepareSshPin(app, loc);
      const r = await (async () => {
        try {
          return await runArgv("ssh", [...(pin?.args ?? []), ...sshBase(loc.config), "--", ...remoteWords(["git", "-C", loc.config.remoteRoot, "rev-parse", "--git-dir"])], { cwd: tmpdir(), env, timeoutSec: DOCTOR_TIMEOUT_SEC, maxBytes: 64 * 1024 });
        } finally { await pin?.close(); }
      })();
      const text = maskedOutput(r, values);
      // 요약은 해요체 한국어 + 다음 길, ssh 원문은 detail(화면의 접힌 '자세히') - ORB-249 감사 J-32
      if (!r.started) reason = "ssh 프로그램을 시작하지 못했어요. 설치 상태를 확인해 주세요.";
      else if (r.timedOut) {
        reason = `원격이 ${DOCTOR_TIMEOUT_SEC}초 안에 답하지 않았어요 - 호스트 이름·포트·방화벽을 확인해 주세요`;
        unreachable = true;
      } else if (r.exitCode === 255) {
        ({ reason, unreachable } = sshFailure(text.stderr, pin !== null));
        if (!pin) sshDetail = detailText(text.stderr, values);
      } else if (r.exitCode === GIT_NOT_FOUND) {
        // 경로 탓이 아니라 셸이 git 을 찾지 못한 것 - 경로를 고치라고 하지 않는다(MD8). 설치 안 됨과 PATH 빠짐을 같이 말한다.
        reason = "서버에서 git 을 찾지 못했어요 - git 을 설치했는지, ssh 로 들어온 셸의 PATH 에 git 이 있는지 확인한 뒤 연결 확인을 다시 눌러 주세요";
        if (!pin) sshDetail = detailText(text.stderr || `종료 코드 ${String(r.exitCode)}`, values);
      } else if (r.exitCode !== 0) {
        reason = firstLine(`원격 저장소(${loc.config.remoteRoot})를 찾지 못했어요 - 이 실행 환경의 원격 경로가 맞는지, 그 자리에 git 저장소가 있는지 확인해 주세요`, values);
        if (!pin) sshDetail = detailText(text.stderr || `종료 코드 ${String(r.exitCode)}`, values);
      }
    }
  }
  const ok = tool.ok && reason === null;
  // ORB-297 S60: context 를 고른 장소가 그 엔진에 닿았으면 docker 프로그램도 이 PC 에 있는 것 - 도구 표가 옛 '쓸 수 없음'을 계속 말하지 않게.
  if (loc.kind === "docker" && loc.config.context !== null && ok) record(app, tool);
  audit(app, actor, "exec.doctor", loc.id, { ok, kind: loc.kind, ...(warnings.length > 0 ? { warnings: warnings.length } : {}) });
  const problem = tool.ok ? reason : tool.reason;
  const detail = sshDetail ?? (tool.ok || reason !== null ? null : tool.detail ?? null);
  const result: LocationDoctor = { location: mask(loc.name), kind: loc.kind, ok, reason: problem === null ? null : mask(problem), tool, warnings: warnings.map(mask), suggestContext, detail: detail === null ? null : mask(detail), at: app.now().toISOString(), ...(unreachable ? { unreachable } : {}) };
  rememberLocationDoctor(app, loc, result);
  return result;
}

/**
 * ssh 실패(종료 코드 255)에서 확인된 원인과 다음에 할 일.
 * 원문은 화면의 '자세히'로만 간다. 모르는 실패는 '자세히'를 보라는 말.
 */
export const sshProblem = (stderr: string): string => sshFailure(stderr, false).reason;

function sshFailure(stderr: string, pinned: boolean): { reason: string; unreachable?: true } {
  const s = stderr.toLowerCase();
  if (s.includes("host key verification failed") || s.includes("remote host identification has changed")) return {
    reason: pinned ? "확인한 서버와 달라요. 모니터링에서 서버를 확인하고 실행 환경을 다시 만들어 주세요."
      : "원격 서버의 지문을 확인하지 못했어요 - 터미널에서 한 번 ssh 로 접속해 지문을 확인·등록해 주세요",
  };
  if (s.includes("permission denied")) return { reason: "원격이 접속을 거절했어요 - 이 PC 의 ssh 키가 원격 계정에 등록돼 있는지 확인해 주세요" };
  if (/could not resolve hostname|name or service not known|nodename nor servname/.test(s)) return {
    unreachable: true, reason: "원격 호스트 이름을 찾지 못했어요 - 이 실행 환경의 호스트 이름(또는 ~/.ssh/config 별칭)이 맞는지 확인해 주세요",
  };
  if (/connection refused|timed out|no route to host|network is unreachable/.test(s)) return {
    unreachable: true, reason: "원격의 ssh 포트에 닿지 못했어요 - 서버가 켜져 있는지, 포트·방화벽이 맞는지 확인해 주세요",
  };
  return { reason: pinned || !s.trim() ? "원격 연결을 확인하지 못했어요 - 서버 설정을 확인한 뒤 다시 시험해 주세요"
    : "원격 연결을 확인하지 못했어요 - '자세히'에서 ssh 가 남긴 말을 확인해 주세요" };
}

/**
 * 검진이 제안한 context 로 docker 장소를 바꾼다(ORB-249, 전체 owner - 부르는 쪽이 확인). 바꾸기 직전에 그 context 의 엔진이 이 PC 인지 다시 본다 -
 * 원격(tcp·ssh)·없는 context 는 저장하지 않는다(실행 때도 같은 확인으로 HOLD). 엔진 메타데이터만 읽고 그 엔진에 접속하지 않는다.
 */
export async function switchDockerContext(app: App, key: string, context: unknown, actor: string): Promise<ExecLocation> {
  return runForApp(app, async () => {
    assertActive(app);
    const loc = getLocation(app, key);
    if (loc.kind !== "docker") throw new OrbitError("BAD_INPUT", "docker 실행 환경만 엔진(context)을 바꿀 수 있어요");
    if (typeof context !== "string" || context === "" || context === "default") throw new OrbitError("BAD_INPUT", "바꿀 docker context 이름을 주세요(default 말고)");
    const values = secretValues(app.env);
    const r = await runArgv("docker", contextInspectArgs(context), { cwd: tmpdir(), env: childEnv(app.env), timeoutSec: DOCTOR_TIMEOUT_SEC, maxBytes: 64 * 1024 });
    const problem = !r.started ? missingTool("docker") : engineProblem(context, { ok: !r.timedOut && r.exitCode === 0, stdout: r.stdout, stderr: r.stderr }, outputMask(r, values));
    if (problem !== null) throw new OrbitError("HOLD", `이 context 로 바꾸지 않았어요 - ${outputMasker(values)(problem)}`);
    return setDockerContext(app, loc.id, context, actor);
  });
}

/** 마지막 검진 결과(검진하지 않은 도구는 null - 화면에 "아직 검진 안 함", 가능으로 보이지 않는다). */
export function lastDoctor(app: App): Record<ExecTool, ToolDoctor | null> {
  ensureExec(app);
  const out: Record<ExecTool, ToolDoctor | null> = { docker: null, ssh: null };
  for (const r of all<Record<string, unknown>>(app.db, "SELECT * FROM exec_doctor")) {
    const tool = String(r.tool);
    if (tool !== "docker" && tool !== "ssh") continue;
    out[tool] = { tool, ok: Number(r.ok) === 1, version: r.version === null ? null : String(r.version), reason: r.reason === null ? null : String(r.reason), at: String(r.at) };
  }
  return out;
}
