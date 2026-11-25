// 비밀 약속 - 환경변수로만 읽고, 검사 자식 프로세스에는 허용 목록만 넘기고, 로그에는 값을 남기지 않는다.
// 한계: .npmrc 처럼 파일에 든 토큰은 환경변수가 아니라 여기서 가릴 수 없다.

/** 검사 자식 프로세스가 받아도 되는 환경변수 이름(대소문자 무시 - Windows 는 `Path`/`PATH` 가 섞인다). */
export const ENV_ALLOW: readonly string[] = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  // 맥 Claude Code 는 키체인 로그인을 계정 이름(USER)으로 찾는다 - 없으면 "로그인 안 됨"(ORB-216). 비밀 아님.
  "USER",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMDATA",
  "ALLUSERSPROFILE",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TZ",
];

/** 이름만 보고 비밀로 의심하는 모양. 허용 목록에 들어 있어도 이 모양이면 넘기지 않는다. */
const SECRET_NAME =
  /TOKEN|SECRET|PASSW|PASSPHRASE|CREDENTIAL|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|AUTH(?!OR(?!IZ))|CONNECTION[_-]?STRING|(?:^|_)(?:URL|URI|DSN)$|_PW$/i;
export const isSecretName = (name: string): boolean => SECRET_NAME.test(name);

/** Shared key grammar for secret assignments in logs and repository text. */
export const SECRET_ASSIGNMENT_NAME = [
  "(?:password|passwd|secret(?:[_-]?access[_-]?key)?|",
  "(?:session[_-]?|security[_-]?)?token|authorization|",
  "api[_-]?key|private[_-]?key|passphrase)",
].join("");
export const SECRET_ASSIGNMENT_KEY = `(?:[a-z][a-z0-9_.-]*[_-])?${SECRET_ASSIGNMENT_NAME}`;

// 자식에게 이름으로 넘겨도 되는가. 호스트·Orbit·클라우드·메신저 인증은 어떤 자식에도 넘기지 않는다.
// 비밀 모양 이름은 모델 제공자 키(ANTHROPIC_API_KEY 등)만 허락한다 - 모르는 비밀 이름은 막는다(fail-closed).
const HOST_OR_ORBIT =
  /^(?:ORBIT|GH|GITHUB|GITLAB|GL|CI|BITBUCKET|AZURE_DEVOPS|SYSTEM_ACCESSTOKEN|NPM|NODE_AUTH|YARN|GIT|SSH|AWS|GCP|GOOGLE_APPLICATION|AZURE_CLIENT|AZURE_TENANT|DOCKER|KUBE|VAULT|JIRA|ATLASSIAN|SLACK|TELEGRAM|DISCORD|MATTERMOST)(?:_|$)/;
/** 모델 인증 이름 - 하나씩 인식하고, 구독 토큰은 허락한 Claude Code 자식에만 전달한다. */
export const MODEL_KEY_NAMES: ReadonlySet<string> = new Set([
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "AZURE_OPENAI_API_KEY",
  "GEMINI_API_KEY", "GOOGLE_API_KEY", "MISTRAL_API_KEY", "DEEPSEEK_API_KEY", "OPENROUTER_API_KEY", "XAI_API_KEY",
  "GROQ_API_KEY", "TOGETHER_API_KEY", "FIREWORKS_API_KEY", "COHERE_API_KEY", "NOUS_API_KEY", "HF_TOKEN",
  "PERPLEXITY_API_KEY", "MOONSHOT_API_KEY", "DASHSCOPE_API_KEY",
]);
/** 일반 관문에서는 닫고, 사용자가 이름을 적은 Claude Code 자식에만 허용한다. */
export const SUBSCRIPTION_TOKEN_NAMES: ReadonlySet<string> = new Set(["CLAUDE_CODE_OAUTH_TOKEN"]);
export function subscriptionTokenAllowed(name: string, receiver: { kind: string; mode: string } | { cli: string }): boolean {
  if (!SUBSCRIPTION_TOKEN_NAMES.has(name.toUpperCase())) return false;
  return "kind" in receiver ? receiver.kind === "claude-code" && receiver.mode === "env" : /^claude(?:\.exe|\.cmd)?$/i.test(receiver.cli.split(/[\\/]/).at(-1) ?? "");
}
export function forwardBlockReason(name: string, includeName = true): string | null {
  const n = name.toUpperCase();
  const prefix = includeName ? `${name}: ` : "";
  if (SUBSCRIPTION_TOKEN_NAMES.has(n)) return "구독 로그인 토큰은 Claude Code 모델·리뷰 에이전트에만 넘길 수 있어요";
  if (HOST_OR_ORBIT.test(n)) return `${prefix}호스트·Orbit·클라우드·메신저 인증 값은 모델·검사 프로그램에 넘기지 않아요 - 모델 제공자 키 이름(예: ANTHROPIC_API_KEY·OPENAI_API_KEY)을 적어 주세요`;
  if (isSecretName(n) && !MODEL_KEY_NAMES.has(n)) return `${prefix}비밀 모양 이름은 모델 제공자 키(예: ANTHROPIC_API_KEY)만 넘길 수 있어요`;
  return null;
}

// 비밀 이름 변수의 값은 숫자여도 비밀이다(`TOKEN=12345678`). 4자 미만과 켜기·끄기 낱말(true·none 등)만 가리지 않는다.
const MIN_SECRET_LENGTH = 4;
const UNINTERESTING = /^(?:true|false|null|none|yes|no)$/i;

/** 검사 자식 프로세스 환경: 허용 목록만 + 표식. `PATH` 에서 현재 폴더를 찾지 않게 한다(head 가 `npm.cmd` 를 심는 길 차단). */
export function childEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const allow = new Set(ENV_ALLOW);
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    if (!allow.has(name.toUpperCase()) || isSecretName(name)) continue;
    out[name] = value;
  }
  out.NoDefaultCurrentDirectoryInExePath = "1";
  out.NO_COLOR = "1";
  out.ORBIT_CHECK = "1";
  // 자식(검사 명령·두뇌·보조 프로세스) 안의 git 도 replace refs 를 따르지 않는다 - Orbit 이 판정한 커밋과 자식이 git 으로 읽는 내용이 같아야 한다.
  out.GIT_NO_REPLACE_OBJECTS = "1";
  return out;
}

/** 부모 환경에서 비밀로 의심되는 값들(로그에서 가릴 대상). */
export function secretValues(parent: NodeJS.ProcessEnv, registered: readonly string[] = []): string[] {
  const out = new Set(registered);
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && value.length >= MIN_SECRET_LENGTH && !UNINTERESTING.test(value) && isSecretName(name)) out.add(value);
  }
  return [...out];
}

// 값을 몰라도 모양으로 알아보는 토큰들.
const TOKEN_SHAPES: readonly RegExp[] = [
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /glpat-[A-Za-z0-9_-]{16,}/g,
  /sk-[A-Za-z0-9_-]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bbot[0-9]{6,}:[A-Za-z0-9_-]{30,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/g,
];

// 값은 원문뿐 아니라 JSON 문자열 안에 든 모양(`"` → `\"`)으로도 로그에 남는다 - 에이전트 답이 JSON 이고 그 안에 또 JSON 이 들어간다.
// 8겹까지 가린다(더 깊은 중첩은 일부러 짜야 나오는 우회라 한계). 겹마다 백슬래시가 불어나므로 깊은 겹의 폭주만 길이 상한으로 막는다 -
// 상한은 max(1MiB, 값 길이×4) 라서 0~2겹(최대 4배)은 값이 아무리 길어도 버려지지 않는다.
const MAX_ESCAPE_DEPTH = 8;
const MIN_VARIANT_LIMIT = 1024 * 1024;

export function variantsOf(v: string): string[] {
  const out = [v];
  let cur = v;
  const limit = Math.max(MIN_VARIANT_LIMIT, v.length * 4);
  for (let i = 0; i < MAX_ESCAPE_DEPTH; i++) {
    cur = JSON.stringify(cur).slice(1, -1);
    if (cur.length > limit) break;
    out.push(cur);
  }
  return [...new Set(out)];
}

export function maskSecrets(text: string, values: readonly string[]): string {
  const all = [...new Set(values.flatMap(variantsOf))];
  return maskForms(text, all);
}

export const MASKED_SECRET = "***";

function maskForms(text: string, forms: readonly string[]): string {
  let out = text;
  for (const v of [...forms].sort((a, b) => b.length - a.length)) if (v !== "") out = out.split(v).join(MASKED_SECRET);
  for (const re of TOKEN_SHAPES) out = out.replace(re, MASKED_SECRET);
  return out;
}

/** 저장·표시·반환 출구용. 비밀의 모든 12자 창을 한 번 준비하고, 글을 한 번 훑어 겹친 창 전체를 가린다. */
export function outputMasker(values: readonly string[]): (text: string) => string {
  const width = 12;
  const windows = new Set<string>();
  const whole = new Set<string>();
  const prefixes = new Map<string, Set<string>>();
  for (const value of new Set(values)) {
    for (const form of variantsOf(value)) {
      if (value.length < width) whole.add(form);
      else {
        for (let i = 0; i <= form.length - width; i++) windows.add(form.slice(i, i + width));
        if (form.length > width) {
          const prefix = form.slice(0, width);
          const extensions = prefixes.get(prefix) ?? new Set<string>();
          extensions.add(form);
          prefixes.set(prefix, extensions);
        }
      }
    }
  }
  const forms = [...whole];
  const words = [...windows];
  if (words.length === 0) return (text) => maskForms(text, forms);
  // Polynomial hash over UTF-16 units, modulo 2^32. The table is at most 1/4 full.
  let capacity = 4, remove = 1;
  while (capacity < words.length * 4) capacity *= 2;
  for (let i = 0; i < width; i++) remove = Math.imul(remove, 31);
  // Always use three-unit blocks: hexadecimal pairs saturate a two-unit table.
  // Wu-Manber: an absent three-unit block can advance by width - 2.
  // Hash collisions may only shorten a shift, including another word's zero.
  const shifts = new Uint8Array(1 << 16).fill(width - 2);
  const letters = new Uint8Array(1 << 16);
  // Each slot holds an occupied flag, a hash, and six exact two-unit pairs.
  const table = new Int32Array(capacity * 8);
  const tableMask = table.length - 1;
  const extensions = new Map<number, readonly string[]>();
  for (const word of words) {
    for (let i = 0; i < width - 2; i++) {
      const block = ((word.charCodeAt(i) * 31 + word.charCodeAt(i + 1)) * 31 + word.charCodeAt(i + 2)) & 0xffff;
      shifts[block] = Math.min(shifts[block]!, width - 3 - i);
    }
    let hash = 0;
    for (let i = 0; i < width; i++) {
      const code = word.charCodeAt(i);
      letters[code] = 1;
      hash = (Math.imul(hash, 31) + code) | 0;
    }
    let slot = ((hash ^ (hash >>> 16)) << 3) & tableMask;
    while (table[slot] !== 0) slot = (slot + 8) & tableMask;
    table[slot] = 1; // Zero marks an empty slot, not a hash value.
    table[slot + 1] = hash;
    for (let i = 0; i < 6; i++) table[slot + 2 + i] = word.charCodeAt(i * 2) | (word.charCodeAt(i * 2 + 1) << 16);
    const longer = prefixes.get(word);
    if (longer !== undefined) extensions.set(slot, [...longer].sort((a, b) => b.length - a.length));
  }
  return (text) => {
    const { parts, copied, start, end } = scanOutputWindows(text, table, shifts, letters, remove, extensions);
    if (start < 0) return maskForms(text, forms);
    parts.push(text.slice(copied, start), "***", text.slice(end));
    return maskForms(parts.join(""), forms);
  };
}

function scanOutputWindows(text: string, table: Int32Array, shifts: Uint8Array, letters: Uint8Array, remove: number, extensions: ReadonlyMap<number, readonly string[]>): { parts: string[]; copied: number; start: number; end: number } {
  const width = 12;
  const parts: string[] = [];
  let copied = 0, start = -1, end = 0;
  // Absolute tags distinguish skipped (unread) units from cached ones. The
  // search cursor only advances; a candidate fills just its missing units.
  const units = new Int32Array(16), positions = new Int32Array(16).fill(-1);
  const failedExtensions = new Set<number>();
  let hash = 0, hashEnd = -width;
  for (let i = width - 1; i < text.length;) {
    const code = readOutputUnit(text, i, units, positions);
    if (letters[code] === 0) { i += width - 2; continue; }
    const shift = shifts[((readOutputUnit(text, i - 2, units, positions) * 31 + readOutputUnit(text, i - 1, units, positions)) * 31 + code) & 0xffff]!;
    if (shift > 0) { i += shift; continue; }
    const at = i - width + 1;
    // Adjacent candidates roll in O(1); other candidates fill a fixed window.
    if (i === hashEnd + 1) {
      hash = (Math.imul(hash, 31) + code - Math.imul(readOutputUnit(text, i - width, units, positions), remove)) | 0;
    } else {
      hash = 0;
      for (let j = at; j <= i; j++) hash = (Math.imul(hash, 31) + readOutputUnit(text, j, units, positions)) | 0;
    }
    hashEnd = i;
    const slot = outputWindowSlot(units, at, hash, table);
    if (slot >= 0) {
      if (start >= 0 && at > end) {
        parts.push(text.slice(copied, start), "***");
        copied = end;
        start = -1;
      }
      if (start < 0) start = at;
      end = i + 1;
      const longer = extensions.get(slot);
      if (longer !== undefined && !failedExtensions.has(slot)) {
        const extended = extendOutputMatch(text, at, longer, units, positions);
        end = extended.end;
        if (extended.failed) failedExtensions.add(slot);
        // Even a failed comparison proves its matching prefix. Consume that
        // prefix and examine the very next ending window, including its tail.
        i = end;
        continue;
      }
    }
    i++;
  }
  return { parts, copied, start, end };
}

function readOutputUnit(text: string, at: number, units: Int32Array, positions: Int32Array): number {
  const slot = at & 15;
  if (positions[slot] !== at) {
    units[slot] = text.charCodeAt(at);
    positions[slot] = at;
  }
  return units[slot]!;
}

function extendOutputMatch(text: string, at: number, forms: readonly string[], units: Int32Array, positions: Int32Array): { end: number; failed: boolean } {
  let length = 12, reference = forms[0]!, mismatch = -1, failed = false;
  for (const form of forms) {
    // All units before length were proven equal to reference. Compare other
    // prepared forms against that proof, without looking back into the input.
    let j = 12;
    const known = Math.min(length, form.length);
    while (j < known && form.charCodeAt(j) === reference.charCodeAt(j)) j++;
    if (j < known) { failed = true; continue; }
    if (form.length <= length) break;
    if (mismatch >= 0) {
      if (form.charCodeAt(length) !== mismatch) { failed = true; continue; }
      length++;
      mismatch = -1;
    }
    reference = form;
    while (length < form.length && at + length < text.length) {
      const code = text.charCodeAt(at + length);
      if (code !== form.charCodeAt(length)) { mismatch = code; break; }
      length++;
    }
    if (length === form.length) break;
    failed = true;
  }
  // Keep the proven tail and the mismatch for overlapping ending windows.
  // Their values are already known; no input unit is fetched a second time.
  for (let j = Math.max(0, length - 16); j < length; j++) {
    const position = at + j;
    units[position & 15] = reference.charCodeAt(j);
    positions[position & 15] = position;
  }
  if (mismatch >= 0) {
    units[(at + length) & 15] = mismatch;
    positions[(at + length) & 15] = at + length;
  }
  return { end: at + length, failed };
}

function outputWindowSlot(units: Int32Array, at: number, hash: number, table: Int32Array): number {
  const tableMask = table.length - 1;
  let slot = ((hash ^ (hash >>> 16)) << 3) & tableMask;
  while (table[slot] !== 0) {
    // Hash collisions still require exact equality of all 12 UTF-16 units.
    if (table[slot + 1] === hash
      && (units[at & 15]! | (units[(at + 1) & 15]! << 16)) === table[slot + 2]
      && (units[(at + 2) & 15]! | (units[(at + 3) & 15]! << 16)) === table[slot + 3]
      && (units[(at + 4) & 15]! | (units[(at + 5) & 15]! << 16)) === table[slot + 4]
      && (units[(at + 6) & 15]! | (units[(at + 7) & 15]! << 16)) === table[slot + 5]
      && (units[(at + 8) & 15]! | (units[(at + 9) & 15]! << 16)) === table[slot + 6]
      && (units[(at + 10) & 15]! | (units[(at + 11) & 15]! << 16)) === table[slot + 7]) return slot;
    slot = (slot + 8) & tableMask;
  }
  return -1;
}

/** 오류 글은 정리 앞뒤로 가린다 - 정리가 공백 든 비밀을 다시 만들 수 있다. 자르기는 마지막에만 한다. */
export function maskedShort(value: unknown, mask: (s: string) => string, n: number, ellipsis = false): string {
  const text = mask(mask(String(value)).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim());
  return text.length > n ? `${text.slice(0, n)}${ellipsis ? "…" : ""}` : text;
}

/** 수집 상한에서 이미 잘린 원문 전용. 전체 가림 뒤 끝에 걸친 알려진 비밀의 접두부(4자 이상)도 가린다. */
export function maskTruncatedOutput(text: string, values: readonly string[]): string {
  return maskBoundaryOutput(text, values, false);
}

/** 앞을 버리고 뒤를 남긴 원문 전용. 머리에 걸친 알려진 비밀의 뒷부분도 같은 규칙으로 가린다. */
export function maskLeadingTruncatedOutput(text: string, values: readonly string[]): string {
  return maskBoundaryOutput(text, values, true);
}

function maskBoundaryOutput(text: string, values: readonly string[], leading: boolean): string {
  // 이스케이프 모양은 정방향에서 만든다. 비교 방향만 뒤집어 양쪽 경계가 같은 규칙을 쓴다.
  const orient = (s: string): string => leading ? s.split("").reverse().join("") : s;
  const masked = orient(maskSecrets(text, values));
  text = orient(text);
  let remove = 0;
  for (const value of new Set(values.flatMap(variantsOf))) {
    const form = orient(value);
    const limit = Math.min(form.length - 1, text.length);
    if (limit < MIN_SECRET_LENGTH) continue;
    // 길거나 반복하는 비밀도 선형 시간으로 접두부와 끝의 일치를 찾는다.
    const prefix = new Uint32Array(limit);
    for (let i = 1, j = 0; i < limit; i++) {
      while (j > 0 && form[i] !== form[j]) j = prefix[j - 1]!;
      if (form[i] === form[j]) j++;
      prefix[i] = j;
    }
    const overlap = (s: string): number => {
      // 대체 문자가 원래 값의 일부인 경우와 UTF-8 중간 절단으로 붙은 경우를 모두 확인한다.
      let best = 0;
      const ends = [s.length];
      // 앞쪽 UTF-8 절단은 남은 연속 바이트마다 대체 문자가 붙을 수 있다(최대 셋).
      for (let n = 1; n <= (leading ? 3 : 1) && s[s.length - n] === "\uFFFD"; n++) ends.push(s.length - n);
      for (const end of ends) {
        let matched = 0;
        for (let i = Math.max(0, end - limit); i < end; i++) {
          if (matched === limit) matched = prefix[matched - 1]!;
          while (matched > 0 && s[i] !== form[matched]) matched = prefix[matched - 1]!;
          if (s[i] === form[matched]) matched++;
        }
        if (matched >= MIN_SECRET_LENGTH) best = Math.max(best, matched + s.length - end);
      }
      return best;
    };
    // 짧은 비밀의 전체 치환이 겹치는 긴 비밀의 잘린 조각을 감추는 경우도 보수적으로 덮는다.
    const rawOverlap = text.endsWith(form) ? 0 : overlap(text);
    // 조각 안의 짧은 값이 이미 ***로 줄었다면, 가린 문자열에서의 길이로 옮긴다.
    const maskedOverlap = rawOverlap === 0 ? 0 : maskSecrets(orient(text.slice(-rawOverlap)), values).length;
    remove = Math.max(remove, overlap(masked), maskedOverlap);
  }
  return orient(remove === 0 ? masked : `${masked.slice(0, Math.max(0, masked.length - remove))}***`);
}

/** Orbit 이 읽는 비밀은 `ORBIT_` 로 시작하는 환경변수뿐이다. 파일·인자로는 받지 않는다. */
export function readSecret(name: string, env: NodeJS.ProcessEnv): string | null {
  if (!/^ORBIT_[A-Z0-9_]+$/.test(name)) throw new Error(`비밀 이름은 ORBIT_ 로 시작하는 대문자 환경변수여야 해요: ${name}`);
  const v = env[name];
  return v === undefined || v === "" ? null : v;
}
