// ORB-260 - 화면에 닿는 서버 문구는 해요체, 'CODE:' 접두는 보조 표지로, 막힘 코드는 다음 길, 조사는 받침에 맞게.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import * as plain from "../../ui/src/lib/plain.ts";
import { hiddenChatLines } from "../../ui/src/lib/clarify.ts";
import { ApiError } from "../../ui/src/lib/api.ts";
import { objectParticle, topicParticle } from "../../ui/src/lib/confirm.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const read = (p: string): string => readFileSync(join(ROOT, p), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(join(ROOT, dir))) {
    const p = join(dir, n);
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(n)) out.push(relative(ROOT, join(ROOT, p)).replaceAll("\\", "/"));
  }
  return out;
}

// ── 서버: OrbitError·bad 의 사람용 글에 '-다' 문장 끝이 없다 ──

/** `new OrbitError(` · `bad(` 의 괄호 범위(문자열 안 괄호는 세지 않는다). */
function callSpans(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/new OrbitError\(|\bbad\(/g)) {
    let i = m.index! + m[0].length;
    let depth = 1;
    let q: string | null = null;
    while (i < s.length && depth > 0) {
      const c = s[i]!;
      if (q) {
        if (c === "\\") { i += 2; continue; }
        if (c === q) q = null;
      } else if (c === '"' || c === "'" || c === "`") q = c;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
      i++;
    }
    out.push(s.slice(m.index!, i));
  }
  return out;
}
const LITERAL = /"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
/**
 * 문장 끝 '-다' - 과거(…았다·었다·했다·됐다), 현재(…ㄴ다·는다), 합쇼체(…니다), 지정사(…이다·…다), 없다·있다·않다.
 * 사전형 이음('읽다 시간이'·'합치다 충돌')과 '보다·마다' 는 문장 끝이 아니라 치지 않는다.
 */
function plainEnding(text: string): string | null {
  for (const m of text.matchAll(/([가-힣]+다)(?=$|[\s"`.,:;!?)\]-·(/]|\$\{|\\n)/g)) {
    const w = m[1]!;
    if (w.length < 2 || /(보다|마다)$/.test(w)) continue;
    const prev = w.charCodeAt(w.length - 2) - 0xac00;
    const final = prev >= 0 && prev <= 11171 ? prev % 28 : -1;
    if (final === 20 || final === 4 || /(니다|이다|없다|있다|않다|는다)$/.test(w)) return w;
    // 받침 없는 낱말 + 다(코드다·모양이다 줄임) - 뒤에 띄고 한글이 이어지면 '-다가' 이음이라 문장 끝이 아니다
    if (!/^ [가-힣]/.test(text.slice(m.index! + w.length))) return w;
  }
  return null;
}

test("ORB-260 서버: OrbitError·bad 로 화면에 나가는 글은 해요체 - '-다' 문장 끝이 남으면 실패(터미널 전용 src/cli·*/cli.ts 는 범위 밖)", () => {
  const files = walk("src").filter((f) => !f.startsWith("src/cli/") && !f.endsWith("/cli.ts"));
  assert.ok(files.length > 100, "서버 파일을 못 읽었다");
  const bad: string[] = [];
  let seen = 0;
  for (const f of files) {
    for (const span of callSpans(read(f))) {
      for (const m of span.matchAll(LITERAL)) {
        const t = m[1] ?? m[2] ?? "";
        if (!/[가-힣]/.test(t)) continue;
        seen++;
        const w = plainEnding(t);
        if (w !== null) bad.push(`${f}: '${w}' - ${t.slice(0, 80)}`);
      }
    }
  }
  assert.ok(seen > 300, `검사한 한국어 오류 글이 너무 적다(${seen}) - 검사기가 글을 못 찾고 있다`);
  assert.deepEqual(bad, []);
});

test("reject: 검사기가 '-다' 끝을 실제로 잡는다 - 과거·현재·합쇼체·지정사·없다, 이음·비교는 통과", () => {
  for (const s of ["카드가 없다: x", "읽지 못했다", "명령 이름이 겹친다", "기록합니다.", "코드다 - 다시", "실행 중이다", "권한이 이미 바뀌었다"]) assert.notEqual(plainEnding(s), null, s);
  for (const s of ["카드가 없어요: x", "실제로 합치다 충돌이 났어요", "원격을 읽다 시간이 초과됐어요", "사용량보다 커야 해요", "종류마다 하나예요", "1~100자예요"]) assert.equal(plainEnding(s), null, s);
});

// ── 화면: 코드 접두 떼기 · 다음 길 ──

test("ORB-260 splitCode: '<코드>: <이유>' 는 이유만 보이고 코드는 따로 - 접두가 없으면 그대로", () => {
  assert.deepEqual(plain.splitCode("ESTOP: 모두 멈춤 중이라 시작하지 않았어요"), { code: "ESTOP", text: "모두 멈춤 중이라 시작하지 않았어요" });
  assert.deepEqual(plain.splitCode("BUDGET_HARD: 예산 한도에 닿았어요"), { code: "BUDGET_HARD", text: "예산 한도에 닿았어요" });
  assert.deepEqual(plain.splitCode("no_isolated_executor: 격리 실행 환경이 없어요"), { code: "no_isolated_executor", text: "격리 실행 환경이 없어요" });
  assert.equal(plain.plainText("ESTOP: 모두 멈춤"), "모두 멈춤");
});

test("reject: 코드처럼 보이지 않는 앞말은 떼지 않는다 - 소문자 낱말·한글·코드만 있는 글", () => {
  for (const s of ["tree: abc 가 바뀌었어요", "base: main", "검사: 실패", "ESTOP", "ESTOP: ", "AB: 너무 짧은 코드"]) assert.deepEqual(plain.splitCode(s), { code: null, text: s }, s);
});

test("ORB-260 nextSteps: 막힘 코드별 다음 길 - 예산·하트비트·실행 환경(+프로젝트), 모르는 코드는 길을 지어내지 않는다", () => {
  assert.deepEqual(plain.nextSteps("BUDGET_HARD"), [{ text: "예산 보기", href: "#/budget" }]);
  assert.deepEqual(plain.nextSteps("BUDGET_UNSET"), [{ text: "예산 정하러 가기", href: "#/budget" }]); // ORB-292: 미설정은 정하러 가는 길
  assert.deepEqual(plain.nextSteps("ESTOP"), [{ text: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" }]);
  assert.deepEqual(plain.nextSteps("no_isolated_executor", "p 1"), [
    { text: "실행 환경 정하기", href: "#/exec" },
    { text: "이 PC 무인 실행 허용 요청", href: "#/projects/p%201" },
  ]);
  for (const c of ["HOLD", "CONFLICT", "FORBIDDEN", "", null, undefined]) assert.deepEqual(plain.nextSteps(c), [], String(c));
});

test("ORB-260 ApiError: 보이는 글에서 코드 접두를 떼고(hint), 원문은 raw 에 남는다 - 배포 코드 번역은 그대로", () => {
  const e = new ApiError(409, { message: "ESTOP: 모두 멈춤(ESTOP) 중이라 시작하지 않았어요", code: "HOLD" });
  assert.equal(e.message, "모두 멈춤(ESTOP) 중이라 시작하지 않았어요");
  assert.equal(e.hint, "ESTOP");
  assert.equal(e.code, "HOLD");
  assert.equal(e.raw, "ESTOP: 모두 멈춤(ESTOP) 중이라 시작하지 않았어요");
  const plainErr = new ApiError(404, { message: "이슈가 없어요: w1", code: "NOT_FOUND" });
  assert.equal(plainErr.message, "이슈가 없어요: w1");
  assert.equal(plainErr.hint, null);
});

test("ORB-260 errorView: 없는 대상은 '찾지 못했어요', 막힘 코드는 작은 표지와 다음 길", () => {
  const nf = plain.errorView(new ApiError(404, { message: "이슈가 없어요: w1", code: "NOT_FOUND" }));
  assert.deepEqual([nf.title, nf.text, nf.notFound, nf.code, nf.steps], ["찾지 못했어요", "이슈가 없어요: w1", true, null, []]);
  const held = plain.errorView(new ApiError(409, { message: "BUDGET_HARD: 예산 한도에 닿았어요", code: "HOLD" }));
  assert.deepEqual([held.title, held.text, held.notFound, held.code, held.steps], ["읽지 못했어요", "예산 한도에 닿았어요", false, "BUDGET_HARD", [{ text: "예산 보기", href: "#/budget" }]]);
  const raw = plain.errorView(new Error("ESTOP: 모두 멈춤"));
  assert.deepEqual([raw.text, raw.code], ["모두 멈춤", "ESTOP"]);
});

test("ORB-260 heldToast: 위임 보류 알림은 코드 없이 이유만, 막힘 코드면 그 화면으로 가는 버튼", () => {
  const t = plain.heldToast("ESTOP: 모두 멈춤(ESTOP) 중이라 시작하지 않았어요");
  assert.equal(t.text, "보류됐어요: 모두 멈춤(ESTOP) 중이라 시작하지 않았어요");
  assert.equal(t.tone, "warn");
  assert.equal(t.action?.label, "하트비트에서 모두 멈춤 풀기");
  const loc = { hash: "#/work/w1" };
  const g = globalThis as { location?: unknown };
  const before = g.location;
  g.location = loc;
  try { t.action!.run(); } finally { g.location = before; }
  assert.equal(loc.hash, "#/heartbeat");
  const other = plain.heldToast("검사 대기 중이에요");
  assert.deepEqual(other, { text: "보류됐어요: 검사 대기 중이에요", tone: "warn" });
  assert.deepEqual(plain.heldToast(null), { text: "보류됐어요", tone: "warn" });
});

// ── 조사 ──

test("ORB-260 조사: 받침 따라 '으로/로'·'이/가'·'을/를' - ㄹ 받침은 '로', 영문은 읽는 소리로(ORB-293)", () => {
  assert.equal(plain.ro("시작"), "으로");
  assert.equal(plain.ro("보류"), "로");
  assert.equal(plain.ro("끝"), "으로");
  assert.equal(plain.ro("한도 올리고 재개"), "로");
  assert.equal(plain.ro("파일"), "로", "ㄹ 받침은 '로'");
  assert.equal(plain.ro("approve"), "로", "영문은 읽는 소리로(어프루브, ORB-293)");
  assert.equal(plain.ro(""), "로", "모르면 병기 대신 받침 없는 쪽(ORB-293)");
  assert.equal(plain.ro(undefined), "로");
  assert.equal(plain.josa("에이전트", "이", "가"), "가");
  assert.equal(plain.josa("담당", "이", "가"), "이");
  assert.equal(plain.josa("'장애'", "을", "를"), "를", "따옴표 뒤의 글자를 본다");
  assert.equal(plain.josa("token", "을", "를"), "을", "영문은 읽는 소리로(토큰, ORB-293)");
  assert.equal(objectParticle("이슈"), "를");
  assert.equal(topicParticle("모델"), "은");
});

test("reject: 화면 소스에 '(으)로'·'을(를)'·'이(가)'·'은(는)' 를 손으로 쓰지 않는다 - 조사는 도우미로(plain.ts 의 '모름' 대체 글만 허용)", () => {
  const hits: string[] = [];
  for (const f of walk("ui/src")) {
    if (f === "ui/src/lib/plain.ts") continue;
    read(f).split("\n").forEach((l, i) => {
      if (/^\s*(\/\/|\/?\*)/.test(l)) return;
      if (/\(으\)로|을\(를\)|이\(가\)|은\(는\)/.test(l)) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

// ── 막힘 글 중복 ──

test("ORB-260 만들기 대화: 막힌 채 다시 보내면 같은 이유가 말풍선과 띠에 두 번 보이지 않는다 - 사람이 보낸 말은 남는다", () => {
  const held = { held: true, text: "예산이 없어 모델을 부르지 않았어요" };
  const chat = [{ text: "만들어 줘" }, held, { text: "다시" }, held];
  assert.deepEqual([...hiddenChatLines(chat, true)].sort(), [1, 3], "앞 막힘(같은 글)과 띠로 옮긴 마지막 줄을 숨긴다");
  assert.deepEqual([...hiddenChatLines(chat, false)], [1], "띠가 없으면 마지막 막힘은 말풍선으로 남는다");
  const different = [held, { text: "다시" }, { held: true, text: "다른 이유예요" }];
  assert.deepEqual([...hiddenChatLines(different, true)], [2], "다른 이유의 앞 막힘은 숨기지 않는다");
});

// ── 배선 ──

test("ORB-260 배선: 오류 상자는 errorView 를 쓰고, 없는 이슈·승인 카드는 목록으로 가는 버튼을 준다", () => {
  const common = read("ui/src/components/common.tsx");
  assert.match(common, /const v = errorView\(error\);/);
  assert.match(common, /v\.notFound && back &&/);
  assert.match(common, /v\.steps\.map/);
  assert.match(read("ui/src/pages/work.tsx"), /back=\{\{ text: "이슈 목록으로", href: "#\/work" \}\}/);
  assert.match(read("ui/src/pages/approvals.tsx"), /back=\{\{ text: "승인 카드 목록으로", href: "#\/approvals" \}\}/);
  assert.match(read("ui/src/pages/work.tsx"), /heldToast\(r\.hold\)/);
  assert.match(read("ui/src/pages/work.tsx"), /const summary = candidateText\(r\.summary \?\? ""\);[\s\S]*storedReasonText\(r\.error\) : summary/); // ORB-315 요약 검사 이름표도 거친다
  assert.match(read("ui/src/pages/home.tsx"), /const first = copy\.body\.split\("\\n"\)\[0\] \?\? "";\s*let body = storedReasonText\(first\);/, "홈 알림의 첫 줄에서 원인 코드를 걷는다");
});

test("ORB-260 서버: 승인 카드 적용 직전 확인에 걸리면 '카드가 낡아' 가 아니라 만료됐다는 말과 진짜 이유", () => {
  const src = read("src/approvals/approvals.ts");
  assert.doesNotMatch(src, /카드가 낡아/);
  assert.match(src, /`적용 직전 확인에 걸려 카드를 만료했어요\(효력 없음\): \$\{out\.stale\}`/);
});

test("ORB-260 S053: 넘길 수 없는 인증 변수 거절은 쉬운 말과 대신 쓸 모델 키 이름을 준다('자식' 같은 개발자 말 없이)", async () => {
  const { forwardBlockReason } = await import("../../src/runner/secrets.ts");
  const why = forwardBlockReason("GITHUB_TOKEN") ?? "";
  assert.match(why, /^GITHUB_TOKEN: .*넘기지 않아요 - 모델 제공자 키 이름\(예: ANTHROPIC_API_KEY·OPENAI_API_KEY\)을 적어 주세요$/);
  assert.doesNotMatch(why, /자식/);
});
