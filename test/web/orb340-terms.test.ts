// ORB-340 — 사람이 보는 문구에 억지 한글 용어(두뇌·일감·관측·창구·금고…)와 긴 줄표가 다시 들어오지 않는다.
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
/** 아주 작은 TS/TSX 토크나이저 — 주석·정규식·문자열과 나머지(JSX 글 포함)를 가른다. */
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

/** 옛 서버 글·저장된 글을 맞춰 보는 자리(비교·찾기·객체 키·RegExp 원문)의 문자열 — 옛 말이 있어야 맞는다. */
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

/** 서버에서 범위 밖인 것과 이유. 파일 통째 또는 함수·상수 이름. */
const SERVER_SKIP_FILES: Readonly<Record<string, string>> = {
  "src/runner/review-parse.ts": "AI 리뷰 지시문 — 지시문 해시가 리뷰 프로파일 지문에 든다",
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
  // DB 에 저장하고 글자 그대로 다시 비교하는 고정 표지 — 바꾸면 옛 행을 못 알아본다(Codex 리뷰 ORB-340)
  "src/budget/ledger.ts": ["BRAINLESS_FIX", "DEPLOY_FIX"],
  "src/delegate/start-card.ts": ["START_OPTIONS", "ESTOP_WAIT"],
  "src/gateway/deliver.ts": ["IN_FLIGHT"],
  "src/observe/transport.ts": ["HOST_UNCONFIRMED_OLD"],
};
/** 화면에서 범위 밖 — 서버 고정 표지와 글자까지 같아야 하는 비교용 상수. */
const UI_SKIP_FNS: Readonly<Record<string, readonly string[]>> = {
  "ui/src/pages/work.tsx": ["ESTOP_WAIT"],
  // 저장된 실행 요약에서 고지만 걷어 내는 대조 문장과 구분자 배열.
  "ui/src/lib/run-text.ts": ["RUN_SANDBOX_NOTES", "sep"],
};

export function oldTermHits(file: string, src: string, skip: [number, number][] = []): { hits: string[]; seen: number } {
  const hits: string[] = [];
  let seen = 0;
  for (const g of segments(src)) {
    // 카드 화면 원문은 해시 때문에 보존하지만 준비 실패 message 는 API 오류로 그대로 보인다.
    const cardError = file === "src/runner/card.ts" && g.kind === "str" && /\bmessage:\s*$/.test(src.slice(Math.max(0, g.a - 40), g.a));
    if (g.kind === "comment" || g.kind === "regex" || (!cardError && skip.some(([a, b]) => g.a < b && g.b > a))) continue;
    const t = src.slice(g.a, g.b);
    if (!/[가-힣]/.test(t) && !t.includes("—")) continue;
    if (functional(src, g)) continue;
    seen++;
    const m = OLD.exec(t);
    if (m) hits.push(`${file}:${src.slice(0, g.a).split("\n").length}: '${m[0]}' — ${t.trim().slice(0, 60)}`);
  }
  return { hits, seen };
}

test("ORB-340 화면: ui/src 의 보이는 글에 옛 용어·긴 줄표(—)가 없다", () => {
  const hits: string[] = [];
  let seen = 0;
  for (const f of walk("ui/src")) {
    const src = readFileSync(join(ROOT, f), "utf8");
    const r = oldTermHits(f, src, spans(src, UI_SKIP_FNS[f] ?? []));
    hits.push(...r.hits);
    seen += r.seen;
  }
  assert.ok(seen > 1500, `검사한 화면 글이 너무 적다(${seen}) — 검사기가 글을 못 찾고 있다`);
  assert.deepEqual(hits, []);
});

test("ORB-340 서버: OrbitError·run 요약·알림·CLI 의 사람용 글에 옛 용어·긴 줄표(—)가 없다(지시문·카드 해시 글은 범위 밖)", () => {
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

test("reject: 검사기가 옛 용어·긴 줄표를 실제로 잡는다 — 주석·정규식·비교 문자열·지시문은 넘긴다", () => {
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
