// 비밀 약속 — 환경변수로만 읽고, 검사 자식 프로세스에는 허용 목록만 넘기고, 로그에는 값을 남기지 않는다.
// 한계: .npmrc 처럼 파일에 든 토큰은 환경변수가 아니라 여기서 가릴 수 없다.

/** 검사 자식 프로세스가 받아도 되는 환경변수 이름(대소문자 무시 — Windows 는 `Path`/`PATH` 가 섞인다). */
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

// 자식에게 이름으로 넘겨도 되는가. 호스트·Orbit·클라우드·메신저 인증은 어떤 자식에도 넘기지 않는다.
// 비밀 모양 이름은 모델 제공자 키(ANTHROPIC_API_KEY 등)만 허락한다 — 모르는 비밀 이름은 막는다(fail-closed).
const HOST_OR_ORBIT =
  /^(?:ORBIT|GH|GITHUB|GITLAB|GL|CI|BITBUCKET|AZURE_DEVOPS|SYSTEM_ACCESSTOKEN|NPM|NODE_AUTH|YARN|GIT|SSH|AWS|GCP|GOOGLE_APPLICATION|AZURE_CLIENT|AZURE_TENANT|DOCKER|KUBE|VAULT|JIRA|ATLASSIAN|SLACK|TELEGRAM|DISCORD|MATTERMOST)(?:_|$)/;
/** 비밀 모양이어도 넘길 수 있는 모델 제공자 키 — 이름을 하나하나 적는다(접두사만 맞는 모르는 이름은 막는다). */
export const MODEL_KEY_NAMES: ReadonlySet<string> = new Set([
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY", "OPENAI_BASE_URL", "AZURE_OPENAI_API_KEY",
  "GEMINI_API_KEY", "GOOGLE_API_KEY", "MISTRAL_API_KEY", "DEEPSEEK_API_KEY", "OPENROUTER_API_KEY", "XAI_API_KEY",
  "GROQ_API_KEY", "TOGETHER_API_KEY", "FIREWORKS_API_KEY", "COHERE_API_KEY", "NOUS_API_KEY", "HF_TOKEN",
  "PERPLEXITY_API_KEY", "MOONSHOT_API_KEY", "DASHSCOPE_API_KEY",
]);
export function forwardBlockReason(name: string): string | null {
  const n = name.toUpperCase();
  if (HOST_OR_ORBIT.test(n)) return `${name}: 호스트·Orbit·클라우드·메신저 인증 변수는 어떤 자식에도 넘기지 않는다`;
  if (isSecretName(n) && !MODEL_KEY_NAMES.has(n)) return `${name}: 비밀 모양 이름은 모델 제공자 키(예: ANTHROPIC_API_KEY)만 넘길 수 있다`;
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
  // 자식(검사 명령·두뇌·보조 프로세스) 안의 git 도 replace refs 를 따르지 않는다 — Orbit 이 판정한 커밋과 자식이 git 으로 읽는 내용이 같아야 한다.
  out.GIT_NO_REPLACE_OBJECTS = "1";
  return out;
}

/** 부모 환경에서 비밀로 의심되는 값들(로그에서 가릴 대상). */
export function secretValues(parent: NodeJS.ProcessEnv): string[] {
  const out = new Set<string>();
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
  /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/g,
];

// 값은 원문뿐 아니라 JSON 문자열 안에 든 모양(`"` → `\"`)으로도 로그에 남는다 — 에이전트 답이 JSON 이고 그 안에 또 JSON 이 들어간다.
// 8겹까지 가린다(더 깊은 중첩은 일부러 짜야 나오는 우회라 한계). 겹마다 백슬래시가 불어나므로 깊은 겹의 폭주만 길이 상한으로 막는다 —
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
  let out = text;
  const all = [...new Set(values.flatMap(variantsOf))];
  for (const v of all.sort((a, b) => b.length - a.length)) out = out.split(v).join("***");
  for (const re of TOKEN_SHAPES) out = out.replace(re, "***");
  return out;
}

/** Orbit 이 읽는 비밀은 `ORBIT_` 로 시작하는 환경변수뿐이다. 파일·인자로는 받지 않는다. */
export function readSecret(name: string, env: NodeJS.ProcessEnv): string | null {
  if (!/^ORBIT_[A-Z0-9_]+$/.test(name)) throw new Error(`비밀 이름은 ORBIT_ 로 시작하는 대문자 환경변수여야 한다: ${name}`);
  const v = env[name];
  return v === undefined || v === "" ? null : v;
}
