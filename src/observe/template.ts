import { createHash } from "node:crypto";
import { basename, isAbsolute, win32 } from "node:path";
import { OrbitError } from "../core/errors.ts";
import { networkPath } from "./cli-guide.ts";
import { SECRET_FIELDS } from "./secrets.ts";
import type { TemplateCheck, TemplateSpec } from "./types.ts";

export type SlotValues = { start?: string | number; end?: string | number; filter?: string };
export const CLOUD_CLI = { aws: "aws", azure: "az", gcp: "gcloud", ncp: "ncloud", nhn: "nhncloud" } as const;
// Official CLI references are recorded in the lane report. Unknown vendors stay closed.
export const READ_VERBS: Record<TemplateSpec["cli"], readonly string[][]> = {
  aws: [["logs", "filter-log-events"], ["logs", "get-log-events"]],
  az: [["monitor", "log-analytics", "query"]], gcloud: [["logging", "read"]], ncloud: [], nhncloud: [],
};
export const KEY_ENV: Record<TemplateSpec["cli"], Readonly<Record<string, string>>> = {
  aws: { AWS_ACCESS_KEY_ID: "access-id", AWS_SECRET_ACCESS_KEY: "secret-key", AWS_SESSION_TOKEN: "session-token" },
  az: {}, gcloud: {}, ncloud: {}, nhncloud: {},
};
export const FLAGS: Record<TemplateSpec["cli"], readonly string[]> = {
  aws: ["--profile", "--region", "--log-group-name", "--log-stream-name", "--log-stream-names", "--filter-pattern", "--start-time", "--end-time", "--limit", "--no-paginate", "--output", "--no-cli-pager", "--start-from-head"],
  az: ["--workspace", "--analytics-query", "--timespan", "--output", "--only-show-errors", "--subscription"],
  gcloud: ["--project", "--limit", "--format", "--freshness", "--order", "--bucket", "--location", "--view"], ncloud: [], nhncloud: [],
};
// A diagnosis brain fills the slots, so a slot may only window or narrow the approved read - never pick the
// log group, project or whole query (D-028 fixed reads). Azure's query and gcloud's positional LOG_FILTER are the whole read, so they take no slot.
export const SLOT_FLAGS: Record<TemplateSpec["cli"], Partial<Record<"start" | "end" | "filter", readonly string[]>>> = {
  aws: { start: ["--start-time"], end: ["--end-time"], filter: ["--filter-pattern"] },
  az: {}, gcloud: {}, ncloud: {}, nhncloud: {},
};
// ORB-298: 만들기 대화 지시문과 정적 검사가 같은 표를 본다 - 클라우드마다 사람에게 물을 칸(그 CLI 읽기에 실제로 쓰는 것만)과
// 데몬 OS 별 실행 파일 예. 예는 programProblem 을 통과해야 한다(test/observe/orb298-template-rules.test.ts).
export const ASK_FIELDS: Record<TemplateSpec["cli"], readonly string[]> = {
  aws: ["리전(--region)", "로그 그룹 이름(--log-group-name)", "CLI 자체 로그인이면 쓸 프로필 이름(--profile, 기본 프로필이면 빼요)"],
  az: ["Log Analytics workspace id(--workspace)", "고정 KQL 질의(--analytics-query)"],
  gcloud: ["프로젝트 id(--project)", "고정 로그 필터(위치 인자)"],
  ncloud: [], nhncloud: [],
};
export const FILTER_MAX = 256;
export type DaemonOs = "windows" | "posix";
export const daemonOs = (platform: NodeJS.Platform = process.platform): DaemonOs => platform === "win32" ? "windows" : "posix";
export const EXE_EXAMPLES: Record<DaemonOs, Record<"aws" | "az" | "gcloud", readonly TemplateSpec["program"][]>> = {
  posix: {
    aws: [{ exe: "/opt/homebrew/bin/aws", prefix: [] }, { exe: "/usr/local/bin/aws", prefix: [] }, { exe: "aws", prefix: [] }],
    az: [{ exe: "/opt/homebrew/bin/az", prefix: [] }, { exe: "az", prefix: [] }],
    gcloud: [{ exe: "/opt/homebrew/bin/gcloud", prefix: [] }, { exe: "gcloud", prefix: [] }],
  },
  windows: {
    aws: [{ exe: "C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe", prefix: [] }],
    az: [{ exe: "C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2\\python.exe", prefix: ["-I", "-m", "azure.cli"] }],
    gcloud: [{ exe: "C:\\Program Files (x86)\\Google\\Cloud SDK\\google-cloud-sdk\\platform\\bundledpython\\python.exe", prefix: ["-I", "C:\\Program Files (x86)\\Google\\Cloud SDK\\google-cloud-sdk\\lib\\gcloud.py"] }],
  },
};
const hold = (s: string): never => { throw new OrbitError("HOLD", s); };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (o: Record<string, unknown>, names: string[]) => Object.keys(o).every(k => names.includes(k));
const clean = (v: unknown, max = 2048): v is string => typeof v === "string" && v.length <= max && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(v);
const path = (v: unknown): v is string => clean(v, 256) && (v === "" || /^(?:[A-Za-z_][A-Za-z0-9_-]*|[0-9]+)(?:\.(?:[A-Za-z_][A-Za-z0-9_-]*|[0-9]+))*$/.test(v)) && !v.split(".").some(x => ["__proto__", "constructor", "prototype"].includes(x));
const absolute = (p: string) => isAbsolute(p) || win32.isAbsolute(p);
const fileArgument = (v: string) => /^\s*@/.test(v) || /(?:fileb?|https?):\/\//i.test(v);
function hasShape(input: Record<string, unknown>): boolean {
  return object(input.program) && typeof input.program.exe === "string" && Array.isArray(input.program.prefix) && input.program.prefix.every(p => typeof p === "string") &&
    Array.isArray(input.args) && input.args.every(a => typeof a === "string" || object(a) && keys(a, ["slot"]) && typeof a.slot === "string" && ["start", "end", "filter"].includes(a.slot)) &&
    object(input.slots) && Object.entries(input.slots).every(([k, v]) => object(v) && (k === "filter" ? typeof v.max === "number" && typeof v.fallback === "string" : typeof v.format === "string")) &&
    object(input.parse) && (input.parse.mode === "lines" || input.parse.mode === "json" && [input.parse.items, input.parse.time, input.parse.timeFormat, input.parse.message].every(v => typeof v === "string") && [input.parse.id, input.parse.next].every(v => v === undefined || typeof v === "string")) &&
    Array.isArray(input.env) && input.env.every(e => object(e) && typeof e.name === "string" && typeof e.field === "string");
}
/** 틀 인자에 AWS --profile(또는 --profile=…)이 있는가. */
export const hasProfile = (spec: TemplateSpec): boolean => spec.args.some(a => typeof a === "string" && a.split("=")[0] === "--profile");
export function programProblem(spec: TemplateSpec): string | null {
  const { exe, prefix } = spec.program;
  const name = typeof exe === "string" ? basename(exe.replaceAll("\\", "/")).toLowerCase() : "";
  if (!clean(exe, 512) || !exe || exe.startsWith("-") || /\.(?:cmd|bat)$/i.test(exe) || (!absolute(exe) && /[\\/]/.test(exe))) return "셸 없이 실행할 실제 파일만 허용해요(.cmd/.bat 금지)";
  if (!Array.isArray(prefix) || prefix.length > 4 || !prefix.every(p => clean(p, 512))) return "진입 인자가 올바르지 않아요";
  // Windows 에서 UNC 경로는 찾기·실행만으로 바깥 SMB 연결(자격 전송)을 연다 - 이 PC 의 파일이나 CLI 이름만(Codex 델타9).
  if (networkPath(exe) || prefix.some(networkPath)) return "네트워크(UNC)·장치 경로는 허용하지 않아요 - 이 PC 의 파일 경로나 CLI 이름만 써요";
  if (/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/.test(name)) {
    if (prefix[0] !== "-I") return "python 진입은 격리 모드 -I 가 필요해요";
    if (spec.cli === "az" && JSON.stringify(prefix) === JSON.stringify(["-I", "-m", "azure.cli"])) return null;
    if (spec.cli === "gcloud" && prefix.length === 2 && absolute(prefix[1]!) && /[\\/]lib[\\/]gcloud\.py$/i.test(prefix[1]!)) return null;
    return "확인된 클라우드 python 진입점만 허용해요";
  }
  if (prefix.length || ![spec.cli, `${spec.cli}.exe`, `${spec.cli}.com`].includes(name)) return "CLI 와 실제 실행 파일·진입점이 맞지 않아요";
  return null;
}
export function checkTemplate(input: unknown): TemplateCheck {
  const items: TemplateCheck["items"] = [];
  const add = (rule: string, ok: boolean, reason: string) => items.push({ rule, ok, reason });
  if (!object(input) || !keys(input, ["cli", "program", "args", "slots", "parse", "env"]) || typeof input.cli !== "string" || !Object.hasOwn(READ_VERBS, input.cli) || !object(input.program) || !keys(input.program, ["exe", "prefix"]) || !hasShape(input)) return { ok: false, items: [{ rule: "shape", ok: false, reason: "템플릿의 필수 칸·종류를 확인하세요" }] };
  const spec = input as unknown as TemplateSpec;
  try {
    const p = programProblem(spec); add("program", p === null, p ?? "셸 없는 진입점 고정");
    const verb = READ_VERBS[spec.cli].find(words => words.every((w, i) => spec.args[i] === w));
    add("read-verb", !!verb, verb ? "공식 문서의 읽기 동사" : "확인된 읽기 동사가 없어요");
    let argsOk = spec.args.length <= 128 && spec.args.length > 0;
    const used = new Set<string>();
    spec.args.forEach((a, i) => {
      if (typeof a === "string") {
        argsOk &&= clean(a) && !fileArgument(a);
        if (i >= (verb?.length ?? 0) && a.startsWith("-")) argsOk &&= FLAGS[spec.cli].includes(a.split("=")[0]!);
      } else if (object(a) && keys(a, ["slot"]) && ["start", "end", "filter"].includes(String(a.slot))) {
        const prev = spec.args[i - 1];
        argsOk &&= typeof prev === "string" && (SLOT_FLAGS[spec.cli][a.slot as keyof typeof spec.slots] ?? []).includes(prev) && !!spec.slots[a.slot as keyof typeof spec.slots];
        used.add(String(a.slot));
      } else argsOk = false;
    });
    add("arguments", argsOk, argsOk ? "인자·칸 위치·옵션 상한 통과" : "금지 옵션·파일 인자·칸 위치 또는 크기가 잘못됐어요");
    let slotsOk = keys(spec.slots, ["start", "end", "filter"]);
    for (const [key, value] of Object.entries(spec.slots as Record<string, unknown>)) {
      slotsOk &&= used.has(key) && object(value);
      if (!object(value)) continue;
      if (key === "filter") {
        slotsOk &&= keys(value, ["max", "fallback"]) && Number.isInteger(value.max) && Number(value.max) >= 1 && Number(value.max) <= FILTER_MAX;
        try { filterValue(value.fallback, Number(value.max)); } catch { slotsOk = false; }
      } else slotsOk &&= keys(value, ["format"]) && ["epoch-ms", "epoch-s", "iso"].includes(String(value.format));
    }
    add("slots", slotsOk, slotsOk ? "칸 스키마 통과" : "칸 스키마·기본 필터가 잘못됐어요");
    const parse = spec.parse;
    const parseOk = parse.mode === "lines" ? keys(parse, ["mode"]) : parse.mode === "json" && keys(parse, ["mode", "items", "time", "timeFormat", "message", "id", "next"]) && [parse.items, parse.time, parse.message, ...(parse.id === undefined ? [] : [parse.id]), ...(parse.next === undefined ? [] : [parse.next])].every(path) && (parse.next === undefined || parse.next !== "") && ["epoch-ms", "epoch-s", "iso"].includes(String(parse.timeFormat));
    add("parse", parseOk, parseOk ? "해석 방식 고정" : "JSON 점 경로·시각 형식이 잘못됐어요");
    const paginationOk = spec.cli !== "aws" || parse.mode === "json" && (spec.args[1] === "get-log-events" ? parse.next === "nextForwardToken" && spec.args.includes("--start-from-head") : parse.next === "nextToken");
    add("pagination", paginationOk, paginationOk ? "남은 페이지 확인 경로 고정" : "AWS 로그 템플릿은 JSON next 경로가 필요해요(filter-log-events: nextToken, get-log-events: nextForwardToken + --start-from-head)");
    const names = new Set<string>();
    const envOk = spec.env.length <= 3 && spec.env.every(e => object(e) && keys(e, ["name", "field"]) && typeof e.name === "string" && !names.has(e.name) && (names.add(e.name), true) && Object.hasOwn(KEY_ENV[spec.cli], e.name) && KEY_ENV[spec.cli][e.name] === e.field && SECRET_FIELDS.includes(e.field));
    add("environment", envOk, envOk ? "자식 전용 자격 이름 허용 목록" : "허용되지 않은 자격 환경 이름이에요");
    // ORB-298 Codex r1: AWS CLI 는 --profile 이 있으면 환경 키를 버리고 그 프로필 자격을 쓴다 - 금고 키(env 매핑) 틀에는 넣지 못한다.
    const profileOk = !(spec.env.length > 0 && hasProfile(spec)); // GUARD:orb298-keys-profile
    add("profile", profileOk, profileOk ? "자격 출처 하나" : "시크릿 저장소 키 템플릿에는 --profile 을 넣을 수 없어요 - 프로필이 시크릿 저장소 키 대신 쓰여요");
  } catch { add("shape", false, "템플릿의 값 모양을 확인하세요"); }
  return { ok: items.every(i => i.ok), items };
}
export function requireTemplate(spec: unknown): asserts spec is TemplateSpec {
  const result = checkTemplate(spec);
  if (!result.ok) hold(`명령 템플릿 거절 - ${result.items.find(x => !x.ok)?.reason ?? "모양 오류"}`);
}
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (object(v)) return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
export const templateHash = (spec: TemplateSpec): string => createHash("sha256").update(canonical(spec)).digest("hex");
function filterValue(v: unknown, max: number): string {
  if (typeof v !== "string") return hold("칸 값 거절 - 필터는 글자여야 해요");
  if (v.startsWith("-")) return hold("칸 값 거절 - 필터는 - 로 시작할 수 없어요"); // GUARD:slot-dash
  if (fileArgument(v)) return hold("칸 값 거절 - 파일·URL 인자를 쓸 수 없어요"); // GUARD:slot-file
  if (!clean(v, max) || !/^[A-Za-z0-9\s_.:/=<>!"'(){}\[\]*?+|,$@%-]*$/.test(v)) return hold("칸 값 거절 - 필터 길이·문자를 확인하세요");
  return v;
}
export function fillSlots(spec: TemplateSpec, values: SlotValues): string[] {
  return spec.args.map(a => {
    if (typeof a === "string") return a;
    if (a.slot === "filter") return filterValue(values.filter ?? spec.slots.filter?.fallback, spec.slots.filter?.max ?? 0);
    const value = values[a.slot];
    let ms: number;
    if (typeof value === "number") ms = value;
    else if (typeof value === "string" && /^\d{1,16}$/.test(value)) ms = Number(value);
    else if (typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) ms = Date.parse(value);
    else return hold("칸 값 거절 - 시간은 epoch 밀리초 또는 ISO UTC 여야 해요");
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 8640000000000000) return hold("칸 값 거절 - 시각 범위를 확인하세요");
    switch (spec.slots[a.slot]?.format) {
      case "epoch-ms": return String(ms);
      case "epoch-s": return String(Math.floor(ms / 1000));
      case "iso": return new Date(ms).toISOString();
      default: return hold("칸 값 거절 - 시각 형식이 없어요");
    }
  });
}
function atPath(value: unknown, p: string): unknown {
  return p === "" ? value : p.split(".").reduce<unknown>((v, k) => v !== null && typeof v === "object" && Object.hasOwn(v, k) ? (v as Record<string, unknown>)[k] : undefined, value);
}
export function parseOutputPage(spec: TemplateSpec, stdout: string): { events: { id: string; text: string; at: string }[]; next?: string } {
  const bad = (why: string): never => hold(`못 읽음 - ${why}`);
  if (Buffer.byteLength(stdout) > 256 * 1024) return bad("출력 상한 초과");
  const p = spec.parse;
  if (p.mode === "lines") {
    const lines = stdout.split(/\r?\n/).filter(Boolean);
    if (lines.length > 1000 || lines.some(x => x.length > 16000)) return bad("로그 줄 상한 초과");
    return { events: lines.map((text, i) => ({ id: createHash("sha256").update(`${i}:${text}`).digest("hex"), text, at: "" })) };
  }
  let json: unknown; try { json = JSON.parse(stdout); } catch { return bad("JSON 응답이 온전하지 않아요"); }
  const next = p.next === undefined ? undefined : atPath(json, p.next);
  if (next !== undefined && next !== null && (typeof next !== "string" || !clean(next, 8192) || next.startsWith("-") || fileArgument(next))) return bad("남은 페이지 토큰 모양을 확인하지 못했어요");
  if (spec.cli === "aws" && spec.args[1] === "get-log-events" && !next) return bad("남은 페이지의 전진 토큰을 확인하지 못했어요");
  const rows = atPath(json, p.items);
  if (!Array.isArray(rows)) return bad("items 경로가 배열이 아니에요");
  if (rows.length > 1000) return bad("이벤트 상한(1000) 초과");
  const events = rows.map(row => {
    const text = atPath(row, p.message); const time = atPath(row, p.time); const id = p.id === undefined ? undefined : atPath(row, p.id);
    if (typeof text !== "string" || text.length > 16000) return bad("메시지 필드가 없거나 상한 초과");
    const ms = p.timeFormat === "iso" ? typeof time === "string" ? Date.parse(time) : NaN : typeof time === "number" ? time * (p.timeFormat === "epoch-s" ? 1000 : 1) : NaN;
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 8640000000000000) return bad("시각 필드를 해석하지 못했어요");
    if (p.id !== undefined && (typeof id !== "string" || id.length > 512)) return bad("id 필드가 없거나 상한 초과");
    const at = new Date(ms).toISOString();
    return { id: typeof id === "string" ? id : createHash("sha256").update(at + text).digest("hex"), text, at };
  });
  return { events, ...(typeof next === "string" && next ? { next } : {}) };
}
export function parseOutput(spec: TemplateSpec, stdout: string, requestedToken?: string): { id: string; text: string; at: string }[] {
  const page = parseOutputPage(spec, stdout);
  if (page.next && !(spec.cli === "aws" && spec.args[1] === "get-log-events" && page.next === requestedToken)) hold("못 읽음 - 남은 페이지가 있어요. 시간 창을 좁히거나 limit 을 조정해 주세요");
  return page.events;
}
