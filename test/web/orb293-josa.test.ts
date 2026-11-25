// ORB-293 - 조사 고르기(UAT44 S24·S26·S27·S05·S10·S32·S39·S40·S41·S44·S65·S66·S70·K-42·Z-23).
// 서버(src/core/josa.ts)와 화면(ui/src/lib/plain.ts)은 같은 규칙 한 벌씩 - 같은 답을 내는지, 문구에 '을(를)' 같은 병기가 남지 않는지 본다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as server from "../../src/core/josa.ts";
import { fieldName, invalidWhy, missingWhy } from "../../ui/src/lib/form-why.ts";
import * as plain from "../../ui/src/lib/plain.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (p: string): string => readFileSync(join(ROOT, p), "utf8").replaceAll("\r\n", "\n");
const obj = (w: string): string => server.josa(w, "을", "를");
const subj = (w: string): string => server.josa(w, "이", "가");

test("ORB-293 인수 낱말: Codex·codex·uat-lead·v5·origin·policy.json·uat-box·고객사A", () => {
  assert.equal(`Codex${obj("Codex")}`, "Codex를", "코덱스 - 받침 없음");
  assert.equal(`codex${obj("codex")}`, "codex를");
  assert.equal(`uat-lead${subj("uat-lead")}`, "uat-lead가", "리드 - 받침 없음");
  assert.equal(`v5${obj("v5")}`, "v5를", "오 - 받침 없음");
  assert.equal(`v5${server.josa("v5", "은", "는")}`, "v5는");
  assert.equal(`origin${server.ro("origin")}`, "origin으로", "오리진 - ㄴ 받침");
  assert.equal(`.orbit/policy.json${subj(".orbit/policy.json")}`, ".orbit/policy.json이", "제이슨 - ㄴ 받침");
  assert.equal(`uat-box${obj("uat-box")}`, "uat-box를", "박스 - 받침 없음");
  assert.equal(`UAT-고객사A${obj("UAT-고객사A")}`, "UAT-고객사A를", "에이 - 받침 없음");
});

test("ORB-293 읽는 소리 표: 한글 받침 · 숫자 · 알파벳 이름 · 영문 끝 철자 · 끝 따옴표·별표 건너뛰기", () => {
  const cases: [string, "을" | "를"][] = [
    ["이슈", "를"], ["모델", "을"], ["'UAT44 자동 집기'", "를"], ["dev-lead", "를"], ["uat44-e22-lead", "를"], ["test-first-helper", "를"],
    ["0", "을"], ["1", "을"], ["2", "를"], ["3", "을"], ["6", "을"], ["7", "을"], ["8", "을"], ["9", "를"], ["10", "을"], ["100", "을"], ["1000", "을"], ["20000", "을"], ["UAT44", "를"], ["v12", "를"],
    ["A", "를"], ["L", "을"], ["M", "을"], ["N", "을"], ["R", "을"], ["PR", "을"], ["AI", "를"], ["URL", "을"], ["SSH", "를"], ["LLM", "을"], ["API", "를"],
    ["ESTOP", "을"], ["STALE", "을"], ["JSON", "을"], ["HTTP", "를"], ["PASS", "를"],
    ["token", "을"], ["main", "을"], ["local", "을"], ["file", "을"], ["name", "을"], ["line", "을"], ["string", "을"],
    ["git", "을"], ["chat", "을"], ["commit", "을"], ["test", "를"], ["lint", "를"], ["root", "를"], ["out", "을"],
    ["app", "을"], ["web", "을"], ["job", "을"], ["GitLab", "을"], ["GitHub", "를"], ["typecheck", "를"], ["type", "을"], ["help", "를"],
    ["mac", "을"], ["lock", "을"], ["slack", "을"], ["book", "을"], ["grok", "을"], ["task", "를"], ["sync", "를"],
    ["claude-code", "를"], ["approve", "를"], ["server", "를"], ["policy", "를"], ["Jenkins", "를"], ["gemini", "를"],
    ["호스트 *", "를"], ["(모름)", "을"], ["끝.", "을"],
  ];
  for (const [w, want] of cases) assert.equal(obj(w), want, w);
  // '(으)로' - ㄹ 받침과 받침 없음은 '로'
  for (const [w, want] of [["파일", "로"], ["시작", "으로"], ["local", "로"], ["PR", "로"], ["origin", "으로"], ["main", "으로"], ["approve", "로"], ["10", "으로"], ["1", "로"]] as const) assert.equal(server.ro(w), want, w);
});

test("ORB-293 모르는 끝(빈 글·기호·이모지·한자)은 병기 대신 받침 없는 쪽 - 화면·서버 어디에도 '을(를)'이 나오지 않는다", () => {
  for (const w of ["", "   ", "🚀", "漢", "---", null, undefined]) {
    assert.equal(server.finalSound(w), null, String(w));
    assert.equal(obj(w as string), "를");
    assert.equal(server.ro(w), "로");
    assert.equal(plain.josa(w, "을", "를"), "를");
    assert.equal(plain.ro(w), "로");
  }
});

test("ORB-293 서버와 화면의 조사 규칙은 같은 답을 낸다", () => {
  const words = [
    "이슈", "에이전트", "파일", "Codex", "codex", "uat-lead", "v5", "origin", ".orbit/policy.json", "uat-box", "UAT-고객사A", "approve", "token", "",
    "ESTOP", "PR", "GitHub", "GitLab", "root", "book", "type", "check", "10", "100000000", "1000000000000", "0007", "x", "Y", "hello world", "\"따옴표\"", "a.b.",
  ];
  // 무작위 조합도 - 한글·영문·숫자·기호 끝
  const pool = "가각간갈감갑갓강개걀abcdeghiklmnoprstuvwxyzABKLMNPRT0123456789-._ '\")*";
  let seed = 293;
  const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
  for (let i = 0; i < 2000; i++) words.push(Array.from({ length: 1 + rnd(8) }, () => pool[rnd(pool.length)]).join(""));
  for (const w of words) {
    assert.equal(plain.josa(w, "을", "를"), server.josa(w, "을", "를"), JSON.stringify(w));
    assert.equal(plain.ro(w), server.ro(w), JSON.stringify(w));
  }
});

test("ORB-293 S66 빈 칸 안내: 칸 이름에서 필수 별표를 빼고, 한 번 제출에 알림은 한 장", () => {
  const f = (label: string) => ({ getAttribute: () => null, labels: [{ textContent: label }] });
  assert.equal(fieldName(f("호스트 *")), "호스트");
  assert.equal(fieldName(f("원격 저장소 경로\n *")), "원격 저장소 경로");
  assert.equal(missingWhy([["호스트", ""], ["원격 저장소 경로", ""]]), "호스트·원격 저장소 경로를 모두 채워 주세요");
  assert.equal(missingWhy([["대상 이름", ""], ["Jenkins 주소", ""], ["고정 job", ""]]), "대상 이름·Jenkins 주소·고정 job을 모두 채워 주세요", "S10");
  assert.equal(fieldName(f("호스트 * \n")), "호스트", "별표 뒤 공백·줄바꿈(Codex r1)");
  assert.match(read("ui/src/components/spec-form.tsx"), /<Field[^\n]*label=\{f\.label\}[^\n]*required=\{f\.required\}/, "필수 이름을 공용 Field에 넘겨야 한다");
  assert.doesNotMatch(read("ui/src/components/spec-form.tsx"), />\s*\*\s*</, "별표를 입력 이름에 직접 붙이면 안 된다");
});

/** 진짜 required-hint.ts 를 흉내 문서 위에 한 번 설치하고, 같은 폼을 여러 번 제출한다 - 브라우저처럼 칸마다 invalid 를 보내고 그 사이에 마이크로태스크를 돌린다. */
function installHint(): { toasts: string[]; submit: (labels: string[]) => Promise<void> } {
  const toasts: string[] = [];
  const handlers: Record<string, ((e: unknown) => void)[]> = {};
  const document = { addEventListener: (t: string, h: (e: unknown) => void) => (handlers[t] ??= []).push(h) };
  const module = { exports: {} as { installRequiredHint: () => void } };
  const code = transformSync(read("ui/src/lib/required-hint.ts"), { loader: "ts", format: "cjs" }).code;
  runInNewContext(code, {
    module, exports: module.exports, document, setTimeout, queueMicrotask,
    require: (name: string) => (name === "./form-why" ? { fieldName, invalidWhy } : name === "./store" ? { toast: (t: string) => toasts.push(t) } : assert.fail(name)),
  });
  module.exports.installRequiredHint();
  const form = { elements: [] as unknown[] }; // 같은 폼 - 제출마다 칸만 바꾼다
  const submit = async (labels: string[]): Promise<void> => {
    form.elements = labels.map((text) => {
      const attrs: Record<string, string> = {};
      // label 안: 이름 글 + 눈에만 보이는 별표(aria-hidden) - 복제본에서 지워지는 것만 이름에 남는다
      const star = { removed: false, remove() { this.removed = true; } };
      const label = { cloneNode: () => ({ querySelectorAll: (sel: string) => (sel.includes('[aria-hidden="true"]') ? [star] : []), get textContent() { return `${text}${star.removed ? "" : " *"}`; } }) };
      return { form, labels: [label], validity: { valid: false, valueMissing: true }, getAttribute: (n: string) => attrs[n] ?? null, setAttribute: (n: string, v: string) => void (attrs[n] = v), focus() {} };
    });
    for (const el of form.elements) {
      for (const h of handlers.invalid ?? []) h({ target: el, preventDefault() {} });
      await Promise.resolve(); // 브라우저는 invalid 하나마다 마이크로태스크를 돌린다
    }
    await new Promise((r) => setTimeout(r, 5));
  };
  return { toasts, submit };
}

test("ORB-293 S66 한 번 제출에 빈 칸이 둘이어도 알림은 한 장, 칸 이름에 별표 없음 - 진짜 required-hint 를 돌린다", async () => {
  const h = installHint();
  await h.submit(["호스트", "원격 저장소 경로"]);
  assert.deepEqual(h.toasts, ["호스트·원격 저장소 경로를 모두 채워 주세요"]);
  // 같은 폼의 다음 제출(다음 태스크)에는 다시 알린다 - 억제가 영구로 남지 않는다(Codex r2)
  await h.submit(["이름"]);
  assert.deepEqual(h.toasts, ["호스트·원격 저장소 경로를 모두 채워 주세요", "이름을 채워 주세요"]);
});

test("ORB-293 보고된 자리는 도우미로: 착수 카드·막힘 카드·정책 없음·스킬 카드·push 확인창", () => {
  assert.match(read("src/delegate/start-card.ts"), /'\$\{workTitle\}'\$\{josa\(workTitle, "을", "를"\)\} \$\{agent\.name\} 에게 위임할까요\?/);
  const gates = read("src/heartbeat/gates.ts");
  assert.match(gates, /\$\{agent\.name\}\$\{josa\(agent\.name, "이", "가"\)\} 계속 막혔어요/);
  assert.match(gates, /\$\{agent\.name\}\$\{josa\(agent\.name, "은", "는"\)\} 지금 멈춰 있어요/);
  assert.match(read("src/runner/policy.ts"), /\$\{POLICY_PATH\}\$\{josa\(POLICY_PATH, "이", "가"\)\} 없고/);
  const skills = read("src/skills/skills.ts");
  assert.match(skills, /지금 켜진 v\$\{cur\.version\}\$\{josa\(String\(cur\.version\), "을", "를"\)\} 바꿔요/);
  assert.match(skills, /\(v\$\{cur\.version\}\$\{josa\(String\(cur\.version\), "은", "는"\)\} 은퇴\)/);
  const mg = read("ui/src/components/merge-gate.tsx");
  assert.match(mg, /confirmTitle=\{`원격 \$\{p\.remote\}\$\{ro\(p\.remote\)\} push 할까요\?`\}/);
  // 화면 도우미를 쓰던 자리(합류 알림·깨우기·지우기·물어요)는 도우미가 영문을 읽게 되어 함께 고쳐진다
  assert.equal(`uat44-e22-lead${plain.josa("uat44-e22-lead", "이", "가")} 합류했어요`, "uat44-e22-lead가 합류했어요");
  assert.equal(`dev-lead${plain.josa("dev-lead", "이", "가")} 물어요`, "dev-lead가 물어요");
});

/** 사람에게 보이는 문구 리터럴에 병기 조사가 0 - 서버·화면 모두(주석 줄은 뺀다). */
test("ORB-293 정적 검사: src·ui/src 문구에 '을(를)'·'이(가)'·'은(는)'·'(으)로'·'과(와)'가 없다", () => {
  const walk = (dir: string): string[] =>
    readdirSync(join(ROOT, dir)).flatMap((n) => {
      const p = `${dir}/${n}`;
      return statSync(join(ROOT, p)).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
    });
  const hits: string[] = [];
  for (const f of [...walk("src"), ...walk("ui/src")]) {
    read(f).split("\n").forEach((l, i) => {
      if (/^\s*(\/\/|\/?\*)/.test(l)) return;
      if (/을\(를\)|이\(가\)|은\(는\)|\(으\)로|과\(와\)/.test(l)) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});
