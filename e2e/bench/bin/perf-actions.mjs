#!/usr/bin/env node
// 느린 동작의 체감 대기 재기 — node bin/perf-actions.mjs <찬 홈(J6 시드, 새 것)> <배포 홈(J4 시드, 새 것)|-> <결과 이름>
// 사람이 누르는 것과 같은 단추를 실제 화면에서 누르고 "누른 순간 → 화면이 마지막으로 바뀐 때"(settleMs)를 적는다.
// 한 번 쓰면 그 홈의 카드가 소모되므로 매번 새로 심은 홈에서 돌린다. 결과: runs/perf/<결과 이름>.actions.json
// 단추 이름이 빌드마다 다를 수 있어 후보를 차례로 시도한다(이름표는 결과에 남긴다).
import { loopback, BIN, ROOT, brokerLogin, getHome } from "./lib.mjs";
import { actionMeasurement } from "./perf-action-result.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [full, deploy, outName] = process.argv.slice(2);
if (!full || !deploy || !outName) { console.error("사용법: perf-actions.mjs <찬 홈> <배포 홈|-> <결과 이름>"); process.exit(2); }
const RUN = `${ROOT}/runs/perf`;
mkdirSync(RUN, { recursive: true });
const S = "pa-" + outName;
const NL = String.fromCharCode(10);
const web = (...a) => {
  const r = spawnSync(process.execPath, [`${BIN}/web.mjs`, S, ...a], { encoding: "utf8", timeout: 240000, windowsHide: true, env: { ...process.env, BENCH_RUN: RUN, MSYS_NO_PATHCONV: "1" }, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
const rows = [];
const snap = () => {
  const result = web("snap");
  return result.ok ? result.out.split(NL) : [];
};
function failed(name, error) {
  rows.push({ name, ok: false, error });
  console.log("ERR " + name + " (" + error + ")");
  return false;
}
// 화면의 누를 수 있는 것 가운데 글이 조건에 맞는 것을 찾는다(대화상자의 확인 단추는 늘 뒤에 온다 → 기본은 마지막 것)
const find = (test, pick) => {
  const items = snap().map((l) => { const m = l.match(/^(@[0-9]+) ([a-z:]+) "(.*?)"( [[].*)?$/); return m ? { ref: m[1], kind: m[2], text: m[3], flags: m[4] ?? "" } : null; }).filter(Boolean).filter((x) => x.kind === "button" && !x.flags.includes("disabled") && test(x.text));
  return items.length === 0 ? null : pick === "first" ? items[0] : items[items.length - 1];
};
// 확인창을 여는 누름(재지 않는다)
const open = (name, test) => {
  const it = find(test, "first");
  if (!it) return failed(name, "단추를 찾지 못함");
  return (web("click", it.ref).ok && web("sleep", "400").ok) || failed(name, "확인창을 열지 못함");
};
// 재는 누름: 누른 순간부터 (1) 단추의 '처리 중'이 끝난 때 (2) 기대한 글이 화면에 나타난 때 (3) 요청이 다 끝나 화면이 조용해진 때
async function measureClick(ref, want) {
  const el = document.querySelector('[data-uat-ref="' + ref + '"]');
  if (!el || !document.body || !want) return { error: "단추나 결과 글을 확인하지 못함" };
  const occurrences = () => document.body.innerText.split(want).length - 1;
  const before = occurrences();
  const t0 = performance.now();
  el.click();
  let busyEnd = null, textAt = null, sawBusy = false;
  while (performance.now() - t0 < 26000) {
    await new Promise((r) => setTimeout(r, 40));
    const now = performance.now() - t0;
    const busy = !!document.querySelector("button[aria-busy=true]");
    if (busy) sawBusy = true;
    if (sawBusy && !busy && busyEnd === null) busyEnd = now;
    if (textAt === null && occurrences() > before) textAt = now;
    const q = window.__uat?.quiet?.();
    if (textAt !== null && q && q.inflight === 0 && q.since >= 400 && now > 800 && !busy) {
      return { busyEnd, textAt, idle: Math.max(0, q.lastMut - t0), sawBusy };
    }
  }
  return { busyEnd, textAt, idle: null, sawBusy, timeout: true };
}
const press = (name, test, want) => {
  const it = find(test, "last");
  if (!it) return failed(name, "단추를 찾지 못함");
  const js = `(${measureClick})(${JSON.stringify(it.ref.slice(1))}, ${JSON.stringify(want)})`;
  const result = actionMeasurement(web("eval", js));
  if (result.ok && !web("sleep", "600").ok) {
    result.ok = false;
    result.error = "다음 동작 대기 실패";
  }
  rows.push({ name, label: it.text, want, ...result });
  console.log((result.ok ? "ok  " : "ERR ") + name + " · " + it.text + " · 처리 끝 " + result.busyEndMs + "ms · 결과 글 " + result.textMs + "ms · 조용해짐 " + result.idleMs + "ms" + (result.error ? " (" + result.error + ")" : ""));
  return result.ok;
};
const is = (...words) => (t) => words.some((w) => t === w);
const starts = (...words) => (t) => words.some((w) => t.startsWith(w));
const ends = (...words) => (t) => words.some((w) => t.endsWith(w));
const go = (home, hash) => (web("goto", loopback(getHome(home).port) + "/" + hash).ok && web("sleep", "2500").ok)
  || failed("측정 화면 이동", "대상 화면을 열지 못함");

if (!web("start", "1280", "800").ok) throw new Error("브라우저 시작 실패");
try {
  // ── 찬 홈: 승인 카드 접수·적용, merge 결정 접수·적용·merge ──
  const meta = JSON.parse(readFileSync(`${ROOT}/homes-meta/` + full + ".json", "utf8"));
  const f = meta.full ?? meta;
  if (!web("goto", brokerLogin(full)).ok || !web("sleep", "4000").ok) throw new Error("로그인 실패");
  // 1) 예산 한도 올리기 카드: 승인 답 → 접수 → 적용
  go(full, "#/approvals/" + f.approvals.budgetRaiseOpen[0])
    && open("예산 카드: 답 고르기", starts("한도 올리고 재개", "승인"))
    && press("예산 카드: 접수", ends("접수"), "접수됨")
    && open("예산 카드: 적용 열기", is("적용"))
    && press("예산 카드: 적용", is("적용"), "적용됨");
  // 2) 스킬 카드: 거절 → 접수 → 적용
  go(full, "#/approvals/" + f.approvals.skillOpen)
    && open("스킬 카드: 답 고르기", is("거절"))
    && press("스킬 카드: 접수", ends("접수"), "접수됨")
    && open("스킬 카드: 적용 열기", is("적용"))
    && press("스킬 카드: 적용", is("적용"), "적용됨");
  // 3) merge 결정: 승인 → 접수 → 적용 → merge
  const ship = f.delegations.ship;
  const prj = f.projects["shop-api"];
  const root = (f.repos && (f.repos["shop-api"]?.rootCommit ?? f.repos["shop-api"]?.root)) ?? meta.root ?? "";
  const mergeReady = go(full, "#/projects/" + prj + "/repos/" + root + "?head=" + ship.commit + "&base=" + ship.base)
    && (web("sleep", "6000").ok || failed("merge 결정 화면 열기", "화면 대기 실패"));
  if (mergeReady) {
    rows.push({ name: "merge 결정 화면 열기", ok: true });
    open("merge 결정: 답 고르기", is("승인"))
      && press("merge 결정: 접수", ends("접수"), "접수됨")
      && open("merge 결정: 적용 열기", is("적용", "적용하기"))
      && press("merge 결정: 적용", is("적용"), "적용됨")
      && (web("sleep", "1500").ok || failed("merge", "화면 대기 실패"))
      && open("merge 열기", is("merge"))
      && press("merge", is("merge"), "merge 했어요");
  }
  // ── 배포 홈: 배포 카드 받기 → 접수 → 적용하고 배포 요청 ──
  if (deploy !== "-") {
    const dm = JSON.parse(readFileSync(`${ROOT}/homes-meta/` + deploy + ".json", "utf8"));
    const ready = (web("goto", brokerLogin(deploy)).ok && web("sleep", "3000").ok
      || failed("배포 홈 로그인", "대상 화면을 열지 못함")) && go(deploy, "#/projects/" + dm.projectId);
    if (ready) {
      const sm = snap(); const i = sm.findIndex((l) => l.includes('summary "배포 카드 받기')); // 고친 빌드는 요약 글 뒤에 설명이 붙는다
      const opened = i < 0 || web("click", sm[i].split(" ")[0]).ok;
      const settled = opened && web("sleep", "500").ok;
      const s2 = snap(); const k = s2.findIndex((l) => l.includes('summary "배포 카드 받기')); // 고친 빌드는 요약 글 뒤에 설명이 붙는다
      const ta = s2.slice(k).find((l) => l.includes(" textarea "));
      (settled && ta && web("fill", ta.split(" ")[0], "성능 측정").ok
        || failed("배포 카드 입력", "카드 입력 칸을 확인하지 못함"))
        && press("배포 카드 받기(내용 고정)", is("내용을 고정하고 카드 받기"), "Jenkins 배포 요청")
        && open("배포 카드: 답 고르기", is("승인"))
        && press("배포 카드: 접수", ends("접수"), "접수됨")
        && open("배포 카드: 적용 열기", starts("적용하고 배포 요청", "적용"))
        && press("배포 카드: 배포 요청", is("배포 요청", "적용"), "적용됨");
    }
  }
} finally {
  web("stop");
}
writeFileSync(RUN + "/" + outName + ".actions.json", JSON.stringify({ full, deploy, at: new Date().toISOString(), build: getHome(full).build, rows }, null, 1));
const bad = rows.filter((r) => !r.ok).length;
console.log("느린 동작 " + rows.length + "개 · 실패 " + bad + " → " + RUN + "/" + outName + ".actions.json");
process.exit(bad ? 1 : 0);
