// Jenkins job 설정 지문(ORB-232) — config.xml 에서 "정의"만 본다.
// Jenkins 의 GET config.xml 은 파일 그대로가 아니라 메모리의 job 을 다시 쓴 몸이다. 빌드가 그 몸을 바꾸는 칸이 있다:
//  - 맨 위 <actions> — 선언형 파이프라인이 첫 빌드 때 DeclarativeJobAction·DeclarativeJobPropertyTrackerAction 을 붙인다
//    (사람이 화면에서 고치는 칸이 아니라 빌드가 남기는 표시다).
//  - plugin="이름@판" 속성 — 플러그인을 올리면 바뀐다(정의가 아니다).
// 이 둘과 주석·XML 선언·태그 사이 공백만 빼고(태그 안 속성만 — 글자·CDATA 는 그대로), 나머지 맨 위 칸(파라미터 properties·SCM·빌드 단계·게시 단계·파이프라인 definition 등)은
// 칸마다 지문을 남긴다 — 모르는 칸은 빼지 않는다(fail-closed). 달라지면 막는 대신 바뀐 칸 이름을 보여 준다.
import { hash } from "./store.ts";
import { looksLikeJenkinsToken } from "./parameter-secrets.ts";
import type { JobParameter } from "./types.ts";

// legacy — ORB-232 이전 판 지문(config.xml 몸 통째 해시). 저장된 지문이 그 판이면 이것과만 견줄 수 있다(ORB-297).
export type JobConfig = { hash: string; parts: Record<string, string>; unread: boolean; legacy?: string };

/** 빌드가 바꾸는 맨 위 칸 — 지문에서 뺀다. */
export const BUILD_WRITTEN = ["actions"] as const;

/** 맨 위 칸 이름 → 화면 이름. 표에 없는 칸은 원래 이름 그대로 보인다. */
const LABEL: Record<string, string> = {
  properties: "파라미터·job 속성",
  definition: "파이프라인 정의(스크립트·SCM)",
  scm: "소스(SCM)",
  builders: "빌드 단계",
  publishers: "게시 단계",
  buildWrappers: "빌드 환경",
  triggers: "빌드 트리거",
  disabled: "사용 여부",
  description: "설명",
  concurrentBuild: "동시 빌드",
  assignedNode: "실행 노드",
  canRoam: "실행 노드",
  quietPeriod: "대기 시간",
  authToken: "원격 빌드 토큰",
};
export const partLabel = (name: string): string => LABEL[name.replace(/#\d+$/, "")] ?? name;

/** root 의 바로 아래 자식들을 [이름, 원문] 으로 나눈다. 모양이 이상하면 null(호출 쪽이 JOB_CONFIG_UNVERIFIED). */
function topLevel(body: string, root: string): [string, string][] | null {
  const open = new RegExp("<" + root.replace(/[.]/g, "\\.") + "(?:\\s[^>]*)?>").exec(body);
  if (!open) return null;
  const end = body.lastIndexOf("</" + root + ">");
  if (end < 0) return null;
  const inner = body.slice(open.index + open[0].length, end);
  const out: [string, string][] = [];
  let depth = 0, start = -1, name = "";
  for (let i = 0; i < inner.length;) {
    if (inner.startsWith("<![CDATA[", i)) { const j = inner.indexOf("]]>", i); if (j < 0) return null; i = j + 3; continue; }
    if (inner[i] !== "<") { i++; continue; }
    // 태그 끝 '>' — 따옴표 안의 '>' 는 건너뛴다.
    let j = i + 1, q = "";
    for (; j < inner.length; j++) { const c = inner[j]!; if (q) { if (c === q) q = ""; } else if (c === '"' || c === "'") q = c; else if (c === ">") break; }
    if (j >= inner.length) return null;
    const tag = inner.slice(i, j + 1);
    if (tag.startsWith("<?") || tag.startsWith("<!")) { i = j + 1; continue; }
    const closing = tag.startsWith("</"), selfClosing = tag.endsWith("/>");
    const tname = /^<\/?([^\s/>]+)/.exec(tag)?.[1];
    if (!tname) return null;
    if (closing) {
      depth--;
      if (depth < 0) return null;
      if (depth === 0) { if (tname !== name) return null; out.push([name, inner.slice(start, j + 1)]); }
    } else if (selfClosing) {
      if (depth === 0) out.push([tname, tag]);
    } else {
      if (depth === 0) { start = i; name = tname; }
      depth++;
    }
    i = j + 1;
  }
  return depth === 0 ? out : null;
}

/**
 * "정의가 아닌 것"만 뺀다: 주석·XML 선언, 태그 안의 plugin="…" 속성, 양옆이 태그인 공백뿐인 글자(태그 사이 줄바꿈·들여쓰기).
 * 주석은 먼저 지워 이웃 글자를 그대로 붙인다(`echo<!--a--> <!--b-->ok` 는 `echo ok`). 글자와 CDATA 는 한 글자도 바꾸지 않는다(Codex r1·r2).
 */
function canonical(body: string): string {
  const CDATA = /<!\[CDATA\[[\s\S]*?\]\]>/y;
  let bare = "";
  for (let i = 0; i < body.length;) {
    CDATA.lastIndex = i;
    const c = CDATA.exec(body);
    if (c) { bare += c[0]; i += c[0].length; continue; }
    if (body.startsWith("<!--", i)) { const j = body.indexOf("-->", i + 4); i = j < 0 ? body.length : j + 3; continue; }
    if (body.startsWith("<?", i)) { const j = body.indexOf("?>", i + 2); i = j < 0 ? body.length : j + 2; continue; }
    bare += body[i++];
  }
  const toks = [...bare.matchAll(/<!\[CDATA\[[\s\S]*?\]\]>|<[^<>]*>|[^<]+|</g)].map((m) => m[0]);
  const isTag = (t: string | undefined) => t !== undefined && t.startsWith("<") && !t.startsWith("<![CDATA[") && t !== "<";
  let out = "";
  toks.forEach((t, k) => {
    if (t.startsWith("<![CDATA[") || t === "<") out += t;
    else if (t.startsWith("<")) out += t.startsWith("<!") ? t : t.replace(/\s+plugin="[^"]*"/g, "");
    else if (t.trim() !== "" || !isTag(toks[k - 1]) || !isTag(toks[k + 1])) out += t;
  });
  return out;
}

/** config.xml 몸 → 정의 지문. root 는 이미 확인된 맨 바깥 요소 이름. */
export function jobDefinition(body: string, root: string): JobConfig | null {
  const clean = canonical(body);
  const kids = topLevel(clean, root);
  if (kids === null) return null;
  const parts: Record<string, string> = {};
  for (const [name, raw] of kids) {
    if ((BUILD_WRITTEN as readonly string[]).includes(name)) continue;
    let key = name, n = 2;
    while (Object.hasOwn(parts, key)) key = name + "#" + n++;
    parts[key] = hash(raw);
  }
  const rootTag = /^<[^>]*>/.exec(clean.slice(clean.indexOf("<" + root)))?.[0] ?? root;
  return { hash: hash({ root: rootTag, parts }), parts, unread: false };
}

const namedChild = (xml: string, root: string, name: string): string | undefined => {
  const matches = topLevel(xml, root)?.filter(([tag]) => tag === name);
  return matches?.length === 1 ? matches[0]![1] : undefined;
};

function scalar(xml: string | undefined, tag: string): string | undefined {
  if (xml === undefined) return;
  const match = new RegExp(`^<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>$`).exec(xml);
  if (!match) return xml === `<${tag}/>` ? "" : undefined;
  const value = match[1]!;
  if (/&(?!amp;|lt;|gt;|quot;|apos;)/.test(value)) return;
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => entities[name]!);
}

const PARAMETER_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/;
const SECRET_PARAMETER = /pass(?:word|wd|phrase)|pwd|secret|credential|token|private.?key|authentication|api.?key|access.?key|(?:^|[_.-])(?:pass|key)(?:$|[_.-])/i;
const PARAMETER_TYPES: Readonly<Record<string, Exclude<JobParameter["type"], "secret">>> = {
  BooleanParameterDefinition: "fixed", ChoiceParameterDefinition: "enum", StringParameterDefinition: "string",
  TextParameterDefinition: "string", IntegerParameterDefinition: "integer", IntParameterDefinition: "integer",
};

/** Extract only the standard parameter-definition property. Unknown plugins and unverified values stay out of the response. */
export function jobParameters(body: string, root: string, visible: (value: string) => boolean): JobParameter[] | null {
  const xml = canonical(body);
  const properties = namedChild(xml, root, "properties");
  const propertyTag = "hudson.model.ParametersDefinitionProperty";
  const property = properties && namedChild(properties, "properties", propertyTag);
  const definitions = property && namedChild(property, propertyTag, "parameterDefinitions");
  const blocks = definitions && topLevel(definitions, "parameterDefinitions");
  if (!blocks || blocks.length > 200) return null;
  const result: JobParameter[] = [];
  const names = new Set<string>();
  const valueAllowed = (value: string) => value.length <= 1024 && !/[\p{Cc}\p{Cf}]/u.test(value) && !looksLikeJenkinsToken(value) && visible(value);
  for (const [tag, block] of blocks) {
    if (!/^[\w.$-]+$/.test(tag)) return null;
    const name = scalar(namedChild(block, tag, "name"), "name");
    if (!name || !PARAMETER_NAME.test(name) || !visible(name)) continue;
    if (names.has(name)) return null;
    names.add(name);
    const kind = tag.split(".").at(-1)!;
    const type = Object.hasOwn(PARAMETER_TYPES, kind) ? PARAMETER_TYPES[kind] : undefined;
    const nameLooksSecret = SECRET_PARAMETER.test(name);
    if (SECRET_PARAMETER.test(tag) || (nameLooksSecret && type !== "string")) { result.push({ name, type: "secret" }); continue; }
    if (type === undefined) continue;
    if (nameLooksSecret) { result.push({ name, type, defaultHidden: true }); continue; }
    let defaultValue = scalar(namedChild(block, tag, "defaultValue"), "defaultValue");
    let choices: string[] | undefined;
    if (type === "enum") {
      const list = namedChild(block, tag, "choices");
      const array = list && namedChild(list, "choices", "a");
      const items = array ? topLevel(array, "a") : list ? topLevel(list, "choices") : null;
      if (items && items.length <= 200 && items.every(([child]) => child === "string")) {
        const values = items.map(([, raw]) => scalar(raw, "string"));
        choices = [...new Set(values.filter((value): value is string => value !== undefined && valueAllowed(value)))];
        defaultValue ??= values[0];
        if (defaultValue !== undefined && !choices.includes(defaultValue)) defaultValue = undefined;
      } else defaultValue = undefined;
    }
    if (type === "fixed" && defaultValue !== "true" && defaultValue !== "false" ||
        type === "integer" && (defaultValue === undefined || !/^-?\d+$/.test(defaultValue) || !Number.isSafeInteger(Number(defaultValue)))) defaultValue = undefined;
    result.push({ name, type, ...(choices?.length ? { choices } : {}), ...(defaultValue !== undefined && valueAllowed(defaultValue) ? { default: defaultValue } : {}) });
  }
  return result;
}

/** 저장한 지문과 지금 지문을 비교해 바뀐 칸 이름들(화면 이름, 중복 없이). 같으면 []. */
export const legacyPinned = (before: { configHash: string | null; configParts?: Record<string, string>; configUnread?: boolean }): boolean => before.configHash !== null && !before.configParts && !before.configUnread;
export function changedParts(before: { configHash: string | null; configParts?: Record<string, string>; configUnread?: boolean }, now: JobConfig): string[] {
  if (before.configHash === now.hash) return [];
  if (!!before.configUnread !== now.unread) return [now.unread ? "설정 읽기 권한(ExtendedRead)이 없어짐" : "설정 읽기 권한(ExtendedRead)이 생김"];
  if (now.unread) return ["파라미터 이름"];
  const old = before.configParts;
  // ORB-297 S11: ORB-232 이전 판 지문(칸 정보 없음) — 그때 계산(몸 통째 해시)으로 지금 몸이 같으면 바뀐 것이 없다(호출 쪽이 새 판으로 다시 고정).
  // 다르면 어느 칸인지 알 수 없을 뿐 바뀐 것은 맞다 — 지금처럼 막는다(fail-closed).
  if (!old) return before.configHash !== null && now.legacy === before.configHash ? [] : ["이전 판 지문이라 어느 칸인지 알 수 없어요(대상 확인 뒤 job 이 바뀌었거나 빌드가 job 설정을 다시 썼어요)"]; // GUARD:orb297-legacy
  const names = new Set([...Object.keys(old), ...Object.keys(now.parts)]);
  const changed = [...names].filter((k) => old[k] !== now.parts[k]).map(partLabel);
  return changed.length > 0 ? [...new Set(changed)] : ["job 맨 바깥 형식"];
}

/** STALE_JOB_CONFIG 거절 문장 — 무엇이 바뀌었는지와 다음 길. */
export const staleJobConfig = (changed: string[]): string =>
  `STALE_JOB_CONFIG: 대상 확인 뒤 Jenkins job 설정이 바뀌었어요 - 바뀐 칸: ${changed.join(", ")}. 맞게 바꾼 거라면 '이대로 다시 확인'을 눌러 주세요(전체 owner).`;
