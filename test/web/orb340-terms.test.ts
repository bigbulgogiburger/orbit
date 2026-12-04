// ORB-340 - 사람이 보는 문구에 억지 한글 용어(두뇌·일감·관측·창구·금고…)와 긴 줄표가 다시 들어오지 않는다.
// 주석·정규식·옛 서버 글을 맞춰 보는 비교 문자열·모델 지시문·카드 화면 해시에 든 선택지 글은 범위 밖이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(join(ROOT, dir))) {
    const p = join(dir, n);
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(n)) out.push(relative(ROOT, join(ROOT, p)).replaceAll("\\", "/"));
  }
  return out;
}

type Seg = { kind: "code" | "comment" | "regex" | "str"; a: number; b: number };
/** 아주 작은 TS/TSX 토크나이저 - 주석·정규식·문자열과 나머지(JSX 글 포함)를 가른다. */
export function segments(s: string): Seg[] {
  const out: Seg[] = [];
  const n = s.length;
  let i = 0;
  let start = 0;
  let lastSig = "";
  const tpl: number[] = [];
  let brace = 0;
  const push = (kind: Seg["kind"], a: number, b: number): void => { if (b > a) out.push({ kind, a, b }); };
  const readTemplate = (from: number): [number, "end" | "expr"] => {
    let j = from;
    while (j < n) {
      const c = s[j];
      if (c === "\\") { j += 2; continue; }
      if (c === "`") return [j + 1, "end"];
      if (c === "$" && s[j + 1] === "{") return [j + 2, "expr"];
      j++;
    }
    return [n, "end"];
  };
  while (i < n) {
    const c = s[i]!;
    const d = s[i + 1];
    if (c === "/" && d === "/" && (i === 0 || /[\s;{}(),]/.test(s[i - 1]!))) {
      push("code", start, i);
      let j = s.indexOf("\n", i);
      if (j < 0) j = n;
      push("comment", i, j);
      i = start = j;
      continue;
    }
    if (c === "/" && d === "*") {
      push("code", start, i);
      let j = s.indexOf("*/", i + 2);
      j = j < 0 ? n : j + 2;
      push("comment", i, j);
      i = start = j;
      continue;
    }
    if (c === "/" && s[i - 1] !== "<" && /[=(,:[!&|?{};+\-*%<>~^]|^$|return$/.test(lastSig) && d !== "/" && d !== "*" && d !== ">") {
      let j = i + 1;
      let cls = false;
      let ok = false;
      while (j < n && s[j] !== "\n") {
        const x = s[j];
        if (x === "\\") { j += 2; continue; }
        if (x === "[") cls = true;
        else if (x === "]") cls = false;
        else if (x === "/" && !cls) { ok = true; break; }
        j++;
      }
      if (ok) {
        j++;
        while (j < n && /[a-z]/.test(s[j]!)) j++;
        push("code", start, i);
        push("regex", i, j);
        i = start = j;
        lastSig = "x";
        continue;
      }
    }
    if (c === "'" || c === '"') {
      push("code", start, i);
      let j = i + 1;
      while (j < n) {
        const x = s[j];
        if (x === "\\") { j += 2; continue; }
        if (x === c) { j++; break; }
        if (x === "\n") break;
        j++;
      }
      push("str", i, j);
      i = start = j;
      lastSig = "x";
      continue;
    }
    if (c === "`" || (c === "}" && tpl.length > 0 && tpl[tpl.length - 1] === brace)) {
      if (c === "}") tpl.pop();
      push("code", start, i);
      const [j, k] = readTemplate(i + 1);
      push("str", i, j);
      i = start = j;
      if (k === "expr") { tpl.push(brace); lastSig = "{"; } else lastSig = "x";
      continue;
    }
    if (c === "{") brace++;
    if (c === "}") brace--;
    if (/[A-Za-z0-9_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(s[j]!)) j++;
      lastSig = s.slice(i, j) === "return" ? "return" : "x";
      i = j;
      continue;
    }
    if (!/\s/.test(c)) lastSig = c === ")" || c === "]" ? "x" : c;
    i++;
  }
  push("code", start, n);
  return out;
}

/** 옛 서버 글·저장된 글을 맞춰 보는 자리(비교·찾기·객체 키·RegExp 원문)의 문자열 - 옛 말이 있어야 맞는다. */
function functional(s: string, g: Seg): boolean {
  const prev = s.slice(Math.max(0, g.a - 40), g.a);
  const next = s.slice(g.b, g.b + 6);
  return g.kind === "str" && (/\.(includes|startsWith|endsWith|indexOf|lastIndexOf|split|test|exec|replace|replaceAll|match|has|get)\(\s*$/.test(prev)
    || /[=!]==?\s*$/.test(prev) || /\bcase\s*$/.test(prev) || /^\s*[=!]==/.test(next) || /RegExp\(\s*$/.test(prev)
    || (/[{,]\s*$/.test(prev) && /^\s*:/.test(next)));
}

/** 여는 괄호(`{[(` 또는 백틱) 자리에서 짝이 닫히는 자리. */
function closeOf(src: string, i: number): number {
  const open = src[i]!;
  const close = ({ "{": "}", "[": "]", "(": ")", "`": "`" } as Record<string, string>)[open];
  let depth = 0;
  let q: string | null = null;
  for (; i < src.length; i++) {
    const c = src[i]!;
    if (q) { if (c === "\\") { i++; continue; } if (c === q) q = null; continue; }
    if (open !== "`" && (c === '"' || c === "'" || c === "`")) { q = c; continue; }
    if (open === "`" && c === "`") { if (depth === 0) { depth = 1; continue; } break; }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) break; }
  }
  return i;
}

/** 이름으로 찾은 함수·상수·호출 범위(모델 지시문·카드 선택지 등). 선언은 매개변수 괄호를 넘어 본문까지. */
function spans(src: string, names: readonly string[]): [number, number][] {
  const out: [number, number][] = [];
  const code = segments(src).filter((g) => g.kind === "code");
  for (const nm of names) {
    for (const m of src.matchAll(new RegExp(String.raw`(function ${nm}\b|const ${nm}\b|\b${nm}\(|\b${nm}: )`, "g"))) {
      if (!code.some((g) => m.index >= g.a && m.index < g.b)) continue;
      const decl = m[0].startsWith("function ") || m[0].startsWith("const ");
      if (!decl && m[0].endsWith("(")) {
        out.push([m.index, closeOf(src, m.index + m[0].length - 1) + 1]);
        continue;
      }
      let i = m.index + m[0].length;
      while (i < src.length && !"{[(`".includes(src[i]!)) i++;
      if (decl && src[i] === "(") {
        i = closeOf(src, i) + 1;
        while (i < src.length && !"{[`".includes(src[i]!)) i++;
      }
      out.push([m.index, closeOf(src, i) + 1]);
    }
  }
  return out;
}

const OLD = /두뇌|일감|관측|창구|금고|원천|실행 장소|검진|입장 검사|빈틈|영수증|맡기기|맡겨요|맡길|행동 틀|경보|곁가지|(?:지켜볼|대상|감시|기본|후보|원격) 가지|>\s*가지\s*<|끝난 것도|열린 것만|잇기|병합|기억|인계 문서|끝 파일|이을 |새 대화에서 이어 주세요|—/;
// 화면에 표시하는 Git 용어만 확인해요. 서버의 필드, 카드 원문을 읽는 키, worktree-failed 같은 코드는 기존 이름을 써요.
const BARE_GIT_TERM = /(?<!작업 폴더\()(?<![\w-])worktree(?![\w-])|(?<!변경 내용\()(?<![\w-])tree(?![\w-])/;
const UI_OLD = /착수|집기|집[을어은지혀음]|(?<![가-힣])리드/;
const GIT_COPY_FILES = new Set(["ui/src/pages/work.tsx", "ui/src/lib/card-text.ts", "ui/src/lib/decision.ts"]);

/** 서버에서 범위 밖인 것과 이유. 파일 통째 또는 함수·상수 이름. */
const SERVER_SKIP_FILES: Readonly<Record<string, string>> = {
  "src/runner/review-parse.ts": "AI 리뷰 지시문 - 지시문 해시가 리뷰 프로파일 지문에 든다",
  "src/skills/draft-format.ts": "스킬 만들기 모델 지시문",
  "src/observe/template-draft-format.ts": "명령 템플릿 제안 모델 지시문",
  "src/clarify/format.ts": "되묻기 자료 블록(모델 지시문)",
};
const SERVER_SKIP_FNS: Readonly<Record<string, readonly string[]>> = {
  "*": ["migrate", "dataBlock", "registerContext"],
  "src/brains/orbit.ts": ["SYSTEM"],
  "src/runner/card.ts": ["OPTIONS", "assessPrepared", "renderCard"],
  "src/clarify/engine.ts": ["promptFor", "agentContext"],
  "src/clarify/purposes.ts": ["agentInstructions", "instructions"],
  "src/delegate/delegate.ts": ["promptFor"],
  "src/observe/operations.ts": ["diagnosisPrompt", "readInstructions"],
  "src/skills/summary.ts": ["promptFor"],
  "src/memory/memory.ts": ["memoryContext"],
  "src/skills/skills.ts": ["skillsContext", "OPTIONS"],
  "src/approvals/approvals.ts": ["DEFAULT_OPTIONS"],
  "src/sism/time.ts": ["CONFIRM_OPTIONS"],
  "src/budget/budget.ts": ["options"],
  "src/heartbeat/gates.ts": ["options"],
  // DB 에 저장하고 글자 그대로 다시 비교하는 고정 표지 - 바꾸면 옛 행을 못 알아본다(Codex 리뷰 ORB-340)
  "src/budget/ledger.ts": ["BRAINLESS_FIX", "DEPLOY_FIX"],
  "src/delegate/start-card.ts": ["START_OPTIONS", "ESTOP_WAIT"],
  "src/gateway/deliver.ts": ["IN_FLIGHT"],
  "src/observe/transport.ts": ["HOST_UNCONFIRMED_OLD"],
};
/** 화면에서 범위 밖 - 서버 고정 표지와 글자까지 같아야 하는 비교용 상수. */
const UI_SKIP_FNS: Readonly<Record<string, readonly string[]>> = {
  "ui/src/pages/work.tsx": ["ESTOP_WAIT"],
  // 저장된 실행 요약에서 고지만 걷어 내는 대조 문장과 구분자 배열.
  "ui/src/lib/run-text.ts": ["RUN_SANDBOX_NOTES", "sep"],
};
const GIT_SOURCE_KEYS: Readonly<Record<string, readonly string[]>> = {
  "ui/src/lib/card-text.ts": ["DEPLOY_RECORDS_HEADER"],
};

export function oldTermHits(file: string, src: string, skip: [number, number][] = [], extra?: RegExp): { hits: string[]; seen: number } {
  const hits: string[] = [];
  const gitKeys = scopeSpans(src, GIT_SOURCE_KEYS[file] ?? []);
  let seen = 0;
  for (const g of segments(src)) {
    // 카드 화면 원문은 해시 때문에 보존하지만 준비 실패 message 는 API 오류로 그대로 보인다.
    const cardError = file === "src/runner/card.ts" && g.kind === "str" && /\bmessage:\s*$/.test(src.slice(Math.max(0, g.a - 40), g.a));
    if (g.kind === "comment" || g.kind === "regex" || (!cardError && skip.some(([a, b]) => g.a < b && g.b > a))) continue;
    const t = src.slice(g.a, g.b);
    if (!/[가-힣]/.test(t) && !t.includes("—")) continue;
    if (functional(src, g)) continue;
    seen++;
    let m = OLD.exec(t) ?? extra?.exec(t) ?? null;
    if (!m && GIT_COPY_FILES.has(file) && !gitKeys.some(([a, b]) => g.a < b && g.b > a)) {
      const copy = g.kind === "code" ? [...t.matchAll(/>([^<>{]*[가-힣][^<>{]*)/g)].map(part => part[1]).join(" ") : t;
      m = BARE_GIT_TERM.exec(copy);
    }
    if (m) hits.push(`${file}:${src.slice(0, g.a).split("\n").length}: '${m[0]}' - ${t.trim().slice(0, 60)}`);
  }
  return { hits, seen };
}

test("ORB-340 화면: ui/src 의 보이는 글에 옛 용어·긴 줄표가 없다", () => {
  const hits: string[] = [];
  let seen = 0;
  for (const f of walk("ui/src")) {
    const src = readFileSync(join(ROOT, f), "utf8");
    const r = oldTermHits(f, src, spans(src, UI_SKIP_FNS[f] ?? []), UI_OLD);
    hits.push(...r.hits);
    seen += r.seen;
  }
  assert.ok(seen > 1500, `검사한 화면 글이 너무 적다(${seen}) - 검사기가 글을 못 찾고 있다`);
  assert.deepEqual(hits, []);
});

test("reject: 화면에서는 시작·가져오기·담당의 옛 낱말과 활용형을 잡아요", () => {
  for (const label of ["위임 착수", "이슈 집기", "집은 리드", "집을 수 있음", "집어 가져옴", "스스로 집지도 않아요", "먼저 집혀요", "이슈 집음", "리드가 확인해요"]) {
    const text = "const label = " + JSON.stringify(label) + ";";
    assert.equal(oldTermHits("x.tsx", text, [], UI_OLD).hits.length, 1, label);
    assert.deepEqual(oldTermHits("x.ts", text).hits, [], label);
  }
});

test("ORB-527 화면 검사에서 옛 글을 읽는 비교·표 열쇠·주석과 그리드는 유지해요", () => {
  for (const text of [
    'const copy = { "위임 착수": "위임 시작" };',
    'if (line.startsWith("집은 리드: ")) show();',
    '// 위임 착수와 이슈 집기는 옛 글이에요.',
    'const label = "그리드에 집중해요";',
  ]) assert.deepEqual(oldTermHits("x.tsx", text, [], UI_OLD).hits, [], text);
});

test("ORB-340 서버: OrbitError·run 요약·알림·CLI 의 사람용 글에 옛 용어·긴 줄표가 없다(지시문·카드 해시 글은 범위 밖)", () => {
  const hits: string[] = [];
  let seen = 0;
  for (const f of walk("src")) {
    if (Object.hasOwn(SERVER_SKIP_FILES, f)) continue;
    const src = readFileSync(join(ROOT, f), "utf8");
    const r = oldTermHits(f, src, spans(src, [...SERVER_SKIP_FNS["*"]!, ...(SERVER_SKIP_FNS[f] ?? [])]));
    hits.push(...r.hits);
    seen += r.seen;
  }
  assert.ok(seen > 2000, `검사한 서버 글이 너무 적다(${seen})`);
  assert.deepEqual(hits, []);
});

test("reject: 검사기가 옛 용어·긴 줄표를 실제로 잡는다 - 주석·정규식·비교 문자열·지시문은 넘긴다", () => {
  const bad = [
    `const a = "두뇌를 골라 주세요";`,
    `const b = <p>일감 보기</p>;`,
    "const c = `연결했어요 — ${x}`;",
    `const d = { text: "관측 원천 더하기" };`,
    `const e = cond ? "끝난 것도" : "열림";`,
  ];
  for (const s of bad) assert.equal(oldTermHits("x.tsx", s).hits.length, 1, s);
  const ok = [
    `// 두뇌 주석 — 그대로`,
    `/* 일감 */ const a = "이슈";`,
    `const r = /^못 읽음 [—-] /;`,
    `if (reason === "검사 통과·빈틈 없음") x();`,
    `const m = { "옛 두뇌 요약": "새 모델 요약" };`,
    `if (s.startsWith("관측: ")) y();`,
  ];
  for (const s of ok) assert.deepEqual(oldTermHits("x.tsx", s).hits, [], s);
  const src = `const SYSTEM = ["너는 두뇌다"];\nfunction promptFor(a: string): string {\n  return "일감을 처리한다 — " + a;\n}\nconst shown = "모델";`;
  assert.deepEqual(oldTermHits("x.ts", src, spans(src, ["SYSTEM", "promptFor"])).hits, [], "함수 본문까지 빼야 한다(매개변수 괄호만 빼면 안 된다)");
  assert.equal(oldTermHits("x.ts", src).hits.length, 2, "범위를 빼지 않으면 지시문도 잡는다");
});

test("ORB-510 화면에 보이는 worktree·tree는 풀어 쓰고 표의 원문 키와 실행 코드는 유지해요", () => {
  const file = "ui/src/pages/work.tsx";
  for (const source of ['const label = "worktree 에서 고쳐요";', 'const label = <span>tree를 확인해요</span>;']) {
    assert.equal(oldTermHits(file, source).hits.length, 1, source);
  }
  for (const source of [
    'const label = "작업 폴더(worktree)에서 고쳐요";',
    'const label = <span>변경 내용(tree)을 확인해요</span>;',
    'const outcomes = { "worktree-failed": "작업 폴더 없음" };',
    'const copy = { "고정 tree": "고정한 변경 내용" };',
    'const tree = r.refs.tree; const label = <span>변경 내용 {tree}</span>;',
  ]) assert.deepEqual(oldTermHits(file, source).hits, [], source);
});

test("reject: 메모리·branch·연결·로그 파일의 남은 옛 표현도 잡고 자연스러운 가지·과거 시제는 유지한다", () => {
  for (const s of [
    'const title = "기억 보기";',
    'const title = "인계 문서";',
    'const title = "대상 가지";',
    'const label = <span>가지</span>;',
    'const help = "끝 파일";',
    'const why = "이을 Orbit 사람을 골라 주세요";',
    'const why = "새 대화에서 이어 주세요";',
  ]) assert.equal(oldTermHits("x.tsx", s).hits.length, 1, s);
  for (const s of [
    'const text = "여러 가지 설정";',
    'const text = "마찬가지예요";',
    'const text = "대화를 이어 가지 못했어요";',
    'const text = "원격에 올라가지 않은 커밋이에요";',
    'const text = "그때 모두 멈춤 중이었어요";',
  ]) assert.deepEqual(oldTermHits("x.tsx", s).hits, [], s);
});

test("reject: 주석에 든 제외 함수 이름과 실제 호출 뒤 문구가 검사에서 빠지지 않는다", () => {
  const comment = '// migrate(db, module, steps)\nconst shown = "두뇌 연결 — 확인해 주세요";';
  assert.equal(oldTermHits("x.ts", comment, spans(comment, ["migrate"])).hits.length, 1, "주석의 함수 이름이 다음 화면 문구까지 제외했다");
  const call = 'dataBlock("자료", "두뇌 지시문");\nconst shown = "일감 보기";';
  const hits = oldTermHits("x.ts", call, spans(call, ["dataBlock"])).hits;
  assert.equal(hits.length, 1, "지시문 호출 바로 뒤의 사람용 글까지 제외했다");
  assert.match(hits[0]!, /일감/);
});

test("reject: 카드 해시 원문은 남겨도 준비 실패 오류는 사람용 문구로 검사한다", () => {
  const src = 'const OPTIONS = [{ label: "두뇌" }];\nfunction assessPrepared() { if (changed) return { message: "고정 정책이 바뀌었다 — 다시 확인하세요" }; return { question: "일감 보기" }; }';
  const hits = oldTermHits("src/runner/card.ts", src, spans(src, ["OPTIONS", "assessPrepared"])).hits;
  assert.equal(hits.length, 1);
  assert.match(hits[0]!, /고정 정책/);
});

// ── ORB-436 레인 D: 서버의 사람 글에 번역투가 다시 들어오지 않는다 ──
// 무늬는 말투 기계 셈(copy-lint)과 같은 표(docs/research/ux-2026-11/ruler-copy-patterns.json 의 translationese)를 읽는다.
// 범위 밖은 같은 갈래표(ruler-copy-scope.json)의 model 뿐이다 - 두뇌 호출로만 가는 지시문이고, 근거는 갈래표의 why 에 있다.
// bound(확인값 · 증명 지문 · 저장 비교에 묶인 글)는 지금 바꾸지 못할 뿐 사람이 읽는 글이라 걷는다. 남은 것은 아래 표에 까닭과 함께 둔다.
type ScopeGroup = { files?: Record<string, string>; names?: Record<string, { names: string[]; why: string }> };
const COPY_SCOPE = JSON.parse(readFileSync(join(ROOT, "docs/research/ux-2026-11/ruler-copy-scope.json"), "utf8")) as { model: ScopeGroup; bound: ScopeGroup };
const TRANSLATIONESE = (JSON.parse(readFileSync(join(ROOT, "docs/research/ux-2026-11/ruler-copy-patterns.json"), "utf8")) as { translationese: { id: string; re: string }[] })
  .translationese.map((p) => [p.id, new RegExp(p.re)] as const);

/** 갈래표 이름의 범위 - spans 와 같되, 값이 따옴표 글인 속성 · 상수(예: description: "…")는 그 글만 덮는다(옆 칸 · 뒤 글까지 빼지 않게). */
export function scopeSpans(src: string, names: readonly string[]): [number, number][] {
  const segs = segments(src);
  const code = segs.filter((g) => g.kind === "code");
  const out: [number, number][] = [];
  for (const nm of names) {
    const generic = spans(src, [nm]);
    for (const m of src.matchAll(new RegExp(String.raw`(function ${nm}\b|const ${nm}\b|\b${nm}\(|\b${nm}: )`, "g"))) {
      if (!code.some((g) => m.index >= g.a && m.index < g.b)) continue;
      let i = m.index + m[0].length;
      if (m[0].startsWith("const ")) { while (i < src.length && src[i] !== "=") i++; i++; }
      while (i < src.length && /\s/.test(src[i]!)) i++;
      const str = src[i] === '"' || src[i] === "'" ? segs.find((g) => g.kind === "str" && g.a === i) : undefined;
      if (str) out.push([m.index, str.b]);
      else out.push(...generic.filter(([a]) => a === m.index));
    }
  }
  return out;
}

/** 사람 글(주석 · 정규식 · 비교 글 · 표 열쇠 · skip 범위 밖의 문자열)에서 번역투 무늬를 찾는다. 글은 따옴표 · 템플릿 이음매를 벗겨 본다. */
export function translationeseHits(src: string, skip: [number, number][] = []): { hits: { line: number; id: string; text: string }[]; seen: number } {
  const hits: { line: number; id: string; text: string }[] = [];
  let seen = 0;
  for (const g of segments(src)) {
    if (g.kind !== "str" || skip.some(([a, b]) => g.a < b && g.b > a) || functional(src, g)) continue;
    const t = src.slice(g.a, g.b).replace(/^["'`}]/, "").replace(/(?:["'`]|\$\{)$/, "");
    if (!/[가-힣]/.test(t)) continue;
    seen++;
    for (const [id, re] of TRANSLATIONESE) if (re.test(t)) hits.push({ line: src.slice(0, g.a).split("\n").length, id, text: t });
  }
  return { hits, seen };
}

/**
 * 남긴 번역투 - 파일마다 [글 조각, 까닭]. 걸린 글은 조각 하나를 담아야 하고, 조각마다 아직 걸린 글이 있어야 한다(고치면 여기서 지운다).
 */
const SAME_AS_UI_STATUS = "화면 상태 낱말(ui/src/lib/labels.ts 의 사용 가능 · 사용 불가)과 같은 말 - 터미널만 바꾸면 말이 갈린다";
const START_CARD = "착수 카드 선택지(START_OPTIONS) - 승인 카드 viewHash 에 든다(approvals.ts:151). 바꾸면 열린 카드가 밀려난다";
const DECISION_CARD = "결정 카드 선택지(OPTIONS) - 카드 화면 해시(runner/card.ts viewHash)에 든다(#436 마). 화면은 바꿔 보이는 표로 고친다";
const SERVER_TRANSLATIONESE_LEFT: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  "src/cli/doctor.ts": [["사용 불가", SAME_AS_UI_STATUS]],
  "src/cli/exec.ts": [["사용 불가", SAME_AS_UI_STATUS]],
  "src/cli/tracker.ts": [["사용 불가", SAME_AS_UI_STATUS]],
  "src/tracker/tracker.ts": [["사용 불가", SAME_AS_UI_STATUS]],
  "src/cli/org.ts": [["확인 불가", "화면 비밀 상태 낱말(ui/CLAUDE.md 의 있음 · 없음 · 확인 불가)과 같은 말"]],
  "src/sism/report.ts": [["해당 없음", "비율을 낼 수 없는 칸 - 화면 sism.tsx 의 같은 칸과 같은 말"]],
  "src/delegate/start-card.ts": [["거절로 기록합니다", START_CARD], ["보류로만 기록합니다", START_CARD]],
  "src/runner/card.ts": [["승인으로 접수하고", DECISION_CARD], ["거절로 접수합니다", DECISION_CARD], ["보류로만 기록합니다", DECISION_CARD]],
  "src/web/api/core.ts": [["주소 변경 여부", "레인 B 가 같은 묶음에서 고치는 파일이라 손대지 않음(#436)"]],
};

test("ORB-436 서버: 사람에게 가는 글에 번역투 무늬(습니다 · 됩니다 · 여부 · 해당 · 진행 · 불가 …)가 없다 - 모델 지시문만 범위 밖", () => {
  const found: string[] = [];
  let seen = 0;
  for (const f of walk("src")) {
    if (Object.hasOwn(COPY_SCOPE.model.files ?? {}, f)) continue;
    const src = readFileSync(join(ROOT, f), "utf8");
    const names = [...(COPY_SCOPE.model.names?.["*"]?.names ?? []), ...(COPY_SCOPE.model.names?.[f]?.names ?? [])];
    const r = translationeseHits(src, scopeSpans(src, names));
    seen += r.seen;
    for (const h of r.hits) if (!(SERVER_TRANSLATIONESE_LEFT[f] ?? []).some(([frag]) => h.text.includes(frag))) found.push(`${f}:${h.line} ${h.id} ${h.text.trim().slice(0, 70)}`);
  }
  assert.ok(seen > 2000, `검사한 서버 글이 너무 적다(${seen}) - 검사기가 글을 못 찾고 있다`);
  assert.deepEqual(found, [], "새 번역투 - 해요체 · 쉬운 말로 고친다(화면 글 규칙과 같다)");
  // 남긴 목록이 낡지 않게 - 조각마다 아직 걸린 글이 있어야 한다
  for (const [f, frags] of Object.entries(SERVER_TRANSLATIONESE_LEFT)) {
    const hits = translationeseHits(readFileSync(join(ROOT, f), "utf8")).hits;
    for (const [frag, why] of frags) assert.ok(why.trim().length > 0 && hits.some((h) => h.text.includes(frag)), `${f}: 남긴 목록의 '${frag}' 는 이제 걸리지 않는다 - 목록에서 지운다`);
  }
});

test("ORB-436 갈래표: 모든 항목에 근거(why)가 있고, 이름마다 그 파일에서 범위를 실제로 찾는다", () => {
  for (const kind of ["model", "bound"] as const) {
    const g = COPY_SCOPE[kind];
    for (const [f, why] of Object.entries(g.files ?? {})) {
      assert.ok(why.trim().length > 10, `${kind} ${f}: 근거가 없다`);
      assert.ok(statSync(join(ROOT, f)).isFile(), `${kind} ${f}: 없는 파일`);
    }
    for (const [f, e] of Object.entries(g.names ?? {})) {
      assert.ok(e.why.trim().length > 10, `${kind} ${f}: 근거가 없다`);
      if (f === "*") continue;
      const src = readFileSync(join(ROOT, f), "utf8");
      for (const nm of e.names) assert.ok(scopeSpans(src, [nm]).length > 0, `${kind} ${f}: '${nm}' 범위를 못 찾는다 - 이름이 바뀌었으면 갈래표도 고친다`);
    }
  }
});

test("reject: 번역투 검사기가 사람 글은 잡고, 갈래표 범위 · 비교 글 · 표 열쇠 · 주석 · 정규식은 넘긴다", () => {
  for (const s of [
    `throw new OrbitError("BAD_INPUT", "저장소를 찾을 수 없습니다");`,
    "const why = `승인 여부를 정해 주세요: ${x}`;",
    `io.out("해당 카드가 없어요");`,
    `return { reason: "연결 불가" };`,
  ]) assert.equal(translationeseHits(s).hits.length, 1, s);
  for (const s of [
    `// 저장소를 찾을 수 없습니다`,
    `if (old === "저장소를 찾을 수 없습니다") x();`,
    `const r = /설치 여부/;`,
    `const m = { "옛 글 됩니다": "새 글" };`,
  ]) assert.deepEqual(translationeseHits(s).hits, [], s);
  const src = `const SYSTEM = ["해요체로 쓴다 - '했습니다'가 아니다"];\nconst t = { description: "도구 설명이 있습니다", label: "사람 글이 있습니다" };\nconst shown = "보이는 글이 있습니다";`;
  const hits = translationeseHits(src, scopeSpans(src, ["SYSTEM", "description"])).hits.map((h) => h.text);
  assert.deepEqual(hits, ["사람 글이 있습니다", "보이는 글이 있습니다"],"범위는 그 이름의 값만 - 옆 칸 · 뒤 글은 걷는다");
  assert.equal(translationeseHits(src).hits.length, 4, "범위를 빼지 않으면 지시문 · 도구 설명도 잡는다");
});
