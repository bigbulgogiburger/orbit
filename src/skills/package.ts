// 스킬 꾸러미의 형식·해시·파일 경계. 자료를 읽고 보관할 뿐 실행하지 않는다(ORB-132).
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { OrbitError, text } from "../core/errors.ts";
import { maskSecrets, secretValues } from "../runner/secrets.ts";

export const SKILL_NAME = /^[a-z0-9-]{1,64}$/;
export const MAX_SKILL_BYTES = 24 * 1024;
export const MAX_FILE_BYTES = 64 * 1024;
export const MAX_PACKAGE_BYTES = 256 * 1024;
export const MAX_PACKAGE_FILES = 32;
export type ParsedSkill = { name: string; description: string; compatibility?: string; license?: string; allowedTools?: string; metadata?: Record<string, string>; body: string };
/** code·asset 은 실행도 두뇌 자료 주입도 하지 않는다. reference 만 자료로 붙는다. */
export type SkillFileRole = "skill" | "evals" | "reference" | "code" | "asset" | "other";
export type SkillFile = { path: string; content: string; size: number; sha256: string; role: SkillFileRole };
// Agent Skills 규격(agentskills.io/specification)의 머리말 키. allowed-tools 는 글로 보관만 하고 어떤 권한도 주지 않는다.
const HEAD_KEYS = ["name", "description", "compatibility", "license", "allowed-tools", "metadata"];
const HEAD_KEYS_TEXT = "받는 키는 name, description, license, compatibility, allowed-tools 와 metadata 예요";
const CODE_EXT = /\.(?:py|pyw|sh|bash|zsh|fish|ps1|psm1|bat|cmd|vbs|js|mjs|cjs|ts|mts|cts|jsx|tsx|rb|pl|php|lua|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|r|jl|exe|dll|so|dylib)$/i;
/** 규격은 아무 파일·폴더나 허용한다. 실행 코드(scripts/·실행 확장자·#!)와 assets/ 는 자료로 붙이지 않고, 폴더 안 문서 글만 참고 글이다. */
export function skillFileRole(path: string, content = ""): SkillFileRole {
  if (path === "SKILL.md") return "skill";
  if (path === "evals/evals.json") return "evals";
  const top = path.split("/")[0];
  if (top === "scripts" || CODE_EXT.test(path) || content.startsWith("#!")) return "code";
  if (top === "assets") return "asset";
  if (path.includes("/") && top !== "evals" && /\.(?:md|markdown|txt|rst)$/i.test(path)) return "reference";
  return "other";
}
export type SkillPackage = { parsed: ParsedSkill; files: SkillFile[]; hash: string };
export const sha = (b: Buffer | string): string => `sha256:${createHash("sha256").update(b).digest("hex")}`;
function bad(message: string): never { throw new OrbitError("BAD_INPUT", message); }
function noSecrets(value: string, env: NodeJS.ProcessEnv, message: string): void {
  if (maskSecrets(value, secretValues(env)) !== value) bad(message);
}

function yamlScalar(raw: string): string {
  const v = raw.trim();
  let value: unknown;
  if (v.startsWith('"')) {
    try { value = JSON.parse(v); } catch { bad("YAML 큰따옴표 값을 읽지 못했어요"); }
  } else if (v.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(v)) bad("YAML 작은따옴표 값을 읽지 못했어요");
    value = v.slice(1, -1).replace(/''/g, "'");
  } else {
    if (v === "" || /^[\[\]{}&*!|>@`%?,:#-]/.test(v) || /:\s|\s#/.test(v) || /^(?:null|true|false|~|[-+]?\d+(?:\.\d+)?)$/i.test(v)) bad("YAML 값은 한 줄 문자열이어야 해요. 여러 줄 값이나 앵커, 태그는 쓸 수 없어요");
    value = v;
  }
  if (typeof value !== "string") bad("YAML 값은 문자열이어야 해요");
  return value;
}

/**
 * 틀린 머리말 키 이름을 짚는다(ORB-263, K-14, YAML·JSON 공통) - 키 이름만 보이고 값은 넣지 않는다.
 * 토큰처럼 생긴 키 이름은 같은 비밀 판정(noSecrets)으로 가린다(비밀이 오류 문구로 새지 않게).
 */
function unknownHeadKey(name: string, env: NodeJS.ProcessEnv): never {
  const raw = (name.length > 40 ? `${name.slice(0, 40)}…` : name).replace(/[^\p{L}\p{N}_.…-]/gu, "?");
  let key: string | null = raw;
  // 자르기 전 전체 키를 실제 환경 비밀로도 본다 - JSON 머리말은 \u 로 감춘 비밀이 해석 뒤에야 드러난다(묶음 리뷰).
  try { noSecrets(name, env, ""); noSecrets(raw, env, ""); } catch { key = null; }
  const head = key === null ? "머리말에 받지 않는 키가 있어요. 비밀처럼 보여서 키 이름은 가렸어요" : `머리말에 받지 않는 키가 있어요: ${key}`;
  bad(`${head}. ${HEAD_KEYS_TEXT}`);
}

/** 1줄 문자열 값 + metadata(같은 깊이로 들여 쓴 '키: 값' 한 단)만인 YAML 부분집합. JSON 인용 또는 YAML 작은따옴표, 평문만 받는다. */
function yamlHead(raw: string, env: NodeJS.ProcessEnv): Record<string, string | Record<string, string>> {
  const out: Record<string, string | Record<string, string>> = Object.create(null);
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "" || /^#/.test(line)) continue;
    const m = /^([a-z-]+):[ \t]*(.*)$/.exec(line);
    const key = /^([^:\s]+):/.exec(line)?.[1] ?? "";
    if (m === null && key === "") bad(`머리말 줄은 '키: 값' 모양이어야 해요. ${HEAD_KEYS_TEXT}`);
    if (m === null || !HEAD_KEYS.includes(m[1]!)) unknownHeadKey(key, env);
    if (Object.hasOwn(out, m[1]!)) bad(`머리말에 같은 키가 두 번 있어요: ${m[1]} - 키마다 한 번만 적어 주세요`);
    if (m[1] !== "metadata") { out[m[1]!] = yamlScalar(m[2]!); continue; }
    if (m[2]!.trim() !== "") bad("metadata 는 다음 줄부터 들여 쓴 '키: 값' 묶음이어야 해요");
    const map: Record<string, string> = Object.create(null);
    const indent = /^( +)\S/.exec(lines[i + 1] ?? "")?.[1] ?? "";
    while (indent !== "" && lines[i + 1]?.startsWith(" ")) {
      const next = lines[++i]!;
      const e = /^([A-Za-z0-9_.-]{1,64}):[ \t]*(.*)$/.exec(next.slice(indent.length));
      if (!next.startsWith(indent) || next[indent.length] === " " || e === null || Object.hasOwn(map, e[1]!)) bad("metadata 는 같은 깊이로 들여 쓴 '키: 값' 한 단만, 키마다 한 번 받아요");
      map[e[1]!] = yamlScalar(e[2]!);
    }
    out.metadata = map;
  }
  return out;
}

function normalizedText(raw: unknown, path: string, env: NodeJS.ProcessEnv, max: number): string {
  if (typeof raw !== "string") bad(`${path}: UTF-8 글 파일만 받아요. 바이너리 파일은 안 돼요`);
  // JS 입력의 짝 없는 surrogate 도 UTF-8 왕복에서 손실되므로 거절한다.
  if (Buffer.from(raw, "utf8").toString("utf8") !== raw) bad(`${path}: 온전한 UTF-8 글이 아니에요`);
  const t = raw.replace(/\r\n/g, "\n");
  if (Buffer.byteLength(t) > max) bad(`${path}: ${max / 1024}KB 이하여야 해요`);
  text(t, path, { min: 0, max, multiline: true });
  noSecrets(t, env, `${path}: 비밀이 들어 있어요 - 비밀은 스킬에 넣지 않아요`);
  return t;
}

export function parseSkillMd(raw: string, env: NodeJS.ProcessEnv): ParsedSkill {
  const t = normalizedText(raw, "SKILL.md", env, MAX_SKILL_BYTES);
  const legacy = t.startsWith("---json\n");
  if (!legacy && !t.startsWith("---\n")) bad("SKILL.md 는 '---' 줄(YAML) 또는 '---json' 줄로 시작해야 해요");
  const start = legacy ? 8 : 4;
  const close = t.indexOf("\n---\n", start);
  if (close < 0) bad("머리말을 닫는 '---' 줄과 본문이 필요해요");
  let head: unknown;
  if (legacy) {
    try { head = JSON.parse(t.slice(start, close)); } catch { bad("머리말이 JSON 이 아니에요"); }
  } else head = yamlHead(t.slice(start, close), env);
  if (typeof head !== "object" || head === null || Array.isArray(head)) bad("머리말은 객체여야 해요");
  const h = head as Record<string, unknown>;
  for (const k of Object.keys(h)) if (!HEAD_KEYS.includes(k)) unknownHeadKey(k, env);
  for (const value of Object.values(h)) if (typeof value === "string") noSecrets(value, env, "SKILL.md: 머리말 값에 비밀이 들어 있어요");
  if (typeof h.name !== "string" || !SKILL_NAME.test(h.name)) bad("스킬 이름은 영어 소문자·숫자·- 로 1~64자여야 해요");
  const description = text(h.description, "스킬 설명", { max: 1024 });
  const optional = (v: unknown, label: string, max: number): string | undefined => v === undefined ? undefined : text(v, label, { max });
  const compatibility = optional(h.compatibility, "스킬 호환성", MAX_SKILL_BYTES);
  const license = optional(h.license, "스킬 라이선스", 500);
  const allowedTools = optional(h["allowed-tools"], "스킬 allowed-tools", 1000);
  let metadata: Record<string, string> | undefined;
  if (h.metadata !== undefined) {
    if (typeof h.metadata !== "object" || h.metadata === null || Array.isArray(h.metadata)) bad("metadata 는 문자열 값 묶음이어야 해요");
    const entries = Object.entries(h.metadata);
    if (entries.length < 1 || entries.length > 32) bad("metadata 는 1~32개 키여야 해요");
    metadata = Object.create(null) as Record<string, string>;
    for (const [k, v] of entries) {
      // 비밀 검사가 먼저다 - 키가 오류 문구에 실리지 않게 이름표에도 키를 쓰지 않는다.
      noSecrets(k, env, "SKILL.md: metadata 에 비밀이 들어 있어요");
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(k)) bad("metadata 키 모양이 틀려요");
      if (typeof v === "string") noSecrets(v, env, "SKILL.md: metadata 에 비밀이 들어 있어요");
      metadata[k] = text(v, "metadata 값", { max: 500 });
    }
  }
  const body = text(t.slice(close + 5).trim(), "스킬 본문", { max: MAX_SKILL_BYTES, multiline: true });
  return { name: h.name, description, ...(compatibility === undefined ? {} : { compatibility }), ...(license === undefined ? {} : { license }), ...(allowedTools === undefined ? {} : { allowedTools }), ...(metadata === undefined ? {} : { metadata }), body };
}

export function extractSkillMd(answer: string): string {
  const t = answer.replace(/\r\n/g, "\n");
  const m = /^(?:---json|---)\n/m.exec(t);
  if (m === null) return t;
  return `${t.slice(m.index).trimEnd().replace(/\n`{3,}$/, "")}\n`;
}

function checkPath(path: unknown, env: NodeJS.ProcessEnv): asserts path is string {
  if (typeof path !== "string") bad("꾸러미 경로는 상대 경로 글이어야 해요");
  noSecrets(path, env, "꾸러미 경로에 비밀이 들어 있어요");
  const bits = path.split("/");
  if (bits.length > 4 || bits.some((b) => !/^[A-Za-z0-9._-]{1,64}$/.test(b) || b === "." || b === "..")) bad("꾸러미 경로 모양 또는 깊이가 틀려요");
}

function checkEvals(content: string, name: string): void {
  let v: unknown;
  try { v = JSON.parse(content); } catch { bad("evals/evals.json: JSON 이 아니에요"); }
  const obj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
  const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === "string");
  if (!obj(v) || Object.keys(v).some((k) => !["skill_name", "evals"].includes(k)) || v.skill_name !== name || !Array.isArray(v.evals)) bad("evals/evals.json: skill_name·evals 모양이 틀려요");
  const ids = new Set<number>();
  for (const e of v.evals) {
    if (!obj(e) || Object.keys(e).some((k) => !["id", "prompt", "expected_output", "files", "expectations"].includes(k)) || typeof e.id !== "number" || !Number.isSafeInteger(e.id) || e.id < 0 || ids.has(e.id) || typeof e.prompt !== "string" || e.prompt.trim() === "" || (e.expected_output !== undefined && typeof e.expected_output !== "string") || (e.files !== undefined && !strings(e.files)) || (e.expectations !== undefined && !strings(e.expectations))) bad("evals/evals.json: eval 항목 모양 또는 id 가 틀려요");
    ids.add(e.id);
  }
}

export function parseSkillPackage(input: { text?: unknown; files?: unknown }, env: NodeJS.ProcessEnv): SkillPackage {
  if (input.text !== undefined && input.files !== undefined) bad("text 와 files 는 함께 주지 않아요");
  const entries: unknown = input.files === undefined ? [{ path: "SKILL.md", content: input.text }] : input.files;
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_PACKAGE_FILES) bad("꾸러미는 1~32개 파일이어야 해요");
  const seen = new Map<string, string>();
  let total = 0;
  const files: SkillFile[] = entries.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) bad("꾸러미 파일은 path·content 객체여야 해요");
    const e = entry as Record<string, unknown>;
    if (Object.keys(e).some((k) => k !== "path" && k !== "content")) bad("꾸러미 파일에는 path·content 만 받아요");
    checkPath(e.path, env);
    const path = e.path;
    const bits = path.split("/");
    for (let i = 1; i <= bits.length; i++) {
      const prefix = bits.slice(0, i).join("/");
      const key = prefix.toLowerCase();
      if (seen.has(key) && (seen.get(key) !== prefix || i === bits.length)) bad("꾸러미 경로가 중복되거나 대소문자만 달라요");
      seen.set(key, prefix);
    }
    const content = normalizedText(e.content, path, env, path === "SKILL.md" ? MAX_SKILL_BYTES : MAX_FILE_BYTES);
    const size = Buffer.byteLength(content);
    total += size;
    if (total > MAX_PACKAGE_BYTES) bad("꾸러미 합은 256KB 이하여야 해요");
    return { path, content, size, sha256: sha(content), role: skillFileRole(path, content) };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  // 파일과 디렉터리가 같은 경로를 차지하는 입력도 디스크에 쓰기 전에 거절한다.
  for (const f of files) if (files.some((g) => g.path.startsWith(`${f.path}/`))) bad("파일 경로가 다른 파일의 디렉터리예요");
  const main = files.find((f) => f.path === "SKILL.md");
  if (main === undefined) bad("꾸러미에 SKILL.md 가 필요해요");
  const parsed = parseSkillMd(main.content, env);
  const evals = files.find((f) => f.path === "evals/evals.json");
  if (evals !== undefined) checkEvals(evals.content, parsed.name);
  const hash = files.length === 1 ? main.sha256 : sha(files.map((f) => `${f.path}\0${f.sha256.slice(7)}\n`).join(""));
  return { parsed, files, hash };
}

/** resolve 경계와 각 기존 조각의 lstat 를 함께 검사한다. 끊어진 링크도 없는 파일로 보지 않는다. */
export function checkedPath(root: string, target: string): string {
  const base = resolve(root);
  const path = resolve(target);
  const rel = relative(base, path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`) || resolve(base, rel) !== path) bad("스킬 저장 경계를 벗어난 경로예요");
  let p = base;
  for (const part of ["", ...rel.split(sep).filter(Boolean)]) {
    if (part !== "") p = join(p, part);
    try { if (lstatSync(p).isSymbolicLink()) bad("스킬 파일·폴더의 심볼릭 링크·정션은 받지 않아요"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  return path;
}

export function diskExists(path: string): boolean {
  try { lstatSync(path); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
}

export function readSkillPackage(path: string, env: NodeJS.ProcessEnv): SkillPackage {
  // 상위 폴더의 별칭은 풀되, 꾸러미 자체와 안쪽 링크는 lstat 로 계속 거절한다.
  path = join(realpathSync(dirname(resolve(path))), basename(resolve(path)));
  const entries: { path: string; content: string }[] = [];
  let total = 0;
  const read = (file: string, rel: string): void => {
    const st = lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) bad(`${rel}: 글 파일만 받아요. 링크나 정션은 안 돼요`);
    if (st.size > (rel === "SKILL.md" ? MAX_SKILL_BYTES : MAX_FILE_BYTES) || entries.length >= MAX_PACKAGE_FILES || total + st.size > MAX_PACKAGE_BYTES) bad("꾸러미 파일 수·바이트 한도를 넘었어요");
    const bytes = readFileSync(file);
    total += bytes.length;
    let content: string;
    try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { bad(`${rel}: 온전한 UTF-8 글 파일이 아니에요. 바이너리 파일은 안 돼요`); }
    entries.push({ path: rel, content });
  };
  const walk = (dir: string, prefix: string): void => {
    checkedPath(path, dir);
    const names = readdirSync(dir);
    // 해시는 파일만 묶는다 - 해시에 안 잡히는 빈 폴더는 받지 않는다.
    if (names.length === 0) bad(`${prefix || "꾸러미"}: 빈 폴더는 받지 않아요`);
    for (const name of names) {
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      noSecrets(rel, env, "꾸러미 경로에 비밀이 들어 있어요");
      const file = join(dir, name);
      const st = lstatSync(file);
      if (st.isSymbolicLink()) bad("스킬 파일·폴더의 심볼릭 링크·정션은 받지 않아요");
      checkPath(rel, env);
      if (st.isDirectory()) walk(file, rel); else read(file, rel);
    }
  };
  checkedPath(dirname(path), path);
  if (lstatSync(path).isDirectory()) walk(path, ""); else read(path, "SKILL.md");
  return parseSkillPackage({ files: entries }, env);
}

/** 배타 예약 → 임시 폴더 완성 → rename. 실패하면 이번 쓰기의 임시 자료만 치운다. */
export function writeSkillPackage(root: string, target: string, pack: SkillPackage): void {
  checkedPath(root, target);
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const claim = `${target}.claim`;
  checkedPath(root, claim);
  try { mkdirSync(claim, { mode: 0o700 }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new OrbitError("CONFLICT", "같은 꾸러미 자리가 이미 예약되어 있어요"); throw e; }
  let temp: string | null = null;
  try {
    if (diskExists(target)) throw new OrbitError("CONFLICT", "같은 꾸러미 폴더가 이미 있어요");
    temp = mkdtempSync(join(dirname(target), `.tmp-${randomBytes(6).toString("hex")}-`));
    for (const f of pack.files) {
      const dest = checkedPath(temp, join(temp, ...f.path.split("/")));
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      writeFileSync(dest, f.content, { flag: "wx", mode: 0o600 });
    }
    checkedPath(root, target);
    if (diskExists(target)) throw new OrbitError("CONFLICT", "같은 꾸러미 폴더가 이미 있어요");
    renameSync(temp, target);
    temp = null;
  } finally {
    if (temp !== null) rmSync(checkedPath(root, temp), { recursive: true, force: true });
    rmSync(checkedPath(root, claim), { recursive: true, force: true });
  }
}
