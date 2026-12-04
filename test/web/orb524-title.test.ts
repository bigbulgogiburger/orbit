import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as pickup from "../../ui/src/lib/pickup.ts";
import { waitTitle } from "../../ui/src/lib/work-links.ts";
import { att, home as renderHome } from "./home-render.ts";

const read = (file: string) => readFileSync(new URL("../../ui/src/" + file, import.meta.url), "utf8");
const raw = "모니터링: ERROR … …   … path=/orders";
const folded = "모니터링: ERROR … path=/orders";
const workName = "이슈 가져오기";

test("기다림 표지는 연속 자리표를 접고 나머지 개수를 붙여요", () => {
  assert.equal(waitTitle(raw, 2), folded + " 외 2개");
  assert.equal(waitTitle("관측: ERROR … …", 0), "관측: ERROR …");
});

test("기다림 표지는 일반 제목과 단일 자리표를 그대로 보여요", () => {
  for (const title of ["일반 이슈 … …", "모니터링: id=…/orders/…", "모니터링: 연결 실패"]) {
    assert.equal(waitTitle(title, 0), title);
  }
});

test("최근 깨움은 저장된 옛 접두를 지금 일 이름으로 보여요", () => {
  assert.equal(pickup.wakeTitle(workName, "pickup", "이슈 집기: " + raw), workName + ": " + folded);
});

test("최근 깨움은 새 접두와 제목이 줄바꿈된 경우에도 일 이름을 한 번만 보여요", () => {
  assert.equal(pickup.wakeTitle(workName, "pickup", workName + ": " + raw + "\n추가 정보"), workName + ": " + folded + "\n추가 정보");
  assert.equal(pickup.wakeTitle(workName, "pickup", workName + ": 일반 제목 … …"), workName + ": 일반 제목 … …");
});

test("최근 깨움은 접두 없는 사유와 다른 깨움의 기존 표시를 유지해요", () => {
  const reason = "오래 기다린 이슈를 진행해요";
  assert.equal(pickup.wakeTitle(workName, "pickup", reason), workName + " · " + reason);
  assert.equal(pickup.wakeTitle(workName, "pickup", workName), workName);
  assert.equal(pickup.wakeTitle("정기 점검", "routine", "PASS"), "정기 점검");
  assert.equal(pickup.wakeTitle("정기 점검", "routine", "diagnosed"), "정기 점검");
  assert.equal(pickup.wakeTitle("변경 검사", "watch", "변경 검사: " + raw), "변경 검사: " + raw);
  assert.equal(pickup.wakeTitle("정기 점검", "routine", "이슈 집기: " + raw), "정기 점검 · 이슈 집기: " + raw);
  assert.match(read("pages/heartbeat.tsx"), /const title = wakeTitle\(who\.work, w\.work, hideCodes\(w\.reason\)\)/);
});

test("먼저 끝나야 할 이슈와 하위 이슈는 보류 사유·링크·목록·선택지에서 접어요", () => {
  const work = read("pages/work.tsx");
  for (const site of [
    /먼저 끝나야 할 이슈가 있어요: \$\{collapseWorkTitle\(xs\[0\]\?\.title \?\? ""\)\}/,
    /\{collapseWorkTitle\(pickup\.after\.title\)\}/,
    /href=\{.*enc\(x\.id\).*\}>\{collapseWorkTitle\(x\.title\)\}<\/a>/,
    /const name = x \? collapseWorkTitle\(x\.title\) :/,
    /value=\{x\.id\}>\{collapseWorkTitle\(x\.title\)\}<\/NativeSelectOption>/,
    /title=\{collapseWorkTitle\(c\.title\)\}/,
    /value=\{c\.id\}>\{collapseWorkTitle\(c\.title\)\}<\/NativeSelectOption>/,
  ]) assert.match(work, site);
});

test("기다림 칩은 보이는 제목과 전체 제목을 모두 접어요", () => {
  const chip = read("components/work-wait.tsx");
  assert.match(chip, /title=\{m\.waiting\.map\(\(x\) => collapseWorkTitle\(x\.title\)\)\.join\(", "\)\}/);
  assert.match(chip, /const title = collapseWorkTitle\(first\.title\)/);
  assert.match(chip, /title=\{title\}>\{title\}<\/span>/);
});

test("감사·목표·메모리 대상·저장소의 이슈 표시를 접어요", () => {
  assert.match(read("pages/settings.tsx"), /dir\.work\.find\(\(w\) => w\.id === e\.subject\)[\s\S]*?collapseWorkTitle\(work\.title\)/);
  assert.match(read("pages/goals.tsx"), /title=\{collapseWorkTitle\(w\.title\)\}/);
  assert.match(read("pages/memory.tsx"), /이슈 · \{collapseWorkTitle\(w\.title\)\}/);
  assert.match(read("pages/repo.tsx"), /\{collapseWorkTitle\(asked\.title\)\}<\/a>/);
});

test("⌘K는 보이는 제목과 전체 제목을 접고 검색 값에 원문을 써요", () => {
  const palette = read("components/command-palette.tsx");
  assert.match(palette, /value=\{`이슈 \$\{w\.title\} \$\{w\.priority\} \$\{w\.id\}`\}/);
  assert.match(palette, /title=\{collapseWorkTitle\(w\.title\)\}>\{collapseWorkTitle\(w\.title\)\}<\/span>/);
});

test("반증에서 찾은 진행 표·검토 메모리·스킬 실행 제목도 접어요", () => {
  assert.match(read("pages/work.tsx"), /\{row\.number\} \{collapseWorkTitle\(row\.title\)\}/);
  assert.match(read("pages/memory.tsx"), /const title = review !== null \? collapseWorkTitle\(dir\.work\.find\(\(work\) => work\.id === m\.workItemId\)\?\.title \?\? "검토한 변경"\)/);
  assert.match(read("pages/skills.tsx"), /title=\{work \? collapseWorkTitle\(work\.title\) :/);
});

test("반증에서 찾은 승인 대상의 이슈 이름도 접어요", () => {
  const approvals = read("pages/approvals.tsx");
  const nameOf = /const nameOf\b([\s\S]*?)const parts = subjectParts\(a, nameOf\)/.exec(approvals)?.[1] ?? "";
  assert.match(nameOf, /dir\.work\.find\b/);
  assert.match(nameOf, /collapseWorkTitle\(/);
});

test("fix1 프로젝트 이름에 구분자가 있어도 홈 막힘 줄은 이슈 제목만 접어요", () => {
  const projectName = "운영 · 결제";
  const items = [
    { ...att("blocked", "#/work/known", projectName + " · " + raw), workOrigin: "monitoring" },
    { ...att("blocked", "#/work/unknown", "별도 팀 · " + raw), projectId: "unknown", workOrigin: "monitoring" },
    { ...att("blocked", "#/work/mismatch", "옛 프로젝트 이름 · " + raw), workOrigin: "monitoring" },
  ];
  const nodes = renderHome({
    feed: "alert",
    dir: {
      projects: [{ id: "p", name: projectName, mode: "si", repos: [], archived: false }],
      attention: { items, counts: {}, summary: { projects: 1, agents: 1, running: 0 } },
    },
  });
  const shownTitle = (href: string) => nodes.find((node) => node.type === "ListRow" && node.props.href === href)?.props.title;
  assert.equal(shownTitle("#/work/known"), projectName + " · " + folded);
  assert.equal(shownTitle("#/work/unknown"), items[1]!.title);
  assert.equal(shownTitle("#/work/mismatch"), items[2]!.title);
});

test("반증에서 찾은 홈 막힘 줄은 이슈 구간을 접어요", () => {
  const home = read("pages/home.tsx");
  const group = home.slice(home.indexOf("function MonitoringGroup("));
  const row = /missing\.map\(\(i\) => ([\s\S]*?)<\/ListGroup>/.exec(group)?.[1] ?? "";
  assert.match(row, /\bi\.title\b/);
  assert.doesNotMatch(row, /collapseWorkTitle\(\s*i\.title\s*\)/);
  assert.match(row, /title=\{foldBlockedTitle\(i\.title, i\.projectId \? dir\.projectOf\(i\.projectId\)\?\.name : undefined\)\}/);
  assert.match(home, /const foldBlockedTitle\b[\s\S]{0,450}?collapseWorkTitle\(title\.slice\(prefix\.length\)\)/);
});
