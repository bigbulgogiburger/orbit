// ORB-291 - 맡기기 보류·진단 건너뜀·예산 막힘: 영어 코드가 본문으로 안 보이고(코드는 따로), 사유마다 다음 길, 보이는 말에 '위임' 없음.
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
const NO_ISO = "no_isolated_executor: 격리 실행 환경도, 적용된 이 PC 무인 실행 허용 카드도 없어요 - 실행 환경을 정하거나 프로젝트에서 이 PC 무인 실행 허용 카드를 받아 주세요";

test("ORB-291 Z-24 서버: 새 알림 본문에 사유 코드가 남지 않고 code 칸에 따로 - 맨 앞·'- ' 뒤 둘 다, 약어(SSH:)는 코드가 아니다", () => {
  assert.deepEqual(splitReason(`사전 검사에서 막혔어요 - ${NO_ISO}`), { body: `사전 검사에서 막혔어요 - ${NO_ISO.slice("no_isolated_executor: ".length)}`, code: "no_isolated_executor" });
  assert.deepEqual(splitReason("BUDGET_HARD: 예산 한도에 닿았어요"), { body: "예산 한도에 닿았어요", code: "BUDGET_HARD" });
  assert.deepEqual(splitReason("ESTOP: 모두 멈춤 중이에요"), { body: "모두 멈춤 중이에요", code: "ESTOP" });
  assert.deepEqual(splitReason("SSH: 연결을 확인해 주세요"), { body: "SSH: 연결을 확인해 주세요", code: null });
  assert.deepEqual(splitReason("그냥 글"), { body: "그냥 글", code: null });
  // 부르는 곳이 준 코드가 먼저
  assert.deepEqual(splitReason("이유만", "BUDGET_HARD"), { body: "이유만", code: "BUDGET_HARD" });
  const app = memApp();
  const p = createProject(app, { name: "보류" }, "test");
  notify(app, { projectId: p.id, kind: "delegate.held", severity: "warn", title: "위임 보류: 일", body: `사전 검사에서 막혔어요 - ${NO_ISO}`, ref: "#/work/x" });
  const n = listNotifications(app)[0]!;
  assert.equal(n.code, "no_isolated_executor");
  assert.doesNotMatch(n.body, /no_isolated_executor/);
  assert.match(n.body, /^사전 검사에서 막혔어요 - 격리 실행 환경도/);
});

test("ORB-291 S03·S76 화면: 예전 글의 소문자 코드도 걷어 내고, 결과 코드(admission:·held:)는 사람 말", () => {
  assert.equal(hideCodes(`진단을 건너뛰었어요 - ${NO_ISO}`).includes("no_isolated_executor"), false);
  assert.equal(hideCodes("위임 보류 (no_isolated_executor)"), "위임 보류");
  assert.equal(codeIn(`사전 검사에서 막혔어요 - ${NO_ISO}`), "no_isolated_executor");
  assert.equal(codeIn("admission:BUDGET_HARD"), "BUDGET_HARD");
  assert.equal(codeIn("BUDGET_HARD: 한도"), "BUDGET_HARD");
  assert.equal(codeIn("그냥 글"), null);
  assert.doesNotMatch(outcomeLabel("held:hold"), /held|hold|다른 결과/);
  // 멈춤을 푼 뒤의 보류 이력(held:hold:reset, ORB-288)은 그 뜻을 잃지 않는다(묶음 B4 Codex r1)
  assert.equal(outcomeLabel("held:hold:reset"), "보류했어요 - 그 뒤 멈춤을 풀어 다시 가져와요");
  const line = runLine({ id: "r", status: "held", outcome: "admission:no_isolated_executor", error: NO_ISO, summary: null, refs: {} } as never);
  assert.doesNotMatch(`${line.text} ${line.reason ?? ""}`, /no_isolated_executor/);
  assert.equal(line.reasonCode, "no_isolated_executor");
});

test("ORB-291 사유마다 그 일로 가는 버튼 - 무인 조건 없음·예산·모두 멈춤 (홈 피드·이슈 보류 줄 배선)", () => {
  assert.deepEqual(nextSteps("no_isolated_executor", "p1").map((x) => x.href), ["#/exec", "#/projects/p1"]);
  assert.deepEqual(nextSteps("BUDGET_HARD").map((x) => x.href), ["#/budget"]);
  assert.deepEqual(nextSteps("ESTOP").map((x) => x.href), ["#/heartbeat"]);
  const home = read("ui/src/pages/home.tsx");
  assert.match(home, /code: n\.code \?\? codeIn\(n\.body\),/);
  assert.match(home, /const steps = stepsOf\(n\.code \?\? codeIn\(n\.body\), n\.projectId, href, estop\);[\s\S]*\n\s+steps,/);
  assert.match(home, /\{item\.steps\?\.map\(\(x\) =>/);
  const work = read("ui/src/pages/work.tsx");
  assert.match(work, /<HoldSteps code=\{holdCode\(r\.outcome, r\.error\)\} projectId=\{w\.projectId\} \/>/);
  assert.match(work, /if \(o\.startsWith\("admission:"\)\) return "시작 전 확인에서 멈췄어요";/, "제목에 코드를 붙였다");
});

test("ORB-291 S07·S08·S53·S74·Z-31 작은 문구 - 사람이 누른 일·멈춤 중 다음 읽기·모델 예·착수 카드·예산 창 끝 시각", () => {
  assert.match(read("src/heartbeat/gates.ts"), /사람이 누른 일도 새로 시작하지 않아요/);
  assert.match(read("src/web/api/observe.ts"), /nextReadAt: paused \? null : nextReadAt\(app, s\), readPaused: paused/);
  // ORB-367: 소스 요약 줄의 한 마디 - 멈춤 중이면 "다음 읽기" 대신 쉬는 까닭(곧 읽는다고 말하지 않는다)
  assert.match(read("ui/src/pages/observe.tsx"), /s\.readPaused === true\s+\? <span className=\{LINE\}>모두 멈춤 중이라 정기 읽기를 쉬어요<\/span>/);
  assert.match(read("ui/src/pages/heartbeat.tsx"), /o\.estop\.on \? "다음 확인: 멈춤 중/);
  for (const p of ["src/approvals/kinds.ts", "ui/src/pages/observe.tsx"]) assert.doesNotMatch(read(p), /예: claude/, p);
  assert.match(read("src/delegate/start-card.ts"), /\(우선순위 \$\{work\.priority\} · \$\{KIND_TEXT\[work\.kind\] \?\? work\.kind\} · \$\{work\.version\}번째 판\)/);
  // 예산 창 끝 'YYYY-MM-DD 0시(UTC)' 는 이 PC 시각으로
  assert.equal(localizeDayStarts("창이 끝나는 2026-11-16 0시(UTC)에 풀려요"), `창이 끝나는 ${localStamp("2026-11-16T00:00:00Z")}에 풀려요`);
  assert.equal(localizeDayStarts("시각 없음"), "시각 없음");
});

// ── 보이는 말에 '위임' 없음(정적 검사) ──

// ORB-340: 보이는 말은 '위임' - 옛 '맡기기' 활용형이 사람에게 보이면 안 된다.
const OLD_WORD = /맡기기|맡겨요|맡겨 |맡길|맡긴|맡김/;
const ALLOWED: ReadonlyArray<[string, RegExp]> = [
  // 모델 지시문(사람에게 보이지 않음) - 지시문은 이 이슈 범위 밖이라 옛 말을 그대로 둔다
  ["src/clarify/purposes.ts", /사람이 맡기기 버튼으로 정한다/],
  ["src/delegate/delegate.ts", /"너는 Orbit 이 맡긴 일을 하는 두뇌다\./],
  // 옛 빌드가 저장한 착수 카드 제목('…에게 맡길까요?')도 알아보는 정규식 - 화면에 보이는 글이 아니다
  ["ui/src/lib/card-text.ts", /const fromTitle = \/\^\.\+\?: '\(\.\+\)'\[을를\] \.\+ 에게 \(\?:맡길\|위임할\)까요/],
];
function files(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((n) => {
    const p = `${dir}/${n}`;
    return statSync(join(root, p)).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

test("ORB-291·ORB-340 Z-34 사람에게 보이는 서버·화면 글에 옛 '맡기기'가 없다(주석·모델 지시문·터미널 전용·카드 해시 원문 제외)", () => {
  const bad: string[] = [];
  for (const f of [...files("src"), ...files("ui/src")]) {
    if (f.startsWith("src/cli/") || f.endsWith("/cli.ts")) continue;
    read(f).split("\n").forEach((line, i) => {
      if (!OLD_WORD.test(line)) return;
      if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)) return;
      const code = line.replace(/\/\/.*$/, "").replace(/\{\/\*.*?\*\/\}/g, "");
      if (!OLD_WORD.test(code)) return;
      if (ALLOWED.some(([p, re]) => p === f && re.test(line))) return;
      bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(bad, [], "보이는 글에 옛 '맡기기'가 남았다 - '위임'으로");
});
