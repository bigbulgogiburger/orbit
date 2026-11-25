import { safeDecode } from "./route.ts";

// Clipboard text is data. These readers never execute it or return the original text.
export const PASTE_LIMIT = 64 * 1024;
export type PasteError = { error: "private-key" | "too-long" };
type Parsed<T> = T | PasteError | null;

const invisiblePoints = new Set([0x00ad, 0x115f, 0x1160, 0x180e, 0x3164, 0xfeff, 0xffa0]);
function stripInvisible(text: string): string {
  return text.replace(/\P{ASCII}/gu, char => {
    const code = char.charCodeAt(0);
    return invisiblePoints.has(code) || (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) || (code >= 0x2060 && code <= 0x206f) ? "" : char;
  });
}

function hasControl(text: string, allowed = ""): boolean {
  for (const [char] of text.matchAll(/\p{Cc}/gu)) {
    if (!allowed.includes(char)) return true;
  }
  return false;
}

export function hasJenkinsCredentials(text: string): boolean {
  return text.length <= PASTE_LIMIT && /^https?:[\/\\]*[^/?#]*@/i.test(stripInvisible(text).trim());
}
export function pasteError(text: string): PasteError | null {
  if (text.length > PASTE_LIMIT) return { error: "too-long" };
  if (/-----BEGIN[ \t]+(?:[A-Z0-9]+[ \t]+)*PRIVATE[ \t]+KEY-----/i.test(stripInvisible(text))) return { error: "private-key" };
  return null;
}

export type SshFields = { host?: string; user?: string; port?: number; identityFile?: string };
export type SshCommand = SshFields & { host: string; unknownOptions: string[]; unsupported: string[] };
export type SshHost = SshFields & { alias: string; proxyJump?: string };
export type SshConfig = { hosts: SshHost[]; unsupported: string[] };

function words(text: string): string[] | null {
  const out: string[] = [];
  let word = "", quote = "", started = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === quote) { quote = ""; continue; }
    if (!quote && (c === '"' || c === "'")) { quote = c; started = true; continue; }
    if (!quote && (c === " " || c === "\t")) {
      if (started) out.push(word);
      word = ""; started = false;
      continue;
    }
    // Backslashes before ordinary letters are part of Windows paths.
    const next = text[i + 1];
    if (c === "\\" && quote !== "'" && next && (next === quote || (!quote && /[ \t'"]/.test(next)))) {
      word += next; i++;
    } else word += c;
    started = true;
  }
  if (quote) return null;
  if (started) out.push(word);
  return out;
}

const hostWord = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,252}$/;
const userWord = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const pathWord = /^(?:[A-Za-z]:[\\/]|~\/|\/|[A-Za-z0-9_.])[A-Za-z0-9_. /\\:-]{1,390}$/;
const portOf = (text: string): number | undefined =>
  /^\d{1,5}$/.test(text) && Number(text) >= 1 && Number(text) <= 65535 ? Number(text) : undefined;

function hostOf(text: string): string | undefined {
  if (hostWord.test(text)) return text;
  const v6 = /^\[([0-9a-f:.]+)\]$/i.exec(text)?.[1];
  if (!v6) return undefined;
  try { new URL(`http://[${v6}]`); return v6; } catch { return undefined; }
}

function destination(text: string, allowPort = false): (SshFields & { host: string }) | null {
  const m = /^(?:([^@]+)@)?(\[[^\]]+\]|[^:@/]+)(?::(\d+))?$/.exec(text);
  if (!m) return null;
  const [, user, address, digits] = m;
  const host = hostOf(address!);
  const port = digits === undefined ? undefined : portOf(digits);
  if (!host || (user !== undefined && !userWord.test(user)) || (digits !== undefined && (!allowPort || port === undefined))) return null;
  return { host, ...(user ? { user } : {}), ...(port !== undefined ? { port } : {}) };
}

function setField(fields: SshFields, key: string, value: string): boolean {
  switch (key) {
    case "hostname": {
      const host = hostOf(value.includes(":") && !value.startsWith("[") ? `[${value}]` : value);
      if (!host || (fields.host !== undefined && fields.host !== host)) return false;
      fields.host = host;
      return true;
    }
    case "user":
      if (!userWord.test(value) || (fields.user !== undefined && fields.user !== value)) return false;
      fields.user = value;
      return true;
    case "port": {
      const port = portOf(value);
      if (port === undefined || (fields.port !== undefined && fields.port !== port)) return false;
      fields.port = port;
      return true;
    }
    case "identityfile":
      if (!pathWord.test(value) || (fields.identityFile !== undefined && fields.identityFile !== value)) return false;
      fields.identityFile = value;
      return true;
    default: return false;
  }
}

const fieldNames = new Set(["hostname", "user", "port", "identityfile"]);
const unsupportedNames: ReadonlyMap<string, string> = new Map([
  ["proxyjump", "점프 호스트"], ["proxycommand", "프록시 명령"],
  ["localforward", "포트 포워딩"], ["remoteforward", "포트 포워딩"], ["dynamicforward", "포트 포워딩"],
  ["forwardagent", "에이전트 포워딩"], ["forwardx11", "X11 포워딩"],
]);
const optionNames = new Map(
  ("AddressFamily BatchMode BindAddress CheckHostIP Compression ConnectTimeout ControlMaster ControlPath ControlPersist " +
   "GlobalKnownHostsFile HostKeyAlias IdentitiesOnly LogLevel PasswordAuthentication PreferredAuthentications " +
   "PubkeyAuthentication ServerAliveInterval ServerAliveCountMax StrictHostKeyChecking UserKnownHostsFile")
    .split(" ").map(name => [name.toLowerCase(), name]),
);
function optionPair(s: string): [string, string] | null {
  const m = /^([a-z][a-z0-9]*)(?:[ \t]*=[ \t]*|[ \t]+)(.+)$/i.exec(s.trim());
  return m ? [m[1]!, m[2]!] : null;
}

// The same flag letter can consume an argument in one OpenSSH tool and be a switch in another.
const options = {
  ssh: { args: "BbcDEeFIiJLlmOoPpQRSWw", flags: "46AaCfGgKkMNnqsTtVvXxYy" },
  scp: { args: "cDFiJloPSX", flags: "346ABCOpqRrTv" },
  sftp: { args: "BbcDFiJloPRsSX", flags: "146aACfpqrv" },
};
type Tool = keyof typeof options;
const optionSupport: ReadonlyMap<string, string> = new Map([
  ["J", "점프 호스트"], ["L", "포트 포워딩"], ["R", "포트 포워딩"], ["D", "포트 포워딩"], ["W", "포트 포워딩"],
  ["A", "에이전트 포워딩"], ["X", "X11 포워딩"], ["Y", "X11 포워딩"],
]);

function scpDestination(token: string): ReturnType<typeof destination> {
  if (token.startsWith("scp://")) return uriDestination(token, "scp", true);
  if (/^[A-Za-z]:[\\/]/.test(token)) return null;
  const remote = /^((?:[^:@/]+@)?(?:\[[^\]]+\]|[^:/\\]+)):/.exec(token);
  return remote ? destination(remote[1]!) : null;
}
function uriDestination(token: string, scheme: Tool, pathAllowed = false): ReturnType<typeof destination> {
  const [authority, ...path] = token.slice(scheme.length + 3).split("/");
  if (!authority || (!pathAllowed && path.some(Boolean))) return null;
  return destination(authority, true);
}

export function parseSshCommand(text: string): Parsed<SshCommand> {
  const error = pasteError(text);
  if (error) return error;
  const line = text.trim();
  if (hasControl(line, "\t")) return null;
  const tokens = words(line);
  if (!tokens?.length) return null;
  const unknownOptions = new Set<string>();
  const unsupported = new Set<string>();
  const program = tokens[0]!.toLowerCase().replace(/\.exe$/, "");
  if (program !== "ssh" && program !== "scp" && program !== "sftp") {
    const target = line.startsWith("ssh://") ? uriDestination(line, "ssh") : line.includes("@") ? destination(line) : null;
    return target && { ...target, unknownOptions: [], unsupported: [] };
  }

  const fields: SshFields = {};
  let i = 1;
  for (; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "--") { i++; break; }
    if (!token.startsWith("-")) break;
    if (!/^-[A-Za-z0-9]/.test(token)) return null;
    for (let j = 1; j < token.length; j++) {
      const flag = token[j]!;
      if (!options[program].args.includes(flag)) {
        if (!options[program].flags.includes(flag) && (j !== 1 || token.length !== 2)) return null;
        const name = program === "ssh" ? optionSupport.get(flag) : undefined;
        if (name) unsupported.add(name);
        else unknownOptions.add("-" + flag);
        continue;
      }
      const arg = token.slice(j + 1) || tokens[++i];
      if (!arg || arg.startsWith("-")) return null;
      const field = flag === "i" ? "identityfile" : flag === "l" && program === "ssh" ? "user" :
        flag === (program === "ssh" ? "p" : "P") ? "port" : undefined;
      if (field) {
        if (!setField(fields, field, arg)) return null;
      } else if (flag === "o") {
        const pair = optionPair(arg);
        if (!pair) return null;
        const [name, value] = pair;
        const lower = name.toLowerCase();
        const support = unsupportedNames.get(lower);
        if (fieldNames.has(lower)) {
          if (!setField(fields, lower, value)) return null;
        } else if (support) unsupported.add(support);
        else {
          const known = optionNames.get(lower);
          unknownOptions.add(known ? "-o " + known : "-o");
        }
      } else if (flag === "J" || (program === "ssh" && optionSupport.has(flag))) {
        unsupported.add(optionSupport.get(flag)!);
      } else unknownOptions.add("-" + flag);
      break;
    }
  }

  const args = tokens.slice(i);
  const first = args[0];
  if (!first) return null;
  let target: ReturnType<typeof destination>;
  if (program === "scp") {
    if (args.length < 2) return null;
    const remote = args.filter(arg => arg.startsWith("scp://") || (!/^[A-Za-z]:[\\/]/.test(arg) && /^(?:[^:/\\]+|\[[^\]]+\]):/.test(arg)));
    if (remote.length !== 1) return null;
    target = scpDestination(remote[0]!);
  } else if (program === "sftp") {
    if (args.length !== 1) return null;
    target = first.startsWith("sftp://") ? uriDestination(first, "sftp", true) : scpDestination(first) ?? destination(first);
  } else target = first.startsWith("ssh://") ? uriDestination(first, "ssh") : destination(first);
  if (!target || (target.user && fields.user && target.user !== fields.user) ||
      (target.port !== undefined && fields.port !== undefined && target.port !== fields.port)) return null;
  return { ...target, ...fields, host: fields.host ?? target.host, unknownOptions: [...unknownOptions], unsupported: [...unsupported] };
}

export function parseSshConfig(text: string): Parsed<SshConfig> {
  const error = pasteError(text);
  if (error) return error;
  if (hasControl(text, "\t\r\n")) return null;
  const hosts: SshHost[] = [];
  const aliases = new Set<string>();
  const unsupported = new Set<string>();
  let active: SshHost[] = [];
  for (const line of text.split(/\r?\n/)) {
    const setting = line.trim();
    if (!setting || setting.startsWith("#")) continue;
    const pair = optionPair(setting);
    if (!pair) return null;
    const key = pair[0].toLowerCase();
    const tokens = words(pair[1]);
    if (!tokens) return null;
    const comment = tokens.findIndex(v => v.startsWith("#"));
    const values = comment === -1 ? tokens : tokens.slice(0, comment);
    if (key === "host") {
      if (values.length === 0) return null;
      active = [];
      if (values.some(v => /[?*!]/.test(v))) { unsupported.add("와일드카드 Host"); continue; }
      for (const alias of values) {
        if (!hostWord.test(alias) || aliases.has(alias.toLowerCase())) return null;
        aliases.add(alias.toLowerCase());
        const host = { alias };
        active.push(host);
        hosts.push(host);
      }
    } else if (key === "match") {
      unsupported.add("Match");
      active = [];
    } else if (key === "include") unsupported.add("Include");
    else if (key === "proxyjump") {
      if (values.length !== 1) return null;
      const jump = values[0]!;
      if (jump.toLowerCase() !== "none") {
        if (!jump.split(",").every(h => h.startsWith("ssh://") ? uriDestination(h, "ssh") : destination(h, true))) return null;
        unsupported.add("점프 호스트");
      }
      for (const host of active) {
        if (host.proxyJump !== undefined && host.proxyJump !== jump) return null;
        host.proxyJump = jump;
      }
    } else if (fieldNames.has(key) && active.length) {
      if (values.length !== 1 || !active.every(host => setField(host, key, values[0]!))) return null;
    } else if (unsupportedNames.has(key)) unsupported.add(unsupportedNames.get(key)!);
  }
  return hosts.length || unsupported.size ? { hosts, unsupported: [...unsupported] } : null;
}

export type JenkinsAddress = { endpoint: string; job?: string; removedCredentials: boolean };
const jenkinsPart = (v: string): boolean => /^[\w .-]+$/.test(v) && v !== "." && v !== ".." && v.trim() === v;
const knownJobSuffix = new Set(["build", "buildWithParameters", "configure", "console", "lastBuild", "lastSuccessfulBuild", "lastFailedBuild", "lastStableBuild", "lastCompletedBuild", "lastUnstableBuild", "ws", "api", "changes", "parameters", "disable", "enable"]);
const blueJobRoutes = new Set(["activity", "branches", "pull-requests", "detail", "pipeline"]);
export function parseJenkinsUrl(text: string): Parsed<JenkinsAddress> {
  const error = pasteError(text);
  if (error) return error;
  const value = stripInvisible(text).trim();
  if (value.includes("\\") || hasControl(value)) return null;
  const shape = /^https?:\/\/[^/?#\s]+(\/[^?#]*)?(?:[?#].*)?$/i.exec(value);
  if (!shape) return null;
  try {
    const address = new URL(value);
    const path = (shape[1] ?? "").replace(/^\/|\/$/g, "");
    const rawParts = path ? path.split("/") : [];
    const parts: string[] = [];
    for (const rawPart of rawParts) {
      const part = safeDecode(rawPart);
      if (!part || part === "." || part === ".." || part.includes("\\") || hasControl(part)) return null;
      parts.push(part);
    }
    const view = parts.indexOf("view");
    const blue = parts.findIndex((part, i) => part === "blue" && parts[i + 1] === "organizations");
    const firstJob = parts.indexOf("job");
    let base = rawParts.length;
    let jobs: string[] = [];
    if (blue !== -1 && (firstJob === -1 || blue < firstJob)) {
      if (parts[blue + 2] !== "jenkins" || !parts[blue + 3]) return null;
      const route = parts[blue + 4];
      if (route !== undefined && !blueJobRoutes.has(route)) return null;
      base = blue;
      jobs = parts[blue + 3]!.split("/");
    } else if (view !== -1 && (firstJob === -1 || view < firstJob)) {
      if (!parts[view + 1] || (firstJob !== -1 && firstJob !== view + 2)) return null;
      base = view;
    } else if (firstJob !== -1) base = firstJob;

    if (blue === -1 || base !== blue) {
      let i = firstJob;
      while (i !== -1 && parts[i] === "job") {
        if (!parts[i + 1]) return null;
        jobs.push(parts[i + 1]!);
        i += 2;
      }
      const suffix = parts[i];
      if (suffix && !knownJobSuffix.has(suffix) && !/^\d+$/.test(suffix)) return null;
    }
    const prefix = rawParts.slice(0, base);
    if (prefix.some(part => /%(?:2f|5c|2e)/i.test(part)) || !jobs.every(jenkinsPart)) return null;
    const endpoint = address.origin + (base ? "/" + prefix.join("/") : "");
    const job = jobs.join("/");
    if (endpoint.length > 1500 || job.length > 200) return null;
    const removedCredentials = !!(address.username || address.password);
    return { endpoint, ...(job ? { job } : {}), removedCredentials };
  } catch { return null; }
}

export type Fingerprint = { algorithm: "ED25519" | "ECDSA" | "RSA" | null; fingerprint: string };
export type HostFingerprints = { fingerprints: Fingerprint[]; legacyMd5: boolean };

export function findHostFingerprints(text: string): Parsed<HostFingerprints> {
  const error = pasteError(text);
  if (error) return error;
  const fingerprints = new Map<string, Fingerprint>();
  let legacyMd5 = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const entries = [...line.matchAll(/(?:^|[\s(])(SHA256:[A-Za-z0-9+/]{43}=?|(?:MD5:)?(?:[0-9a-f]{2}:){15}[0-9a-f]{2})(?=$|[\s)])/gi)];
    if (entries.length !== 1) continue;
    const entry = entries[0]!;
    const before = line.slice(0, entry.index).trim();
    const after = line.slice(entry.index + entry[0].length).trim();
    const labels = new Set([...`${before} ${after}`.matchAll(/(?<![\w.-])(?:ssh-)?(ED25519|ECDSA|RSA)(?:-sha2-\w+)?(?![\w.-])/gi)]
      .map(match => match[1]!.toUpperCase() as NonNullable<Fingerprint["algorithm"]>));
    if (labels.size > 1) continue;
    const algorithm = labels.values().next().value ?? null;
    if (algorithm === null && (!/^(?:\d+)?$/.test(before) || after)) continue;
    if (!/^SHA256:/i.test(entry[1]!)) { legacyMd5 = true; continue; }
    const fingerprint = "SHA256:" + entry[1]!.slice(7).replace(/=$/, "");
    fingerprints.set(String(algorithm) + ":" + fingerprint, { algorithm, fingerprint });
  }
  return fingerprints.size || legacyMd5 ? { fingerprints: [...fingerprints.values()], legacyMd5 } : null;
}
