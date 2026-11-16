// ORB-291 — 맡기기 보류·진단 건너뜀·예산 막힘: 영어 코드가 본문으로 안 보이고(코드는 따로), 사유마다 다음 길, 보이는 말에 '위임' 없음.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { listNotifications, notify, splitReason } from "../../src/notify/notify.ts";
import { createProject } from "../../src/org/projects.ts";
import { codeIn, hideCodes, outcomeLabel, runLine } from "../../ui/src/lib/run-text.ts";
import { localizeDayStarts, localStamp } from "../../ui/src/lib/format.ts";
import { nextSteps } from "../../ui/src/lib/plain.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);
const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p: string): string => readFileSync(join(root, p), "utf8").replaceAll("\r\n", "\n");
const NO_ISO = "no_isolated_executor: 격리 실행 장소도, 적용된 무인 로컬 실행 허용 카드도 없어요 — 실행 장소를 정하거나 프로젝트에서 무인 로컬 실행 허용 카드를 받아 주세요";

test("ORB-291 Z-24 서버: 새 알림 본문에 사유 코드가 남지 않고 code 칸에 따로 — 맨 앞·'— ' 뒤 둘 다, 약어(SSH:)는 코드가 아니다", () => {
  assert.deepEqual(splitReason(`입장 검사에서 막혔어요 — ${NO_ISO}`), { body: `입장 검사에서 막혔어요 — ${NO_ISO.slice("no_isolated_executor: ".length)}`, code: "no_isolated_executor" });
  assert.deepEqual(splitReason("BUDGET_HARD: 예산 한도에 닿았어요"), { body: "예산 한도에 닿았어요", code: "BUDGET_HARD" });
  assert.deepEqual(splitReason("ESTOP: 모두 멈춤 중이에요"), { body: "모두 멈춤 중이에요", code: "ESTOP" });
  assert.deepEqual(splitReason("SSH: 연결을 확인해 주세요"), { body: "SSH: 연결을 확인해 주세요", code: null });
  assert.deepEqual(splitReason("그냥 글"), { body: "그냥 글", code: null });
  // 부르는 곳이 준 코드가 먼저
  assert.deepEqual(splitReason("이유만", "BUDGET_HARD"), { body: "이유만", code: "BUDGET_HARD" });
  const app = memApp();
  const p = createProject(app, { name: "보류" }, "test");
  notify(app, { projectId: p.id, kind: "delegate.held", severity: "warn", title: "맡기기 보류: 일", body: `입장 검사에서 막혔어요 — ${NO_ISO}`, ref: "#/work/x" });
  const n = listNotifications(app)[0]!;
  assert.equal(n.code, "no_isolated_executor");
  assert.doesNotMatch(n.body, /no_isolated_executor/);
  assert.match(n.body, /^입장 검사에서 막혔어요 — 격리 실행 장소도/);
});

test("ORB-291 S03·S76 화면: 예전 글의 소문자 코드도 걷어 내고, 결과 코드(admission:·held:)는 사람 말", () => {
  assert.equal(hideCodes(`진단을 건너뛰었어요 — ${NO_ISO}`).includes("no_isolated_executor"), false);
  assert.equal(hideCodes("맡기기 보류 (no_isolated_executor)"), "맡기기 보류");
  assert.equal(codeIn(`입장 검사에서 막혔어요 — ${NO_ISO}`), "no_isolated_executor");
  assert.equal(codeIn("admission:BUDGET_HARD"), "BUDGET_HARD");
  assert.equal(codeIn("BUDGET_HARD: 한도"), "BUDGET_HARD");
  assert.equal(codeIn("그냥 글"), null);
  assert.doesNotMatch(outcomeLabel("held:hold"), /held|hold|다른 결과/);
  // 멈춤을 푼 뒤의 보류 이력(held:hold:reset, ORB-288)은 그 뜻을 잃지 않는다(묶음 B4 Codex r1)
  assert.equal(outcomeLabel("held:hold:reset"), "보류했어요 — 그 뒤 멈춤을 풀어 다시 집어요");
  const line = runLine({ id: "r", status: "held", outcome: "admission:no_isolated_executor", error: NO_ISO, summary: null, refs: {} } as never);
  assert.doesNotMatch(`${line.text} ${line.reason ?? ""}`, /no_isolated_executor/);
  assert.equal(line.reasonCode, "no_isolated_executor");
});

test("ORB-291 사유마다 그 일로 가는 단추 — 무인 조건 없음·예산·모두 멈춤 (홈 피드·일감 보류 줄 배선)", () => {
  assert.deepEqual(nextSteps("no_isolated_executor", "p1").map((x) => x.href), ["#/exec", "#/projects/p1"]);
  assert.deepEqual(nextSteps("BUDGET_HARD").map((x) => x.href), ["#/budget"]);
  assert.deepEqual(nextSteps("ESTOP").map((x) => x.href), ["#/heartbeat"]);
  const home = read("ui/src/pages/home.tsx");
  assert.match(home, /code: n\.code \?\? codeIn\(n\.body\),/);
  assert.match(home, /steps: stepsOf\(n\.code \?\? codeIn\(n\.body\), n\.projectId, href, estop\),/);
  assert.match(home, /\{item\.steps\?\.map\(\(x\) =>/);
  const work = read("ui/src/pages/work.tsx");
  assert.match(work, /<HoldSteps code=\{holdCode\(r\.outcome, r\.error\)\} projectId=\{w\.projectId\} \/>/);
  assert.match(work, /if \(o\.startsWith\("admission:"\)\) return "입장 검사에서 막혔어요";/, "제목에 코드를 붙였다");
});

test("ORB-291 S07·S08·S53·S74·Z-31 작은 문구 — 사람이 누른 일·멈춤 중 다음 읽기·두뇌 예·착수 카드·예산 창 끝 시각", () => {
  assert.match(read("src/heartbeat/gates.ts"), /사람이 누른 일도 새로 시작하지 않아요/);
  assert.match(read("src/web/api/observe.ts"), /nextReadAt: paused \? null : nextReadAt\(app, s\), readPaused: paused/);
  assert.match(read("ui/src/pages/observe.tsx"), /s\.readPaused === true\s+\? <> · 정기 읽기: 모두 멈춤 중이라 쉬어요<\/>/);
  assert.match(read("ui/src/pages/heartbeat.tsx"), /o\.estop\.on \? <span>다음 틱: 멈춤 중/);
  for (const p of ["src/approvals/kinds.ts", "ui/src/pages/observe.tsx"]) assert.doesNotMatch(read(p), /예: claude/, p);
  assert.match(read("src/delegate/start-card.ts"), /\(우선순위 \$\{work\.priority\} · \$\{KIND_TEXT\[work\.kind\] \?\? work\.kind\} · \$\{work\.version\}번째 판\)/);
  // 예산 창 끝 'YYYY-MM-DD 0시(UTC)' 는 이 PC 시각으로
  assert.equal(localizeDayStarts("창이 끝나는 2026-11-16 0시(UTC)에 풀려요"), `창이 끝나는 ${localStamp("2026-11-16T00:00:00Z")}에 풀려요`);
  assert.equal(localizeDayStarts("시각 없음"), "시각 없음");
});

// ── 보이는 말에 '위임' 없음(정적 검사) ──

const ALLOWED: ReadonlyArray<[string, RegExp]> = [
  // 카드 화면 해시에 든 선택지 글 — 서버 원문은 그대로 두고 화면 번역표(card-text)가 '맡기기'로 바꿔 보인다
  ["src/delegate/start-card.ts", /effect: "적용하면 착수 대기열에 들어가고, 다음 하트비트 틱에 이 스냅샷 그대로 위임을 시작합니다\."/],
  ["ui/src/lib/card-text.ts", /^\s*"적용하면 착수 대기열에 들어가고, 다음 하트비트 틱에 이 스냅샷 그대로 위임을 시작합니다\.": "[^"]*맡기기[^"]*",$/],
  // 두뇌 지시문(사람에게 보이지 않음)
  ["src/skills/summary.ts", /너는 Orbit 의 '스킬 요약' 도우미다|dataBlock\("위임 run 요약"/],
];
function files(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((n) => {
    const p = `${dir}/${n}`;
    return statSync(join(root, p)).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

test("ORB-291 Z-34 사람에게 보이는 서버·화면 글에 '위임'이 없다(주석·두뇌 지시문·터미널 전용·카드 해시 원문 제외)", () => {
  const bad: string[] = [];
  for (const f of [...files("src"), ...files("ui/src")]) {
    if (f.startsWith("src/cli/") || f.endsWith("/cli.ts")) continue;
    read(f).split("\n").forEach((line, i) => {
      if (!line.includes("위임")) return;
      if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)) return;
      const code = line.replace(/\/\/.*$/, "").replace(/\{\/\*.*?\*\/\}/g, "");
      if (!code.includes("위임")) return;
      if (ALLOWED.some(([p, re]) => p === f && re.test(line))) return;
      bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(bad, [], "보이는 글에 '위임'이 남았다 — '맡기기'로");
});
