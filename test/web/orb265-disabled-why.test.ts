// ORB-265 — 꺼진 단추에는 눈에 보이는 이유 한 줄. title(마우스 올림)·자리글·브라우저 풍선만으로 두지 않는다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import * as why from "../../ui/src/lib/form-why.ts";

const UI = new URL("../../ui/src/", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, UI), "utf8").replaceAll("\r\n", "\n");
const files = (dir = ""): string[] =>
  readdirSync(new URL(dir || ".", UI), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (dir + e.name === "components/ui" ? [] : files(`${dir}${e.name}/`)) : e.name.endsWith(".tsx") ? [dir + e.name] : [],
  );

/** 여는 태그 끝(중괄호 밖의 '>')까지 — `=>` 는 건너뛴다. */
function openTag(s: string, at: number): string {
  let depth = 0;
  for (let i = at; i < s.length; i++) {
    const c = s[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0 && s[i - 1] !== "=") return s.slice(at, i + 1);
  }
  return s.slice(at);
}
function propExpr(tag: string, name: string): string | null {
  const at = tag.search(new RegExp(`\\s${name}=\\{`));
  if (at < 0) return null;
  let depth = 0;
  const start = tag.indexOf("{", at);
  for (let i = start; i < tag.length; i++) {
    if (tag[i] === "{") depth++;
    else if (tag[i] === "}" && --depth === 0) return tag.slice(start + 1, i);
  }
  return null;
}

// 이유 줄 없이 꺼질 수 있는 실행 단추 — 이유를 같은 자리에 이미 따로 보이는 것만(최소).
// 바꾼 것이 없어 꺼진 저장 단추는 줄을 깔지 않는다(입력 전부터 같은 줄이 늘어서지 않게) — title 로만.
const ALLOW: Readonly<Record<string, string>> = {
  "components/first-setup.tsx|taken === null": "목록을 못 읽은 이유(LIST_UNREAD)를 같은 줄에 이미 보인다",
  "components/merge-gate.tsx|loading || decide !== true": "결정 권한이 없으면 NO_DECIDE_PUSH 줄을 바로 아래 보인다(ORB-208), loading 은 읽는 중",
  "pages/approvals.tsx|viewer || a.canApply !== true || roleBlock !== null": "바로 아래 roleBlock 줄과 <Why why={…applyWhy…}> 가 보인다(ORB-244)",
  "pages/projects.tsx|role === m.role": "바꾼 것이 없음 - title 로만",
  "pages/org.tsx|!dirty || left < 0 || conflict": "넘친 글자 수 줄·부딪힘 안내가 바로 위에 보이고, 나머지는 바꾼 것이 없음(title)",
  "pages/org.tsx|!dirty": "바꾼 것이 없음 - title 로만",
  "pages/skill-draft.tsx|lockWhy !== null": "질문 카드 - 진행 중 이유는 카드 안 <Why why={draftButtonWhy(lockWhy, closed)}>, 닫힘은 화면 머리 안내(draft-closed) 한 번(ORB-316 재확인 9 · orb316 시험이 고정)",
};

test("ORB-265 꺼질 수 있는 실행 단추는 모두 보이는 이유를 가진다 - disabledReason, 또는 *Why 값을 같은 파일에서 <Why why={…}> 로 보임", () => {
  const bad: string[] = [];
  let seen = 0;
  for (const f of files()) {
    const s = read(f);
    for (const m of s.matchAll(/<ActionButton\b/g)) {
      const tag = openTag(s, m.index);
      const dis = propExpr(tag, "disabled");
      if (dis === null) continue;
      seen++;
      if (/\sdisabledReason=/.test(tag)) continue;
      const ids = [...dis.matchAll(/\b(\w*[Ww]hy\w*)\b/g)].map((x) => x[1]!);
      if (ids.some((id) => new RegExp(`\\bwhy=\\{${id}\\b`).test(s))) continue;
      if (f === "components/merge-gate.tsx" && dis === "!mergeReady") {
        assert.match(s, /!mergeReady && !merged && \(\s*<p [^>]*data-testid="merge-off">[\s\S]*?MERGE_OFF_TEXT/);
        continue;
      }
      if (ALLOW[`${f}|${dis.trim()}`]) continue;
      bad.push(`${f}:${s.slice(0, m.index).split("\n").length} disabled={${dis.trim()}}`);
    }
  }
  assert.ok(seen >= 60, `시험 전제: 꺼질 수 있는 단추 ${seen}개`);
  assert.deepEqual(bad, [], `이유 없이 꺼지는 단추:\n${bad.join("\n")}`);
});

test("ORB-265 이유 함수: 처음 걸린 이유 하나, 빈 칸 이름 모으기, 크기·채점 기준 개수", () => {
  assert.equal(why.firstWhy([false, "a"], null, [true, "b"], "c"), "b");
  assert.equal(why.firstWhy([false, "a"], null), null);
  assert.equal(why.missingWhy([["대상 이름", ""], ["Jenkins 주소", " "], ["고정 job", "x"]]), "대상 이름·Jenkins 주소를 모두 채워 주세요");
  assert.equal(why.missingWhy([["대상 이름", ""]]), "대상 이름을 채워 주세요"); // 조사는 받침으로(ORB-260)
  assert.equal(why.missingWhy([["SSH 소스", ""], ["job", ""]]), "SSH 소스·job을 모두 채워 주세요", "영문은 읽는 소리로(job=잡, ORB-293)");
  assert.equal(why.missingWhy([["a", "x"]]), null);
  assert.equal(why.overSizeWhy(30.5 * 1024, 24), "24KB 를 넘었어요(지금 30.5KB) - 줄여 주세요");
  assert.equal(why.overSizeWhy(24 * 1024, 24), null);
  const nine = Array.from({ length: 9 }, (_, i) => `기준 ${i}`);
  assert.equal(why.evalsWhy([{ id: 1, prompt: "p", expectations: nine }]), "사례 1: 채점 기준은 문장당 8개까지예요(지금 9개)");
  assert.equal(why.evalsWhy([{ id: 2, prompt: " ", expectations: [] }]), "사례 2: 시험 문장을 적어 주세요");
  assert.match(why.evalsWhy([{ id: 3, prompt: "p", expectations: ["a", ""] }])!, /빈 줄/);
  assert.equal(why.evalsWhy([{ id: 4, prompt: "p", expectations: nine.slice(0, 8) }]), null);
  assert.equal(why.draftLockWhy({ status: "closed", busy: null }), "닫힌 대화예요 - 새 대화를 시작해 주세요");
  assert.match(why.draftLockWhy({ status: "open", busy: "test" })!, /시험·채점 중/);
  assert.equal(why.draftLockWhy({ status: "open", busy: null }), null);
});

test("ORB-265 job 경로: 화면 판정이 서버 규칙(src/deploy/store.ts)과 같고, 틀리면 무엇이 틀렸고 예시까지", () => {
  const server = readFileSync(new URL("../../src/deploy/store.ts", import.meta.url), "utf8");
  assert.match(server, /job\.split\("\/"\)\.some\(p => !\/\^\[A-Za-z0-9_ \.-\]\+\$\/\.test\(p\) \|\| p === "\." \|\| p === "\.\."\)\) throw new OrbitError\("BAD_INPUT", "job 경로는 /, "서버 규칙 또는 글이 바뀌었다 - 화면 판정(jobPathWhy)도 같이 바꿔야 한다");
  assert.ok(server.includes(why.JOB_PATH_WHY), "서버 거절 글과 화면 안내가 다르다");
  assert.doesNotMatch(server, /"job 경로 오류"/, "네 글자 오류가 남았다");
  for (const bad of ["../x", "a//b", "a/./b", "/a", "a/", "a/b?c", "한글"]) assert.equal(why.jobPathWhy(bad), why.JOB_PATH_WHY, bad);
  for (const ok of ["job", "folder/job", "my job.v2/sub-1", "", "\tfolder/job\t", "  folder/job "]) assert.equal(why.jobPathWhy(ok), null, JSON.stringify(ok));
  assert.match(server, /const job = text\(input\.job, "job", \{ max: 200 \}\);/, "서버가 job 을 text()(앞뒤 공백 떼기)로 읽지 않으면 화면 판정도 바꿔야 한다");
  assert.match(readFileSync(new URL("../../src/core/errors.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n"), /\.trim\(\)/);
  assert.match(why.JOB_PATH_WHY, /예: folder\/job$/);
});

test("ORB-265 UAT 목록 화면마다 꺼진 단추에 그 이유 글이 이어져 있다", () => {
  const has = (file: string, ...needles: string[]) => {
    const s = read(file);
    for (const n of needles) assert.ok(s.includes(n), `${file}: ${n}`);
  };
  has("pages/skill-draft.tsx", "disabled={saveWhy !== null} disabledReason={draftButtonWhy(saveWhy, closed)}", "evalsWhy(items)", "최대 {MAX_EXPECTATIONS}개 - 지금"); // K-55
  assert.doesNotMatch(read("pages/skill-draft.tsx"), /placeholder="채점 기준은 줄마다 하나, 최대 8개"/, "K-55: 규칙이 자리글에만 있다");
  // A-12 → ORB-294 S23: 이유는 단추 줄 밖에, 실제 단추 이름(「정하기」·「무제한」)으로
  has("components/first-setup.tsx", "<Why why={limitWhy} />", `const limitWhy = limit.trim() === "" ? BUDGET_EMPTY_WHY : null;`, "하루 실행 한도를 적으면 「정하기」를 누를 수 있어요 - 한도 없이 두려면 「무제한」을 눌러 주세요.");
  assert.doesNotMatch(read("components/first-setup.tsx"), /무제한으로 두기'를/, "없는 단추 이름을 가리킨다");
  has("components/agent-builder.tsx", "어떤 에이전트가 필요한지 적으면 시작할 수 있어요"); // B-22
  has("components/deploy.tsx", "className={DEPLOY_FORM} noValidate", "const saveWhy=firstWhy(missing,jobWhy===null?null:JOB_FIX_WHY);", `<Why id={id+"save-why"} why={saveWhy}/>`, `error={fields.get(id+"job")||jobWhy}`); // G-05
  has("pages/budget.tsx", "disabledReason={createWhy}", "대상 프로젝트를 골라 주세요", "한도를 넣거나 '무제한'을 골라 주세요", "한도에 닿아 멈춘 동안은 지우지 못해요", `disabledReason="새 한도를 넣어 주세요(0 은 0 이에요)"`); // I-03·I-09·I-23
  has("pages/memory.tsx", "overSizeWhy(size, max / 1024)"); // K-08
  has("pages/sism.tsx", "확정할 공수가 없어요", "disabledReason={confirmWhy}", "해제할 고객사가 없어요", "disabledReason={linkWhy}"); // K-37·S079
  has("pages/skills.tsx", "disabledReason={proposeWhy}", "스킬을 둘 프로젝트가 없어요"); // S056
  has("pages/channels.tsx", "disabledReason={addWhy}", "사용자 id 는 숫자만이에요"); // S126
  has("pages/exec.tsx", "고를 다른 실행 환경이 없어요"); // Z-23
  // 위 이유 글이 끄는 조건과 한 목록에서 나온다(조건만 바뀌고 이유가 어긋나지 않게)
  assert.match(read("pages/budget.tsx"), /const ready = createWhy === null;/);
  assert.match(read("pages/sism.tsx"), /disabled=\{linkWhy !== null\}/);
  // 계산한 이유를 조건으로 버리지 않는다(Codex r1 — 켜지지 않은 틀의 「끄기」)
  for (const f of files()) assert.doesNotMatch(read(f), /disabledReason=\{[^}]*\? \w*Why : null\}/, f);
});

test("ORB-265 필수 칸: 브라우저 풍선 대신 앱 안내 - 화면 전체에 한 번 걸고, 틀린 칸 이름을 모아 한 줄", () => {
  assert.match(read("main.tsx"), /\ninstallRequiredHint\(\);\n/);
  const hint = readFileSync(new URL("../../ui/src/lib/required-hint.ts", import.meta.url), "utf8");
  assert.match(hint, /"invalid",\s*\(e\) => \{\s*e\.preventDefault\(\);/, "풍선을 막지 않는다");
  assert.match(hint, /setAttribute\("aria-invalid", "true"\)/);
  assert.match(hint, /\}, *\n?\s*true,?\s*\);/);
  assert.equal(why.invalidWhy([{ name: "대상 이름", empty: true }, { name: "주소", empty: false }]), "대상 이름을 채워 주세요");
  assert.equal(why.invalidWhy([{ name: "주소", empty: false }]), "주소의 형식을 확인해 주세요");
  assert.equal(why.invalidWhy([]), null);
  const f = (attrs: Record<string, string>, label?: string) => ({ getAttribute: (n: string) => attrs[n] ?? null, labels: label === undefined ? null : [{ textContent: label }] });
  assert.equal(why.fieldName(f({ "aria-label": "토큰 새 값" })), "토큰");
  assert.equal(why.fieldName(f({}, "  대상\n 이름 ")), "대상 이름");
  assert.equal(why.fieldName(f({ placeholder: "제목" })), "제목");
  assert.equal(why.fieldName(f({})), "필수 칸");
});
