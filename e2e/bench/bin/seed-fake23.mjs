#!/usr/bin/env node
// 예행용(기록용 아님) - node bin/seed-fake23.mjs <J2|J3> <홈>
// J2·J3 의 시작 상태를 '시험용 모델(fake)'로 만든다. 실제 모델(구독 사용량)을 쓰지 않고 고친 빌드의 화면 흐름만 미리 걷기 위한 것.
//   - 모델 이름은 대본과 같은 'claude'(종류만 fake). 되묻기 대화는 정해 둔 답(질문 2번 → 초안), 위임은 정해 둔 파일 고침.
//   - AI 리뷰는 가짜 리뷰 에이전트(프로필 이름 claude, bin/fake-reviewer.mjs).
//   - 그 밖은 seed-journey.mjs 의 J2·J3 과 같다(예산 하루 30회 · 프로젝트 shop-api · 에이전트 backend-dev [· code-reviewer]).
// 홈은 개발 모드로 등록돼 있어야 한다(daemon.mjs <홈> init --build after --dev). 누름 수는 실제 모델과 답이 달라 참고만 한다.
import { BIN } from "./lib.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ROOT, api, daemon, freshRepo, login, orbit, orbitJson, web } from "./seedlib.mjs";

const [journey, home] = process.argv.slice(2);
if (!["J2", "J3"].includes(journey) || !home) { console.error("사용법: seed-fake23.mjs <J2|J3> <홈>"); process.exit(2); }
const reg = JSON.parse(readFileSync(`${ROOT}/runtime/homes.json`, "utf8"));
if (!reg[home]) { console.error(`등록 안 된 홈: ${home}`); process.exit(2); }
if (!reg[home].dev) { console.error(`${home} 은 개발 모드(dev) 홈이 아니에요 - 시험용 모델 'fake' 를 쓸 수 없어요`); process.exit(2); }
const log = (m) => console.log(`[seed-fake ${journey} ${home}] ${m}`);
const HOME_DIR = `${ROOT}/homes/${home}`;

log(daemon(home, "wipe").split("\n").pop());
const meta = { journey, home, at: new Date().toISOString(), vars: {}, fake: true };
const repo = freshRepo(home);
meta.repo = repo;

// 가짜 리뷰 에이전트 프로필 - 대본이 'AI 리뷰 모델은 claude' 라고 하므로 이름은 claude
mkdirSync(HOME_DIR, { recursive: true });
writeFileSync(`${HOME_DIR}/agents.json`, JSON.stringify({
  schemaVersion: 0,
  default: "claude",
  agents: { claude: { cli: process.execPath, argv: [`${BIN}/fake-reviewer.mjs`], output: "claude-json", timeoutSec: 60 } },
}, null, 2));

// ── 정해 둔 답 ──
const opt = (label, description) => ({ label, description });
const ask = (text, options, recommended, fill = {}) => JSON.stringify({ fill, ask: { text, options, ...(recommended === null ? {} : { recommended }) } });
// J2: 에이전트 만들기 대화 - 질문 2번 뒤 초안
const AGENT_DRAFT = JSON.stringify({
  fill: {},
  draft: { name: "code-reviewer", title: "코드 리뷰 담당", role: "reviewer", does: "shop-api 의 변경을 읽고 버그, 빠진 테스트, 위험한 부분을 한국어로 짚는다", doesNot: "코드를 직접 고치지 않는다", report: "리뷰가 끝날 때마다 짚은 것을 요약해 알린다" },
  notes: "말씀하신 내용으로 초안을 만들었어요.",
});
const AGENT_REPLIES = {
  "asked=0 mode=ask]": ask("리뷰 결과를 어떻게 알려 드릴까요?", [opt("리뷰가 끝날 때마다", "변경 하나를 다 읽으면 바로 요약해요"), opt("하루 한 번", "하루치 리뷰를 모아 요약해요")], 0),
  "asked=1 mode=ask]": ask("테스트가 빠진 변경은 어떻게 할까요?", [opt("필수 지적으로 남기기", "고치거나 사람이 받아들여야 merge 할 수 있어요"), opt("권고로만 남기기", "merge 를 막지 않아요")], null),
  "mode=draft]": AGENT_DRAFT,
  "mode=ask]": AGENT_DRAFT,
};
// J3: 이슈 대화 - 질문 2번 뒤 이슈 초안
const WORK_DRAFT = JSON.stringify({
  fill: { goal: "장바구니 합계로 배송비를 돌려주는 shippingFee(amount) 를 추가한다", done: "50,000원 이상이면 0, 아니면 3,000 을 돌려주고 테스트가 통과한다" },
  draft: { title: "배송비 계산 함수 shippingFee 추가", kind: "task", priority: "P2" },
  notes: "말씀하신 내용으로 이슈 초안을 만들었어요.",
});
const WORK_REPLIES = {
  "asked=0 mode=ask]": ask("경계값 50,000원은 어느 쪽으로 볼까요?", [opt("무료 배송(0원)", "50,000원 이상이면 0원이에요"), opt("배송비 3,000원", "50,000원을 넘어야 0원이에요")], 0),
  "asked=1 mode=ask]": ask("음수나 숫자가 아닌 값이 오면 어떻게 할까요?", [opt("오류를 던지기", "잘못된 입력을 바로 알 수 있어요"), opt("3,000원으로 보기", "조용히 기본 배송비를 돌려줘요")], null),
  "mode=draft]": WORK_DRAFT,
  "mode=ask]": WORK_DRAFT,
};
// 위임: 시범 저장소의 두 파일을 정해 둔 내용으로 고친다(검사 node --test 가 통과하는 변경)
const cart = readFileSync(`${repo}/src/cart.js`, "utf8").replace(/\r\n/g, "\n");
const cartTest = readFileSync(`${repo}/test/cart.test.js`, "utf8").replace(/\r\n/g, "\n");
const EDITS = [
  { path: "src/cart.js", content: cart.replace("module.exports = { subtotal, discount, total };", "// 배송비 - 합계가 50,000원 이상이면 무료\nfunction shippingFee(amount) {\n  if (typeof amount !== \"number\" || Number.isNaN(amount) || amount < 0) throw new TypeError(\"amount 는 0 이상의 숫자여야 해요\");\n  return amount >= 50000 ? 0 : 3000;\n}\n\nmodule.exports = { subtotal, discount, total, shippingFee };") },
  { path: "test/cart.test.js", content: cartTest.replace("const { subtotal, discount, total } = require(\"../src/cart.js\");", "const { subtotal, discount, total, shippingFee } = require(\"../src/cart.js\");") + "\ntest(\"배송비: 50,000원 이상이면 무료\", () => {\n  assert.equal(shippingFee(50000), 0);\n  assert.equal(shippingFee(49999), 3000);\n  assert.throws(() => shippingFee(-1), TypeError);\n});\n" },
];
if (!EDITS[0].content.includes("shippingFee") || !EDITS[1].content.includes("shippingFee(50000)")) throw new Error("시범 저장소 모양이 달라 고칠 내용을 만들지 못했다");

log(daemon(home, "up").split("\n").pop());
const s = `seed-${home}`;
login(s, home);
try {
  // scenario 를 주지 않는다 - 읽기 전용 호출(대화)은 정해 둔 답, 쓰기 호출(위임)은 정해 둔 고침으로 돈다
  api(s, "POST", "/api/brains", {
    name: "claude", label: "시험용 모델(예행)", kind: "fake", auth: { mode: "env" }, permission: "workspace-write", timeoutSec: 600, inactivitySec: 120,
    options: { edits: EDITS, replies: journey === "J2" ? AGENT_REPLIES : WORK_REPLIES, reply: journey === "J2" ? AGENT_DRAFT : WORK_DRAFT },
  });
  const probe = api(s, "POST", "/api/brains/claude/probe", {});
  log("모델 연결 확인: " + String(probe.status ?? JSON.stringify(probe).slice(0, 80)));
  api(s, "POST", "/api/budgets", { scope: "global", metric: "runs", window: "day", limit: 30 });
  const add = orbit(home, ["repo", "add", "."], repo);
  log(add.out.split("\n").pop());
  const project = orbitJson(home, ["project", "list"]).projects.find((p) => p.name === "shop-api");
  meta.projectId = project.id; meta.root = project.repos[0].rootCommit;
  const dev = api(s, "POST", "/api/agents", { name: "backend-dev", role: "builder", projectId: project.id, brain: "claude", reviewBrain: "", reportsTo: "", title: "", heartbeatSec: 300, autoPickup: false, autoStart: false, instructions: "" });
  meta.backendDev = dev.id;
  if (journey === "J3") {
    const rv = api(s, "POST", "/api/agents", { name: "code-reviewer", role: "reviewer", projectId: project.id, brain: "claude", reviewBrain: "", reportsTo: "", title: "코드 리뷰 담당", heartbeatSec: 300, autoPickup: false, autoStart: false, instructions: "shop-api 의 변경을 읽고 버그, 빠진 테스트, 위험한 부분을 한국어로 짚는다. 코드는 직접 고치지 않는다." });
    meta.codeReviewer = rv.id;
  }
} finally { try { web(s, "stop"); } catch { /* 이미 닫힘 */ } }
mkdirSync(`${ROOT}/homes-meta`, { recursive: true });
writeFileSync(`${ROOT}/homes-meta/${home}.json`, JSON.stringify(meta, null, 1));
if (!existsSync(`${ROOT}/homes-meta/${home}.json`)) throw new Error("메타를 쓰지 못했다");
console.log(JSON.stringify({ journey, home, ok: true, fake: true }));
