// fix12(벤치마크 r1 측정·리뷰 심사 뒤) - 화면 쪽 재현 시험. 심사 기록: 벤치 폴더 report-src/rv-adjudication.md
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { nextReadLine, readResultText } from "../../ui/src/lib/observe.ts";
import { runsQuery, DEFAULT_RUN_FILTER } from "../../ui/src/lib/run-filter.ts";

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const go = () => {};

test("RV1-3: 끝 N줄만 읽는 방식은 '새 에러가 없어요'가 아니라 읽은 범위를 말한다", () => {
  assert.equal(readResultText({ status: "ok", problem: null, readResult: { created: 0, updated: 0, more: false, lines: 200 } }, "#", go).text, "마지막 200줄에는 새 에러가 없어요");
  assert.equal(readResultText({ status: "ok", problem: null, readResult: { created: 0, updated: 0, more: false } }, "#", go).text, "새 에러가 없어요");
  assert.equal(readResultText({ status: "ok", problem: null, readResult: { created: 1, updated: 0, more: false, lines: 200 } }, "#", go).text, "이슈 1건을 만들었어요");
});

test("r1 J5-2: 다음 읽기 글은 다시 그리는 주기(30초)보다 잘지 않다 · 카드가 시각에 맞춰 다시 그린다", () => {
  const now = Date.parse("2026-11-19T00:00:00Z");
  assert.equal(nextReadLine({ status: "ok", nextReadAt: "2026-11-19T00:00:50Z" }, now), "1분 안에 다시 읽어요");
  assert.equal(nextReadLine({ status: "ok", nextReadAt: "2026-11-19T00:00:05Z" }, now), "곧 다시 읽어요");
  assert.match(read("ui/src/pages/observe.tsx"), /const now = useNow\(\);[^\n]*\n\s*const next = nextReadLine\(s, now\);/);
});

test("RV3-B4: 프로젝트 화면의 실행 기록 링크는 프로젝트 범위를 들고 가고, 실행 기록은 그 범위로 읽는다", () => {
  assert.match(runsQuery({ ...DEFAULT_RUN_FILTER, projectId: "prj-1" }), /projectId=prj-1/);
  assert.doesNotMatch(runsQuery(DEFAULT_RUN_FILTER), /projectId/);
  const projects = read("ui/src/pages/projects.tsx");
  assert.match(projects, /성공한 모니터링 정기 읽기는 빼고 보여요/);
  assert.match(projects, /href=\{`#\/runs\?project=\$\{enc\(p\.id\)\}`\}/);
  assert.match(read("ui/src/app.tsx"), /<RunsPage key=\{r\.query\.get\("project"\) \?\? ""\} focus=\{runFocusOf\(r\.query\)\} project=\{r\.query\.get\("project"\) \?\? ""\} \/>/);
  assert.match(read("ui/src/pages/runs.tsx"), /\{projectName !== null && <FilterChip on onClick=\{\(\) => set\(\{ projectId: undefined \}\)\}>/);
});

test("RV3-B2·B3: 맨 위 띠는 거절된 판정을 믿지 않고, 원격을 다시 읽으면 예전 push 성공을 지운다", () => {
  const repo = read("ui/src/pages/repo.tsx");
  assert.doesNotMatch(repo, /canMerge\(gate\.data\)/, "맨 위 띠가 거절을 모르는 판정을 쓴다");
  assert.match(repo, /const gateView = shownGate\(gate\.data, refusal\)/);
  assert.match(repo, /const mergeReady = mergeRequest === undefined && gate\.error === null && canSubmitMerge\(gateView, gate\.refreshing, settling\)/);
  assert.match(repo, /: mergeReady && !ownsDecision \? <Button onClick=\{\(\) => activateGate\("merge"\)\}/);
  assert.match(repo, /: mergeReady \? "merge 할 수 있어요\."/);
  // 거절은 이 화면이 쥐고(판정 해시마다, RV7~RV9) 칸에도 내려 준다(RV7)
  assert.match(repo, /onPushed=\{setPushedNow\} onRefusal=\{takeRefusal\} refusal=\{refusal\}/);
  assert.match(repo, /const refusal = refusalFor\(gate\.data, refusals\);/);
  const gate = read("ui/src/components/merge-gate.tsx");
  assert.match(gate, /const updateRefusal = \(next: GateRefusal \| null\) => \{\s*setRefusal\(next\);\s*onRefusal\?\.\(next\);\s*\};/);
  assert.match(gate, /updateRefusal\(\{ hash: f\.gateHash, text \}\);\s*refresh\(\);/);
  // 「판정 다시 읽기」는 거절을 지우지 않고 보던 응답을 적어 새 응답 때 푼다 - 머리와 칸에 같은 값으로(RV6)
  assert.match(gate, /onClick=\{\(\) => \{ updateRefusal\(refused && \{ \.\.\.refused, until: gate\.data \}\); refresh\(\); \}\}/);
  assert.match(gate, /setResult\(null\);\n[^\n]*\n\s*onPushed\(null\);\n\s*return get<PushPreview>/);
});

test("RV3-B5·M3: 홈은 다시 읽지 못한 대기열을 지금 상태로 말하지 않고, 모니터링 목록을 못 읽어도 '모두 보기' 길을 남긴다", () => {
  const home = read("ui/src/pages/home.tsx");
  assert.match(home, /const attFailed = \(att === undefined && dir\.attentionError != null\) \|\| \(att !== undefined && dir\.attentionStale === true\);/);
  assert.match(home, /const waitingKnown = !changed && !attLoading && !attFailed;/);
  assert.match(home, /const waitingNote = waitingKnown && waitingCount === 0/);
  assert.match(home, /title=\{changed \?[^\n]+: attFailed \|\| \(emptyUnconfirmed && monitoringFailed\) \? "기다리는 일을 확인하지 못했어요"/);
  assert.match(home, /description=\{changed \? undefined : attFailed \|\| \(emptyUnconfirmed && monitoringFailed\)/);
  assert.match(home, /title="모니터링이 만든 이슈"\n[^\n]*\n\s*action=\{<a href="#\/work\?monitoring=1"/);
});

test("RV3-M4·M5·M6·m1: 거르기 풀기는 프로젝트를 남기고 · 격리 표지는 쪽을 말하고 · 요청 종류가 보이고 · 담당 멈춤 사유가 보인다", () => {
  const work = read("ui/src/pages/work.tsx");
  assert.match(work, /const clearHref = workListHref\(keepProject \? \{ projectId \} : \{\}\);/);
  assert.doesNotMatch(work, /href=\{workListHref\(\{\}\)\}/);
  assert.match(read("ui/src/pages/runs.tsx"), /격리 약함 · \{roles\.join\("·"\)\}/);
  assert.match(read("ui/src/pages/sism.tsx"), /meta=\{full \? `\$\{WORK_KIND\[r\.kind\] \?\? r\.kind\} · \$\{r\.customerName \?\? "고객사 없음"\}`/);
  const projects = read("ui/src/pages/projects.tsx");
  assert.match(projects, /: lead && lead\.holds\.length > 0 \? `담당 \$\{lead\.name\}/);
  assert.match(projects, /멈춤 사유: \{lead\.holds\.map\(holdText\)\.join\(", "\)\}/);
});

test("r1 J7-1: '새로 만들기'에서 배포를 시작할 수 있다(⌘K 와 같은 곳 - 프로젝트의 배포 양식)", () => {
  const top = read("ui/src/components/topbar.tsx");
  assert.match(top, /const deployable = dir\.projects\.filter\(\(p\) => !p\.archived && permit\.why\("decide", p\.id\) === null\);/);
  assert.match(top, /onSelect=\{\(\) => go\(deployFormHref\(p\.id\)\)\}/);
  assert.match(top, /\{p\.name\} 배포/);
});

test("r1 J4-2·J7-2: 실행 단추 뒤 초점을 돌릴 때 복사 칩을 건너뛴다(풍선이 저절로 열려 옆 줄을 가렸다)", () => {
  const common = read("ui/src/components/common.tsx");
  assert.match(common, /aria-label=\{`\$\{id\} 복사`\}\n\s*title=\{id\}\n\s*data-copy-chip=""/);
  assert.match(common, /querySelectorAll<HTMLButtonElement>\("button"\)\) if \(candidate\.getAttribute\("data-copy-chip"\) === null && focus\(candidate\)\) return;/);
});

test("r1 J4-1: 기록 칸 - 배포 번호는 번호만, 감사용 번호·지문은 접어 둔다(지우지 않는다)", () => {
  const page = read("ui/src/pages/approvals.tsx");
  assert.match(page, /const shown = a\.kind === "deploy" && parts\.some\(\(p\) => p\.id\) \? parts\.filter\(\(p\) => p\.id\) : parts;/);
  assert.match(page, /<summary[^>]*>번호와 지문 - 문의·감사할 때 써요<\/summary>/);
  for (const row of ["카드 번호", "카드 묶음 번호", "본 화면 지문", "버전"]) assert.ok(page.includes(`["${row}",`), row);
});

test("RV1-1(화면): 이름을 가린 파일은 내용을 읽으러 가지 않고 까닭을 말한다", () => {
  const ui = read("ui/src/components/repo-changes.tsx");
  assert.match(ui, /if \(!open && !patch && !file\.hidden\) loadPatch\(file\);/);
  assert.match(ui, /이름에 비밀 값이 들어 있어 이름과 내용을 가렸어요/);
});
