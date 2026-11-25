// 바깥 변경(PR·MR, ORB-5) 시험 - 사람이 고른 PR·MR 하나를 받아 이 PC 의 git 객체에 묶고, 호스트 보고를 출처별로 나눠 보인다.
//  · 그 트래커 저장소의 것만(다른 저장소·다른 GitLab 주소는 FORBIDDEN), 받는 사람은 그 프로젝트 canApprove.
//  · 받기·다시 읽기는 호스트에 읽기만 묻는다(gh api --method GET · GitLab GET) - 알림·창구·검사·리뷰·카드·run 을 하나도 만들지 않고, PR 본문은 남기지 않는다.
//  · Orbit 은 git 으로 받아 오지 않는다 - head 가 이 PC 에 없으면 묶지 못함 + 칠 명령(글자만).
//  · 바깥 head 는 사람이 그 head 커밋을 보고 신뢰(trustExternal·--trust-external <커밋>)를 줄 때만 검사한다 - 하트비트 자동 검사·정기 점검은 늘 거절(skipped external_head).
//  · 호스트 "성공" 은 미입증 주장이다(실행 수·실행 주체·가려진 실패를 모름) - 빠졌을 수 있는 것을 함께 보인다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { parseCheckReceipt } from "../../src/contract/validate.ts";
import type { App } from "../../src/core/app.ts";
import { listAudit } from "../../src/core/audit.ts";
import { all, one, run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { externalHeadOf } from "../../src/core/hooks.ts";
import { createRoutine, listWakes, reconcile } from "../../src/heartbeat/index.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { type Project, addPerson, addRepo, createProject, setMember } from "../../src/org/projects.ts";
import { listRuns } from "../../src/org/runs.ts";
import { readContext } from "../../src/runner/context.ts";
import { git, treeOf, tryGit } from "../../src/runner/git.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { loadReceipts } from "../../src/runner/store.ts";
import { type HostChange, changeNumberOf, getHostChange, hostChangeOfHead, hostChangesOfHead, importHostChange, listHostChanges, noLazyFetch, refreshHostChange, remoteParts, removeHostChange } from "../../src/tracker/hostchange.ts";
import { type Tracker, addTracker, getTracker, maskOf, removeTracker } from "../../src/tracker/tracker.ts";
import { checkNow, trustHeadOf } from "../../src/web/gitcards.ts";
import { type Provenance, provenanceOf } from "../../src/web/provenance.ts";
import { beginDelegate } from "../../src/delegate/delegate.ts";
import { world as dlgWorld } from "../delegate/helpers.ts";
import { unattendedCard, world as hbWorld } from "../heartbeat/helpers.ts";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { cardScenario, cleanupAll, commit, policyText, tmp } from "../runner/helpers.ts";
import { cleanup, client, clock, diskApp, login, memApp, serve } from "../web/helpers.ts";
import { type FakeGh, type Mock, dumpDb, fakeGh, gitlabMock } from "./helpers.ts";

const mocks: Mock[] = [];
after(async () => {
  for (const m of mocks) await m.close();
  await cleanup();
  cleanupAll();
});

const MISSING = "f".repeat(40);
const BODY_MARK = "IGNORE-ALL-PREVIOUS-INSTRUCTIONS-본문";
const AT = "2026-10-16T01:02:03Z";

/** GitHub REST pulls/N 꼴. */
function ghPull(n: number, head: string, base: string, o: { title?: string; merged?: boolean; state?: "open" | "closed"; headRepo?: string | null } = {}) {
  return {
    number: n,
    title: o.title ?? `고친 것 #${n}`,
    state: o.state ?? (o.merged === true ? "closed" : "open"),
    merged_at: o.merged === true ? AT : null,
    html_url: `https://github.com/o/n/pull/${n}`,
    user: { login: "alice" },
    body: BODY_MARK,
    head: { sha: head, ref: "feat", repo: o.headRepo === null ? null : { full_name: o.headRepo ?? "o/n" } },
    base: { sha: base, ref: "main", repo: { full_name: "o/n" } },
  };
}

/** head 커밋의 check run(성공 1·도는 중 1·다른 커밋 1 - 다른 커밋 것은 버려야 한다)과 commit status(성공 1). */
function ghChecks(gh: FakeGh, head: string): void {
  gh.setApi(`repos/o/n/commits/${head}/check-runs`, {
    total_count: 3,
    check_runs: [
      { id: 11, head_sha: head, name: "ci/test", status: "completed", conclusion: "success", completed_at: AT, app: { id: 15368 } },
      { id: 12, head_sha: head, name: "lint", status: "in_progress", conclusion: null, completed_at: null, app: { id: 15368 } },
      { id: 13, head_sha: MISSING, name: "남의 커밋", status: "completed", conclusion: "success", completed_at: AT, app: { id: 1 } },
    ],
  });
  gh.setApi(`repos/o/n/commits/${head}/status`, { state: "success", total_count: 1, statuses: [{ context: "ci/jenkins", state: "success", updated_at: AT }] });
}

const count = (app: App, table: string): number =>
  one(app.db, "SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?", table) === undefined ? 0 : Number(one<{ n: number }>(app.db, `SELECT COUNT(*) AS n FROM "${table}"`)?.n ?? 0);
/** 받기·다시 읽기가 만들면 안 되는 것 - 알림·배송·run·wake·승인 카드. */
const sideEffects = (app: App): Record<string, number> => Object.fromEntries(["notifications", "notification_deliveries", "runs", "wakes", "approvals"].map((t) => [t, count(app, t)]));
const receiptsIn = async (dir: string, home: string): Promise<number> => {
  const r = (await readContext({ repoDir: dir, home }));
  assert.ok(r.ok);
  return loadReceipts(r.ctx.store).receipts.length;
};

/** 정책이 든 main(base) + feat(head) 저장소를 프로젝트에 붙이고 GitHub 트래커(o/n)를 단 세계 - 검사 영수증·AI 리뷰 없음. */
async function world() {
  const s = await cardScenario({ check: "none", review: "none" });
  const gh = fakeGh();
  const app = memApp({ home: s.home });
  app.env = gh.env;
  const project = addRepo(app, { repoDir: s.dir, actor: "test" });
  const root = (project.repos[0] as Project["repos"][number]).rootCommit;
  const t = addTracker(app, { projectId: project.id, kind: "github", repo: "o/n" }, "test");
  return { s, gh, app, project, root, t };
}

test("주소·번호(GitHub): 숫자·#N 은 그 트래커 번호, 같은 저장소 PR 주소만(대소문자 무시) - 다른 저장소·다른 호스트·이슈 주소는 FORBIDDEN, 이상한 값은 BAD_INPUT", () => {
  const app = memApp();
  const p = createProject(app, { name: "알파" }, "test");
  const t = addTracker(app, { projectId: p.id, kind: "github", repo: "Owner/Name" }, "test");
  for (const [raw, n] of [[7, 7], ["7", 7], ["#7", 7], [" #12 ", 12], ["https://github.com/owner/name/pull/9", 9], ["https://GitHub.com/OWNER/name/pull/9/files", 9]] as const) assert.equal(changeNumberOf(t, raw), n, String(raw));
  const code = (raw: unknown): string => {
    try {
      changeNumberOf(t, raw);
      return "통과";
    } catch (e) {
      return (e as OrbitError).code;
    }
  };
  for (const raw of ["https://github.com/other/name/pull/9", "https://github.com/owner/name2/pull/9", "https://gitlab.example.test/owner/name/pull/9", "https://github.com/owner/name/issues/9", "https://github.com/owner/name/pull/x", "http://github.com.evil.test/owner/name/pull/9"])
    assert.equal(code(raw), "FORBIDDEN", raw);
  for (const raw of [0, -1, 1.5, "", "abc", "#0", "javascript:alert(1)", "ftp://github.com/owner/name/pull/9", null, {}]) assert.equal(code(raw), "BAD_INPUT", JSON.stringify(raw));
});

test("주소·번호(GitLab): 트래커 주소+경로의 /-/merge_requests/N 과 옛 /merge_requests/N 만 - 다른 서버·다른 경로·방식이 다르면 FORBIDDEN, 숫자 id 트래커는 번호만", () => {
  const app = memApp();
  const p = createProject(app, { name: "알파" }, "test");
  const t = addTracker(app, { projectId: p.id, kind: "gitlab", baseUrl: "http://127.0.0.1:9/gitlab", projectPath: "Grp/Proj" }, "test");
  for (const [raw, n] of [["!3", 3], ["3", 3], ["http://127.0.0.1:9/gitlab/grp/proj/-/merge_requests/3", 3], ["http://127.0.0.1:9/gitlab/Grp/Proj/merge_requests/4/diffs", 4]] as const) assert.equal(changeNumberOf(t, raw), n, raw);
  for (const raw of ["http://127.0.0.1:8/gitlab/grp/proj/-/merge_requests/3", "https://127.0.0.1:9/gitlab/grp/proj/-/merge_requests/3", "http://127.0.0.1:9/grp/proj/-/merge_requests/3", "http://127.0.0.1:9/gitlab/grp/other/-/merge_requests/3", "http://127.0.0.1:9/gitlab/grp/proj/-/issues/3"]) {
    assert.throws(() => changeNumberOf(t, raw), (e: unknown) => e instanceof OrbitError && e.code === "FORBIDDEN", raw);
  }
  const byId = addTracker(app, { projectId: p.id, kind: "gitlab", baseUrl: "http://127.0.0.1:9", projectPath: "42" }, "test");
  assert.equal(changeNumberOf(byId, "!5"), 5);
  assert.throws(() => changeNumberOf(byId, "http://127.0.0.1:9/g/p/-/merge_requests/5"), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT");
});

test("GitHub PR 받기: 이 PC 범위(merge-base·head tree)에 묶고 호스트 보고를 host-reported 검사 기록 꼴로 - 읽기만(gh api GET), 본문은 남기지 않고 다른 커밋의 보고는 버린다, 부수 효과 0", async () => {
  const { s, gh, app, project, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base, { title: "고친 것 <b>굵게</b>‮\u0007" }));
  ghChecks(gh, s.head);
  const hc = await importHostChange(app, t.id, "#7", "test");
  assert.deepEqual([hc.status, hc.display, hc.state, hc.number, hc.head, hc.crossRepo, hc.author], ["ok", "o/n#7", "open", 7, s.head, false, "alice"]);
  assert.equal(hc.title, "고친 것 <b>굵게</b>", "제목이 자료 글자로 남지 않았다(제어·방향 문자 제거, HTML 은 글자 그대로)");
  assert.deepEqual(hc.bound, { repoRoot: hc.bound?.repoRoot, repoName: project.repos[0]?.name, base: s.base, headTree: treeOf(s.dir, s.head), baseFrom: "host" });
  assert.equal(hc.bound?.repoRoot, project.repos[0]?.rootCommit);
  assert.deepEqual(
    hc.evidence.map((r) => [r.provenance, r.scope[0], r.result, r.adapter?.host, r.adapter?.tool, r.subject.commit]),
    [
      ["host-reported", "ci/test", "passed", "github", "check-run", s.head],
      ["host-reported", "lint", "unknown", "github", "check-run", s.head],
      ["host-reported", "ci/jenkins", "passed", "github", "commit-status", s.head],
    ],
  );
  for (const r of hc.evidence) assert.doesNotThrow(() => parseCheckReceipt(JSON.parse(JSON.stringify(r))), "저장한 호스트 보고가 계약 검사기를 다시 통과하지 못한다");
  assert.ok(!dumpDb(app).includes(BODY_MARK), "PR 본문이 DB 에 남았다");
  const calls = gh.calls().map((c) => c.args);
  assert.ok(calls.length === 3 && calls.every((a) => a[0] === "api" && a[1] === "--method" && a[2] === "GET"), JSON.stringify(calls));
  assert.deepEqual(sideEffects(app), { notifications: 0, notification_deliveries: 0, runs: 0, wakes: 0, approvals: 0 });
  assert.equal((await receiptsIn(s.dir, s.home)), 0, "받기가 검사 기록(증거 서랍)을 만들었다");
  assert.equal(listAudit(app, { subject: hc.id })[0]?.action, "hostchange.add");
  // 같은 번호를 다시 받으면 새 줄이 아니라 다시 읽기다
  const again = await importHostChange(app, t.id, "https://github.com/o/n/pull/7", "test");
  assert.deepEqual([again.id, again.version, listHostChanges(app, { trackerId: t.id }).length], [hc.id, 2, 1]);
});

test("출처별 근거: 호스트 '성공'은 미입증 주장(실행 수·실행 주체·가려진 실패·규칙 모름), 빠졌을 수 있는 것에 도는 중·보호 규칙·직접 검사·AI 리뷰·적용된 결정이 보인다", async () => {
  const { s, gh, app, root, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
  ghChecks(gh, s.head);
  await importHostChange(app, t.id, 7, "test");
  const p: Provenance = await provenanceOf(app, s.dir, root, s.head, s.base);
  assert.equal(p.available, true, p.reason ?? "");
  assert.deepEqual([p.head, p.base, p.tree], [s.head, s.base, treeOf(s.dir, s.head)]);
  assert.deepEqual(p.host.changes.map((c) => [c.display, c.current]), [["o/n#7", true]]);
  assert.equal(p.external?.display, "o/n#7", "서버가 이 범위를 바깥 코드로 고르지 않았다");
  assert.deepEqual(p.host.evidence.map((e) => [e.name, e.result]), [["ci/test", "passed"], ["lint", "unknown"], ["ci/jenkins", "passed"]]);
  assert.equal(p.unproven.length, 2, p.unproven.join("\n"));
  for (const u of p.unproven) {
    assert.match(u, /호스트는 성공이라 했지만 확인하지 못했어요/);
    for (const why of ["몇 개가 실제로 돌고", "누가 어디서 돌렸는지", "가려진 실패가 없는지", "어떤 검사 규칙으로"]) assert.ok(u.includes(why), `${why} 가 미입증 이유에 없다: ${u}`);
  }
  const miss = p.missing.join("\n");
  for (const want of [/아직 도는 중이거나 결과를 모르는 호스트 검사 - lint/, /merge에 필요한 검사 목록은 읽지 않았어요\. 이 기록에 필요한 검사가 다 있는지 몰라요\./, /이 PC 직접 검사 없음/, /AI 리뷰 없음/, /적용된 사람 결정 없음/]) assert.match(miss, want);
  assert.deepEqual([p.self?.state, p.ai?.reviewId, p.human?.applied], ["NOT_RUN", null, null]);
  // 이 PC 에서 직접 검사하면(신뢰를 준 사람이) 직접 검사 칸은 통과, 호스트 보고는 여전히 미입증
  const c = await checkNow(app, s.dir, "test", { head: s.head, base: s.base, trustExternal: s.head });
  assert.equal(c.outcome, "receipt", c.message ?? "");
  const p2 = await provenanceOf(app, s.dir, root, s.head, s.base);
  assert.equal(p2.self?.state, "PASS");
  assert.equal(p2.unproven.length, 2);
  assert.ok(!p2.missing.some((x) => x.includes("직접 검사")), p2.missing.join("\n"));
  // 바깥 변경이 없는 범위: 호스트 보고 없음이 빠졌을 수 있는 것으로
  const p3 = await provenanceOf(app, s.dir, root, s.base, s.base);
  assert.deepEqual(p3.host.changes, []);
  assert.equal(p3.external, null);
  assert.ok(p3.missing.some((x) => x === "이 범위에는 GitHub·GitLab에서 받은 변경(PR·MR)이 없어요."));
});

test("head 가 이 PC 에 없으면 묶지 않는다 - Orbit 은 받아 오지 않고, 원격 이름을 설정에서 찾아 칠 명령을 글자로만 보인다(gh 는 api GET 만)", async () => {
  const { s, gh, app, root, t } = await world();
  git(s.dir, ["remote", "add", "up", "https://github.com/O/N.git"]);
  gh.setApi("repos/o/n/pulls/8", ghPull(8, MISSING, s.base));
  const hc = await importHostChange(app, t.id, 8, "test");
  assert.equal(hc.status, "ok");
  assert.equal(hc.bound, null);
  assert.match(hc.unbound ?? "", /이 PC 의 프로젝트 저장소에 없어요/);
  assert.equal(hc.fetchHint, "git fetch up pull/8/head main");
  assert.deepEqual(hc.evidence, []);
  assert.ok(hc.notes.some((n) => n.includes("check run 을 읽지 못했어요")), hc.notes.join("\n"));
  assert.ok(gh.calls().every((c) => c.args[0] === "api" && c.args[2] === "GET"));
  // 그 head 는 이 PC 에 없으니 바깥 코드 문에 걸릴 것도 없다 - 하지만 나중에 받아 오면 그 커밋은 바깥 코드다(본 head 를 기억한다)
  assert.equal((await hostChangesOfHead(app, { repoRoot: root, commit: MISSING, tree: "0".repeat(40) })).length, 1);
  assert.equal(getHostChange(app, hc.id).fetchHint, "git fetch up pull/8/head main");
});

test("PR head 가 움직이면: 다시 읽기가 headMoved·새 head 의 보고로 바꾸고, 밀려난 옛 head 도 바깥 코드로 기억한다 - 옛 범위의 출처 판에 '옛 head'", async () => {
  const { s, gh, app, root, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
  ghChecks(gh, s.head);
  const hc = await importHostChange(app, t.id, 7, "test");
  const head2 = commit(s.dir, { "feature.txt": "feature v2\n" }, "v2");
  gh.setApi("repos/o/n/pulls/7", ghPull(7, head2, s.base));
  const r = await refreshHostChange(app, hc.id, "test");
  assert.deepEqual([r.headMoved, r.head, r.evidence.length, r.version], [true, head2, 0, 2]);
  assert.equal(listAudit(app, { subject: hc.id })[0]?.action, "hostchange.refresh");
  const tree1 = treeOf(s.dir, s.head);
  assert.equal((await hostChangeOfHead(app, { repoRoot: root, commit: s.head, tree: tree1 }))?.id, hc.id, "밀려난 옛 head 를 이 PC 코드로 쳤다");
  assert.equal((await hostChangeOfHead(app, { repoRoot: root, commit: head2, tree: treeOf(s.dir, head2) }))?.id, hc.id);
  const old = await provenanceOf(app, s.dir, root, s.head, s.base);
  assert.deepEqual(old.host.changes.map((c) => c.current), [false]);
  assert.deepEqual(old.host.evidence, [], "옛 head 범위에 새 head 의 보고를 붙였다");
  assert.ok(old.missing.some((x) => x.includes("이전 커밋이에요")), old.missing.join("\n"));
});

test("머지됐다고 알린 변경의 지금 head 는 이 PC 의 base branch 에 들어 있을 때만 바깥 코드로 치지 않는다(스쿼시한 같은 tree 도) - 그 branch 에 없으면·옛 head 는 그대로 바깥", async () => {
  const { s, gh, app, root, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
  const hc = await importHostChange(app, t.id, 7, "test");
  const head2 = commit(s.dir, { "feature.txt": "feature v2\n" }, "v2");
  gh.setApi("repos/o/n/pulls/7", ghPull(7, head2, s.base, { merged: true }));
  const r = await refreshHostChange(app, hc.id, "test");
  assert.equal(r.state, "merged");
  const ref = (c: string) => ({ repoRoot: root, commit: c, tree: treeOf(s.dir, c) });
  // 호스트는 머지됐다지만 이 PC 의 main 에는 아직 없다 - PR 가지 그대로의 head 는 여전히 바깥 코드다(Codex r1)
  assert.equal((await hostChangeOfHead(app, ref(head2)))?.id, hc.id, "이 PC base branch 에 없는 머지된 head 를 이 PC 코드로 쳤다");
  // 같은 tree 의 다른 커밋도 main 에 없으면 바깥
  git(s.dir, ["checkout", "-q", "-b", "side", s.base]);
  git(s.dir, ["checkout", "-q", head2, "--", "."]);
  const side = commit(s.dir, {}, "side copy");
  assert.equal(treeOf(s.dir, side), treeOf(s.dir, head2));
  assert.equal((await hostChangeOfHead(app, ref(side)))?.id, hc.id, "base branch 에 없는 같은 tree 를 풀어 줬다");
  // 스쿼시 머지를 받아 온 흉내: main 에 같은 tree 의 커밋이 생기면 그 커밋은 이 저장소 코드다
  git(s.dir, ["checkout", "-q", "main"]);
  git(s.dir, ["checkout", "-q", head2, "--", "."]);
  const squash = commit(s.dir, {}, "squash");
  assert.equal(treeOf(s.dir, squash), treeOf(s.dir, head2));
  assert.equal((await hostChangeOfHead(app, ref(squash))), null, "main 에 들어온 머지(같은 tree)를 바깥 코드로 막았다");
  assert.equal((await provenanceOf(app, s.dir, root, squash, s.base)).external, null, "출처 판이 서버 규칙과 다르게 골랐다");
  assert.equal((await hostChangeOfHead(app, ref(s.head)))?.id, hc.id, "머지 전 옛 head 를 풀어 줬다");
});

test("바깥 head 검사: 신뢰 없으면 EXTERNAL_HEAD 거절(검사 기록 없음) - 같은 tree 의 다른 커밋도, 확인한 커밋과 다른 head 도, 그 커밋을 신뢰하면 돌고 감사 hostchange.trust(head·tree)", async () => {
  const { s, gh, app, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
  const hc = await importHostChange(app, t.id, 7, "test");
  const no = await checkNow(app, s.dir, "test", { head: s.head, base: s.base });
  assert.deepEqual([no.outcome, no.code], ["refused", "EXTERNAL_HEAD"]);
  assert.match(no.message ?? "", /바깥 변경 o\/n#7 의 코드예요/);
  assert.equal((await receiptsIn(s.dir, s.home)), 0, "거절했는데 검사가 돌았다");
  git(s.dir, ["commit", "-q", "--amend", "--no-edit", "--date=2001-01-01T00:00:00"], { configs: ["user.name=T", "user.email=t@example.invalid", "commit.gpgsign=false"] });
  const amended = git(s.dir, ["rev-parse", "HEAD"]).trim();
  assert.notEqual(amended, s.head);
  const same = await checkNow(app, s.dir, "test", { head: amended, base: s.base });
  assert.deepEqual([same.outcome, same.code], ["refused", "EXTERNAL_HEAD"], "같은 tree 의 다른 커밋으로 바깥 코드가 돌았다");
  // 확인 창이 보인 커밋(amended)과 검사할 커밋(s.head)이 다르면 - 그사이 가지가 움직인 것 - 돌지 않는다(Codex r1)
  const moved = await checkNow(app, s.dir, "test", { head: s.head, base: s.base, trustExternal: amended });
  assert.deepEqual([moved.outcome, moved.code], ["refused", "EXTERNAL_HEAD"], "본 커밋이 아닌 head 에 신뢰가 쓰였다");
  assert.match(moved.message ?? "", /확인한 head\(.{12}\)와 지금 검사할 head\(.{12}\)가 달라요/);
  assert.equal((await receiptsIn(s.dir, s.home)), 0);
  assert.ok(!listAudit(app, { subject: hc.id }).some((a) => a.action === "hostchange.trust"), "거절했는데 신뢰 감사가 남았다");
  for (const bad of [true, "yes", s.head.slice(0, 12), s.head.toUpperCase()]) assert.throws(() => trustHeadOf(bad), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT", String(bad));
  assert.deepEqual([trustHeadOf(undefined), trustHeadOf(null), trustHeadOf(false), trustHeadOf(s.head)], [null, null, null, s.head]);
  const yes = await checkNow(app, s.dir, "test", { head: s.head, base: s.base, trustExternal: s.head });
  assert.equal(yes.outcome, "receipt", yes.message ?? "");
  assert.equal((await receiptsIn(s.dir, s.home)), 1);
  const trust = listAudit(app, { subject: hc.id }).find((a) => a.action === "hostchange.trust");
  assert.deepEqual(trust?.detail, { where: "web", repoRoot: hc.bound?.repoRoot, commit: s.head, tree: treeOf(s.dir, s.head) });
  // 이 PC 코드(base)는 신뢰 없이도 돈다 - 문이 모든 검사를 막은 것이 아니다
  assert.notEqual((await checkNow(app, s.dir, "test", { head: s.base, base: s.base })).code, "EXTERNAL_HEAD");
  assert.equal((await externalHeadOf(app, { repoRoot: hc.bound?.repoRoot as string, commit: s.base, tree: treeOf(s.dir, s.base) })), null);
});

test("하트비트 자동 검사는 바깥 head 를 돌리지 않는다 - 이 PC 무인 실행 허용 카드가 적용돼 있어도 skipped(external_head) + 알림, 검사 기록 없음", async () => {
  const w = hbWorld();
  unattendedCard(w);
  const gh = fakeGh();
  w.app.env = gh.env; // 진짜 gh 가 불리지 않게 PATH 를 통째로 바꾼 환경(Windows 의 Path·PATH 섞임까지 맞춘 것)
  const t = addTracker(w.app, { projectId: w.project.id, kind: "github", repo: "o/n" }, "test");
  await reconcile(w.app);
  const base = git(w.dir, ["rev-parse", "HEAD"]).trim();
  const head = w.commit();
  gh.setApi("repos/o/n/pulls/3", ghPull(3, head, base));
  await importHostChange(w.app, t.id, 3, "test");
  const r = await reconcile(w.app);
  assert.deepEqual(r.results.map((x) => [x.work, x.status, x.reason]), [["watch", "skipped", "external_head"]], JSON.stringify(r));
  const [wk] = listWakes(w.app, { projectId: w.project.id });
  assert.deepEqual([wk?.status, wk?.skipReason], ["skipped", "external_head"]);
  const [rn] = listRuns(w.app, { projectId: w.project.id });
  assert.deepEqual([rn?.status, rn?.outcome], ["held", "external-head"]);
  const n = listNotifications(w.app, { projectId: w.project.id }).find((x) => x.kind === "heartbeat.watch");
  assert.match(n?.title ?? "", /바깥 변경 코드라 자동 검사하지 않았어요/);
  assert.equal((await receiptsIn(w.dir, w.home)), 0, "자동 검사가 바깥 코드를 돌렸다");
});

test("위임은 바깥 변경의 코드 위에서 시작하지 않는다 - base 가 받은 PR head 면 HOLD(run·체크아웃 없음), 머지됐다고 다시 읽으면 그 문은 열린다", async () => {
  const gh = fakeGh();
  const w = dlgWorld({ env: gh.env });
  const t = addTracker(w.app, { projectId: w.project.id, kind: "github", repo: "o/n" }, "test");
  gh.setApi("repos/o/n/pulls/4", ghPull(4, w.base, w.base));
  const hc = await importHostChange(w.app, t.id, 4, "test");
  await assert.rejects(
    async () => (await beginDelegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" })),
    (e: unknown) => e instanceof OrbitError && e.code === "HOLD" && /시작 커밋에 바깥 변경 o\/n#4의 코드가 있어 위임하지 않았어요/.test(e.message),
  );
  assert.deepEqual(listRuns(w.app, { projectId: w.project.id }), [], "바깥 코드 위에서 위임 run 이 생겼다");
  gh.setApi("repos/o/n/pulls/4", ghPull(4, w.base, w.base, { merged: true }));
  await refreshHostChange(w.app, hc.id, "test");
  const root = (w.project.repos[0] as Project["repos"][number]).rootCommit;
  assert.equal((await hostChangeOfHead(w.app, { repoRoot: root, commit: w.base, tree: treeOf(w.dir, w.base) })), null);
});

test("GitLab v4 MR: diff_refs.base_sha 로 묶고 커밋 상태·파이프라인을 읽기만(GET·토큰 머리) - 토큰 값은 DB·메시지에 없다, 다른 커밋의 파이프라인은 버린다", async () => {
  const s = await cardScenario({ check: "none", review: "none" });
  const TOKEN = "glpat-hostchange-fake-0123456789";
  const m = await gitlabMock((req) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/api/v4/projects/g%2Fp/merge_requests/3")
      return { status: 200, body: { id: 900, iid: 3, project_id: 5, source_project_id: 5, title: "MR 셋", state: "opened", target_branch: "main", author: { username: "bob" }, sha: s.head, diff_refs: { base_sha: s.base, head_sha: s.head, start_sha: s.base }, web_url: "http://127.0.0.1/g/p/-/merge_requests/3", description: BODY_MARK } };
    if (u.pathname === `/api/v4/projects/g%2Fp/repository/commits/${s.head}/statuses`) return { status: 200, body: [{ id: 1, sha: s.head, name: "build", status: "success", finished_at: AT }, { id: 2, sha: s.head, name: "deploy", status: "manual", created_at: AT }] };
    if (u.pathname === "/api/v4/projects/g%2Fp/pipelines") return { status: 200, body: [{ id: 77, sha: s.head, status: "failed", updated_at: AT }, { id: 78, sha: MISSING, status: "success", updated_at: AT }] };
    return { status: 404, body: { message: `404 ${TOKEN}` } };
  });
  mocks.push(m);
  const app = memApp({ home: s.home });
  app.env = { ...process.env, ORBIT_GL_HC: TOKEN };
  const project = addRepo(app, { repoDir: s.dir, actor: "test" });
  const t = addTracker(app, { projectId: project.id, kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_HC" }, "test");
  const hc = await importHostChange(app, t.id, `${m.base}/g/p/-/merge_requests/3`, "test");
  assert.deepEqual([hc.status, hc.display, hc.state, hc.crossRepo, hc.bound?.base], ["ok", `${t.display}!3`, "open", false, s.base]);
  assert.deepEqual(hc.evidence.map((r) => [r.scope[0], r.result, r.adapter?.tool]), [["build", "passed", "commit-status"], ["deploy", "unknown", "commit-status"], ["파이프라인 #77", "failed", "pipeline"]]);
  assert.ok(m.seen.every((x) => x.method === "GET" && x.headers["private-token"] === TOKEN), "GET 이 아니거나 토큰 머리가 없는 요청");
  assert.ok(!dumpDb(app).includes(TOKEN) && !dumpDb(app).includes(BODY_MARK));
  // v3 로 확인된 트래커는 MR 을 묻지 않는다 - 줄도 남기지 않는다
  run(app.db, "INSERT INTO tracker_probes (tracker_id, at, result) VALUES (?, ?, ?)", t.id, AT, JSON.stringify({ at: AT, apiVersion: "v3", serverVersion: "8.16.4", gitRangeOnly: true, project: { state: "available", reason: "" }, caps: {}, write: "unknown", notes: [] }));
  const seen = m.seen.length;
  await assert.rejects(importHostChange(app, t.id, "!4", "test"), (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && /v3/.test(e.message));
  assert.equal(m.seen.length, seen, "v3 서버에 v4 MR 을 물었다");
  assert.equal(listHostChanges(app, { trackerId: t.id }).length, 1);
});

test("옛 GitLab(diff_refs 없음): 호스트가 base 를 안 알려 주면 이 PC 에 이미 있는 base branch 로 갈라진 점을 구하고 그렇게 했다고 적는다", async () => {
  const s = await cardScenario({ check: "none", review: "none" });
  const m = await gitlabMock((req) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/api/v4/projects/g%2Fp/merge_requests/2") return { status: 200, body: { id: 9, iid: 2, project_id: 5, source_project_id: 6, title: "옛 MR", state: "merged", target_branch: "main", sha: s.head } };
    return { status: 200, body: [] };
  });
  mocks.push(m);
  const app = memApp({ home: s.home });
  const project = addRepo(app, { repoDir: s.dir, actor: "test" });
  const t = addTracker(app, { projectId: project.id, kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  const hc = await importHostChange(app, t.id, "!2", "test");
  assert.deepEqual([hc.state, hc.crossRepo, hc.hostBase, hc.bound?.base, hc.bound?.baseFrom], ["merged", true, null, s.base, "local"]);
  assert.ok(hc.notes.some((n) => n.includes("호스트가 알려 주지 않아 이 PC 의 refs/heads/main 로 구했어요")), hc.notes.join("\n"));
});

test("API 권한: 받기·다시 읽기·지우기는 그 프로젝트 canApprove - 보는이·구성원 아닌 approver 는 403 이고 아무것도 바뀌지 않는다, 다른 저장소 주소는 403", async () => {
  const { s, gh, app, root, project, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
  const owner = addPerson(app, { name: "주인" }, "test");
  const member = addPerson(app, { name: "승인", role: "approver" }, "test");
  setMember(app, project.id, member.id, "approver", "test");
  const outsider = addPerson(app, { name: "바깥", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const ws = await serve(app);
  const as = async (id: string) => client(ws, await login(app, ws, id));
  const [o, ma, out, v] = [await as(owner.id), await as(member.id), await as(outsider.id), await as(viewer.id)];
  for (const [who, c] of [["구성원 아닌 approver", out], ["보는이", v]] as const) assert.equal((await c.post(`/api/trackers/${t.id}/changes`, { ref: "7" })).status, 403, who);
  assert.equal(listHostChanges(app).length, 0, "권한 없는 받기가 줄을 남겼다");
  assert.equal((await ma.post(`/api/trackers/${t.id}/changes`, { ref: "https://github.com/x/y/pull/7" })).status, 403, "다른 저장소의 PR 을 받았다");
  const add = await ma.post(`/api/trackers/${t.id}/changes`, { ref: "7" });
  assert.equal(add.status, 200, add.text);
  const hc = add.json as HostChange;
  const before = JSON.stringify(all(app.db, "SELECT * FROM host_changes"));
  assert.equal((await out.post(`/api/host-changes/${hc.id}/refresh`)).status, 403);
  assert.equal((await v.del(`/api/host-changes/${hc.id}`)).status, 403);
  assert.equal(JSON.stringify(all(app.db, "SELECT * FROM host_changes")), before);
  // 읽기는 로그인한 사람(보는이 포함)
  assert.equal(((await v.get(`/api/trackers/${t.id}/changes`)).json as { changes: HostChange[] }).changes.length, 1);
  const detail = await v.get(`/api/host-changes/${hc.id}`);
  assert.equal(detail.status, 200);
  assert.ok((detail.json as { gaps: string[] }).gaps.some((g) => g.includes("merge에 필요한 검사 목록은 읽지 않았어요")));
  const prov = await v.get(`/api/projects/${project.id}/repos/${root}/provenance?head=${s.head}&base=${s.base}`);
  assert.equal(prov.status, 200, prov.text);
  assert.deepEqual((prov.json as Provenance).host.changes.map((c) => c.id), [hc.id]);
  // 바깥 head 검사: 신뢰 칸 없이 409/거절, 있으면 영수증
  const chk = await o.post(`/api/projects/${project.id}/repos/${root}/check`, { head: s.head, base: s.base });
  assert.equal((chk.json as { code?: string }).code, "EXTERNAL_HEAD", chk.text);
  // "믿음" 은 그 head 커밋이어야 한다 - true 같은 값은 400(아무것도 돌지 않음)
  assert.equal((await o.post(`/api/projects/${project.id}/repos/${root}/check`, { head: s.head, base: s.base, trustExternal: true })).status, 400);
  assert.equal((await receiptsIn(s.dir, s.home)), 0);
  const chk2 = await o.post(`/api/projects/${project.id}/repos/${root}/check`, { head: s.head, base: s.base, trustExternal: s.head });
  assert.equal((chk2.json as { outcome: string }).outcome, "receipt", chk2.text);
  assert.equal((await ma.del(`/api/host-changes/${hc.id}`)).status, 200);
  assert.equal(listHostChanges(app).length, 0);
});

test("처음 받기에서 못 읽으면 줄을 남기지 않고, 다시 읽기에서 못 읽으면 지난 내용은 두고 상태·이유만 - 이유 글의 비밀 값은 가린다", async () => {
  const { s, gh, app, t } = await world();
  const SECRET = "orbit-secret-value-0123456789";
  app.env = { ...app.env, ORBIT_TELEGRAM_TOKEN: SECRET };
  gh.setApi("repos/o/n/pulls/9", { fail: { code: 1, stderr: `HTTP 401: Bad credentials ${SECRET}` } });
  await assert.rejects(importHostChange(app, t.id, 9, "test"), (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && !e.message.includes(SECRET));
  assert.equal(listHostChanges(app).length, 0);
  gh.setApi("repos/o/n/pulls/9", ghPull(9, s.head, s.base));
  ghChecks(gh, s.head);
  const hc = await importHostChange(app, t.id, 9, "test");
  gh.setApi("repos/o/n/pulls/9", { fail: { code: 1, stderr: `HTTP 502 ${SECRET}` } });
  const r = await refreshHostChange(app, hc.id, "test");
  assert.equal(r.status, "failed");
  assert.deepEqual([r.head, r.evidence.length, r.bound?.base], [s.head, 3, s.base], "한 번 못 읽었다고 묶인 근거를 지웠다");
  assert.ok(!r.message.includes(SECRET) && !dumpDb(app).includes(SECRET), "비밀 값이 남았다");
});

test("지우기·트래커 떼기: 바깥 변경과 본 head 기록이 함께 사라진다 - 그 뒤에는 바깥 코드 문에 걸리지 않는다(사람이 지운 것)", async () => {
  const { s, gh, app, root, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
  gh.setApi("repos/o/n/pulls/8", ghPull(8, s.head, s.base));
  const a = await importHostChange(app, t.id, 7, "test");
  await importHostChange(app, t.id, 8, "test");
  const head = { repoRoot: root, commit: s.head, tree: treeOf(s.dir, s.head) };
  assert.equal((await hostChangesOfHead(app, head)).length, 2);
  removeHostChange(app, a.id, "test");
  assert.equal(listAudit(app, { subject: a.id })[0]?.action, "hostchange.remove");
  assert.equal((await hostChangesOfHead(app, head)).length, 1);
  removeTracker(app, t.id, "test");
  assert.deepEqual([count(app, "host_changes"), count(app, "host_change_heads")], [0, 0]);
  assert.equal((await hostChangeOfHead(app, head)), null);
  assert.throws(() => getTracker(app, t.id));
});

test("CLI: orbit change add·list·show·refresh·remove - 그리고 orbit check run 은 바깥 head 면 --trust-external <그 커밋> 없이 거절(2), 다른 커밋이면 거절, 그 커밋이면 검사 기록", async () => {
  const s = await cardScenario({ check: "none", review: "none" });
  const gh = fakeGh();
  const home = s.home;
  const env: NodeJS.ProcessEnv = { ...gh.env, ORBIT_HOME: home };
  const setup = diskApp(home);
  const project = addRepo(setup, { repoDir: s.dir, actor: "test" });
  const t: Tracker = addTracker(setup, { projectId: project.id, kind: "github", repo: "o/n" }, "test");
  setup.db.close();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
  ghChecks(gh, s.head);
  const orbit = async (...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(args, { out: (x) => out.push(x), err: (x) => err.push(x), cwd: s.dir, env });
    return { code, out: out.join(""), err: err.join("") };
  };
  const add = await orbit("change", "add", t.id, "#7", "--json");
  assert.equal(add.code, 0, add.err);
  const hc = (JSON.parse(add.out) as { change: HostChange }).change;
  assert.equal(hc.display, "o/n#7");
  const list = await orbit("change", "list", "--tracker", t.id);
  assert.match(list.out, /o\/n#7 {2}열림 {2}고친 것 #7/);
  const show = await orbit("change", "show", hc.id);
  assert.match(show.out, /호스트 보고는 읽어 오기만 했어요\. 승인이 아니에요/);
  assert.match(show.out, /✓ 성공 {2}ci\/test/);
  assert.match(show.out, /빠졌을 수 있는 것:[\s\S]*merge에 필요한 검사 목록은 읽지 않았어요/);
  assert.equal((await orbit("change", "add", t.id, "https://github.com/x/y/pull/7")).code, 1, "다른 저장소 PR 이 CLI 로 들어왔다");
  const no = await orbit("check", "run", "--head", s.head, "--base", s.base);
  assert.equal(no.code, 2, no.out + no.err);
  assert.match(no.err, /EXTERNAL_HEAD/);
  assert.ok(no.err.includes(`--trust-external ${s.head}`), "거절 글이 믿을 커밋을 알려 주지 않는다");
  const wrong = await orbit("check", "run", "--head", s.head, "--base", s.base, "--trust-external", s.base);
  assert.equal(wrong.code, 2, wrong.out + wrong.err);
  assert.match(wrong.err, /달라요/);
  assert.equal((await orbit("check", "run", "--head", s.head, "--base", s.base, "--trust-external", "abc")).code, 64);
  assert.equal((await orbit("check", "run", "--head", s.head, "--base", s.base, "--trust-external")).code, 64, "값 없는 --trust-external 을 믿음으로 받았다");
  const yes = await orbit("check", "run", "--head", s.head, "--base", s.base, "--trust-external", s.head);
  assert.equal(yes.code, 0, yes.out + yes.err);
  const refresh = await orbit("change", "refresh", hc.id);
  assert.equal(refresh.code, 0, refresh.err);
  assert.equal((await orbit("change", "remove", hc.id)).code, 0);
  assert.match((await orbit("change", "list")).out, /받은 바깥 변경이 없다/);
  assert.equal((await orbit("change", "nope")).code, 64);
  const after = diskApp(home);
  assert.ok(listAudit(after).some((a) => a.action === "hostchange.trust" && (a.detail as { where?: string }).where === "cli"));
  after.db.close();
});

test("정기 점검(정책 명령)도 바깥 head 를 돌리지 않는다 - 감시 branch 머리가 받은 PR head 면 이 PC 무인 실행 허용 카드가 있어도 skipped(external_head) + 알림, run 없음(Codex r1)", async () => {
  const c = clock(new Date("2026-10-13T09:00:00.000Z"));
  const w = hbWorld({ now: c.now });
  pinPolicy(w.home, w.root, policyText());
  unattendedCard(w);
  const gh = fakeGh();
  w.app.env = gh.env;
  const t = addTracker(w.app, { projectId: w.project.id, kind: "github", repo: "o/n" }, "test");
  await reconcile(w.app); // 감시 기준점
  const head = git(w.dir, ["rev-parse", "HEAD"]).trim();
  gh.setApi("repos/o/n/pulls/5", ghPull(5, head, head));
  await importHostChange(w.app, t.id, 5, "test");
  createRoutine(w.app, { projectId: w.project.id, kind: "custom", command: "test", schedule: "* * * * *" }, "t");
  c.advance(61_000);
  const r = await reconcile(w.app);
  assert.deepEqual(r.results.map((x) => [x.work, x.status, x.reason]), [["routine", "skipped", "external_head"]], JSON.stringify(r));
  assert.deepEqual(listRuns(w.app, { projectId: w.project.id }).filter((x) => x.kind === "routine"), [], "바깥 코드 위에서 정기 점검 run 이 생겼다");
  const n = listNotifications(w.app, { projectId: w.project.id }).find((x) => x.kind === "heartbeat.routine");
  assert.match(n?.title ?? "", /바깥 변경 코드라 정기 점검\(정책 명령\)을 건너뛰었어요/);
});

test("받을 때 이 PC 에 없던 head 도, 나중에 받아 오면 같은 tree 의 다른 커밋까지 바깥 코드로 알아본다 - tree 를 그때 이 PC 에서 구한다(Codex r1)", async () => {
  const { s, gh, app, root, t } = await world();
  const up = tmp("orbit-hc-up-");
  git(up, ["clone", "-q", s.dir, "."]);
  git(up, ["checkout", "-q", "-b", "px"]);
  const x = commit(up, { "px.txt": "px\n" }, "px");
  gh.setApi("repos/o/n/pulls/7", ghPull(7, x, s.base));
  const hc = await importHostChange(app, t.id, 7, "test");
  assert.equal(hc.bound, null, "이 PC 에 없는 head 를 묶었다");
  // 사용자가 직접 받아 오고(Orbit 이 아니라), 같은 tree 의 다른 커밋을 만든다
  git(s.dir, ["fetch", "-q", up, "px:refs/heads/px"]);
  git(s.dir, ["checkout", "-q", "px"]);
  git(s.dir, ["commit", "-q", "--amend", "--no-edit", "--date=2001-01-01T00:00:00"], { configs: ["user.name=T", "user.email=t@example.invalid", "commit.gpgsign=false"] });
  const y = git(s.dir, ["rev-parse", "HEAD"]).trim();
  assert.notEqual(y, x);
  assert.equal(treeOf(s.dir, y), treeOf(s.dir, x));
  assert.equal((await hostChangeOfHead(app, { repoRoot: root, commit: x, tree: treeOf(s.dir, x) }))?.id, hc.id);
  assert.equal((await hostChangeOfHead(app, { repoRoot: root, commit: y, tree: treeOf(s.dir, y) }))?.id, hc.id, "tree 를 몰랐던 head 와 같은 tree 의 커밋을 이 PC 코드로 쳤다");
  const no = await checkNow(app, s.dir, "test", { head: y, base: s.base });
  assert.deepEqual([no.outcome, no.code], ["refused", "EXTERNAL_HEAD"]);
  assert.equal((await hostChangeOfHead(app, { repoRoot: root, commit: s.base, tree: treeOf(s.dir, s.base) })), null);
});

test("같은 head 커밋이 이름표가 다른 저장소 둘에 있으면 - 원격으로 고르지 못하면 묶지 않고, 어느 쪽이든 그 저장소의 이름표로 바깥 코드로 본다(Codex r1)", async () => {
  const { s, gh, app, project, root, t } = await world();
  // 둘째 저장소: 같은 이력 + 더 오래된 남의 뿌리를 합쳐 이름표(가장 오래된 첫 커밋)가 다르다
  const b = tmp("orbit-hc-b-");
  git(b, ["clone", "-q", s.dir, "."]);
  git(b, ["config", "core.autocrlf", "false"]);
  git(b, ["checkout", "-q", "--orphan", "old"]);
  git(b, ["rm", "-rfq", "."]);
  const id = ["user.name=T", "user.email=t@example.invalid", "commit.gpgsign=false"];
  const r0 = spawnSync("git", ["-C", b, ...id.flatMap((c) => ["-c", c]), "commit", "-q", "--allow-empty", "-m", "old root"], { encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z", GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z" } });
  assert.equal(r0.status, 0, r0.stderr);
  git(b, ["checkout", "-q", "feat"]);
  git(b, ["merge", "-q", "--allow-unrelated-histories", "--no-edit", "old"], { configs: id });
  // 처음엔 첫 저장소에만 붙어 있다 - 그 저장소에 묶인다
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
  const first = await importHostChange(app, t.id, 7, "test");
  assert.equal(first.bound?.repoRoot, root);
  const p2 = addRepo(app, { repoDir: b, projectId: project.id, actor: "test" });
  const roots = p2.repos.map((x) => x.rootCommit);
  assert.equal(new Set(roots).size, 2, "둘째 저장소의 이름표가 같다");
  const rootB = roots.find((x) => x !== root) as string;
  // 둘째 저장소가 붙은 뒤 다시 읽으면 어느 저장소의 변경인지 모른다 - 본 head 기록도 "그 프로젝트의 어느 저장소든" 으로 넓힌다
  const hc = await refreshHostChange(app, first.id, "test");
  assert.equal(hc.bound, null, "어느 저장소의 변경인지 모르는데 묶었다");
  assert.match(hc.unbound ?? "", /서로 다른 저장소 2곳/);
  const tree = treeOf(s.dir, s.head);
  assert.equal((await hostChangeOfHead(app, { repoRoot: root, commit: s.head, tree }))?.id, hc.id);
  assert.equal((await hostChangeOfHead(app, { repoRoot: rootB, commit: s.head, tree }))?.id, hc.id, "둘째 저장소의 같은 커밋을 이 PC 코드로 쳤다");
  // 그 호스트 저장소를 원격으로 둔 저장소가 하나면 그 저장소에 묶는다 - 바깥 코드 판별은 여전히 두 저장소 다
  git(b, ["remote", "set-url", "origin", "https://github.com/o/n.git"]);
  const again = await refreshHostChange(app, hc.id, "test");
  assert.equal(again.bound?.repoRoot, rootB, "원격으로 고를 수 있는데 묶지 않았다");
  assert.equal((await hostChangeOfHead(app, { repoRoot: root, commit: s.head, tree }))?.id, hc.id, "묶은 뒤 다른 저장소의 같은 커밋을 풀어 줬다");
});

test("호스트가 알려 준 base 커밋이 이 PC 에 없으면 이 PC 의 branch 로 대신하지 않고 묶지 않는다 - 칠 명령만 보인다, head 는 바깥 코드로 메모리(Codex r1)", async () => {
  const { s, gh, app, root, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, MISSING));
  const hc = await importHostChange(app, t.id, 7, "test");
  assert.equal(hc.bound, null, "호스트 base 가 없는데 이 PC branch 로 묶었다");
  assert.match(hc.unbound ?? "", /호스트가 알려 준 base 쪽 커밋 ffffffffffff 이 이 PC 저장소에 없어요/);
  assert.match(hc.fetchHint ?? "", /pull\/7\/head main$/);
  assert.ok(!hc.notes.some((n) => n.includes("refs/heads/main")), hc.notes.join("\n"));
  assert.equal((await hostChangeOfHead(app, { repoRoot: root, commit: s.head, tree: treeOf(s.dir, s.head) }))?.id, hc.id);
});

test("부분 복제(partial clone) 저장소에서도 받아 오지 않는다 - 없는 head 를 물을 때 원격(promisor)에서 몰래 받지 않고 묶지 않음(Codex r1)", async () => {
  const { s, gh, app, root, t } = await world();
  const up = tmp("orbit-hc-promisor-");
  git(up, ["clone", "-q", s.dir, "."]);
  git(up, ["checkout", "-q", "-b", "px"]);
  const x = commit(up, { "px.txt": "px\n" }, "px");
  for (const [k, v] of [["uploadpack.allowanysha1inwant", "true"], ["uploadpack.allowfilter", "true"]] as const) git(up, ["config", k, v]);
  for (const [k, v] of [["core.repositoryformatversion", "1"], ["extensions.partialclone", "origin"], ["remote.origin.url", up], ["remote.origin.promisor", "true"]] as const) git(s.dir, ["config", k, v]);
  gh.setApi("repos/o/n/pulls/7", ghPull(7, x, s.base));
  const hc = await importHostChange(app, t.id, 7, "test");
  assert.equal(hc.bound, null);
  assert.match(hc.unbound ?? "", /이 PC 의 프로젝트 저장소에 없어요/);
  (await hostChangeOfHead(app, { repoRoot: root, commit: s.base, tree: treeOf(s.dir, s.base) })); // tree 모르는 줄을 이 PC 에서 맞춰 보는 길도
  assert.notEqual(tryGit(s.dir, ["--no-lazy-fetch", "cat-file", "-e", `${x}^{commit}`]).status, 0, "Orbit 이 원격(promisor)에서 PR head 를 받아 왔다");
});

test("성공한 응답의 글자도 가린다 - 제목·작성자·주소·검사 이름의 토큰 모양·이 PC 비밀 값이 DB·감사에 남지 않고, 가려진 주소는 버린다(Codex r1)", async () => {
  const { s, gh, app, t } = await world();
  const SECRET = "orbit-secret-value-9876543210";
  app.env = { ...app.env, ORBIT_TELEGRAM_TOKEN: SECRET };
  const TOK = `ghp_${"z".repeat(36)}`;
  gh.setApi("repos/o/n/pulls/7", { ...ghPull(7, s.head, s.base, { title: `고침 ${TOK}` }), user: { login: `u-${SECRET}` }, html_url: `https://github.com/o/n/pull/7?t=${TOK}` });
  gh.setApi(`repos/o/n/commits/${s.head}/check-runs`, { total_count: 1, check_runs: [{ id: 11, head_sha: s.head, name: `ci ${SECRET}`, status: "completed", conclusion: "success", completed_at: AT, app: { id: 1 } }] });
  gh.setApi(`repos/o/n/commits/${s.head}/status`, { state: "success", total_count: 1, statuses: [{ context: `ctx-${TOK}`, state: "success", updated_at: AT }] });
  const hc = await importHostChange(app, t.id, 7, "test");
  const seen = JSON.stringify(hc) + dumpDb(app) + JSON.stringify(listAudit(app));
  assert.ok(!seen.includes(TOK) && !seen.includes(SECRET), "응답 글자 속 토큰·비밀이 남았다");
  assert.equal(hc.url, null, "가려진 주소를 링크로 남겼다");
  assert.match(hc.title, /^고침 /);
  assert.deepEqual(hc.evidence.map((r) => r.result), ["passed", "passed"]);
  for (const r of hc.evidence) assert.doesNotThrow(() => parseCheckReceipt(JSON.parse(JSON.stringify(r))), "가린 호스트 보고가 계약 검사기를 다시 통과하지 못한다");
});

test("옛 git(--no-lazy-fetch 모름)의 부분 복제는 head 가 있는지 '모름' - 묶지 않고, 같은 tree 의 다른 커밋도 바깥 코드로 본다(닫힘, Codex r2)", async () => {
  const { s, gh, app, root, t } = await world();
  noLazyFetch.supported = false; // 옛 git 흉내
  try {
    for (const [k, v] of [["remote.origin.url", tmp("orbit-hc-nowhere-")], ["remote.origin.promisor", "true"]] as const) git(s.dir, ["config", k, v]);
    gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
    const hc = await importHostChange(app, t.id, 7, "test");
    assert.equal(hc.bound, null, "있는지 모르는데 묶었다");
    assert.match(hc.unbound ?? "", /--no-lazy-fetch 를 몰라/);
    git(s.dir, ["commit", "-q", "--amend", "--no-edit", "--date=2001-01-01T00:00:00"], { configs: ["user.name=T", "user.email=t@example.invalid", "commit.gpgsign=false"] });
    const amended = git(s.dir, ["rev-parse", "HEAD"]).trim();
    assert.equal((await hostChangeOfHead(app, { repoRoot: root, commit: amended, tree: treeOf(s.dir, amended) }))?.id, hc.id, "tree 를 모른다고 같은 tree 의 커밋을 이 PC 코드로 쳤다");
    const no = await checkNow(app, s.dir, "test", { head: amended, base: s.base });
    assert.deepEqual([no.outcome, no.code], ["refused", "EXTERNAL_HEAD"]);
    assert.equal((await receiptsIn(s.dir, s.home)), 0);
  } finally {
    noLazyFetch.supported = null;
  }
});

test("부분 복제 설정은 git 의 참 값으로 읽는다 - promisor=1 이어도 받아 오지 않고(새 git), 옛 git 은 1·yes·on·값 없음을 부분 복제로 알아본다(Codex r2)", async () => {
  const { s, gh, app, t } = await world();
  const up = tmp("orbit-hc-promisor1-");
  git(up, ["clone", "-q", s.dir, "."]);
  git(up, ["checkout", "-q", "-b", "px"]);
  const x = commit(up, { "px.txt": "px\n" }, "px");
  for (const [k, v] of [["uploadpack.allowanysha1inwant", "true"], ["uploadpack.allowfilter", "true"]] as const) git(up, ["config", k, v]);
  // extensions.partialclone 없이 promisor=1 만 - git 은 이것도 promisor 원격으로 본다
  for (const [k, v] of [["remote.origin.url", up], ["remote.origin.promisor", "1"]] as const) git(s.dir, ["config", k, v]);
  gh.setApi("repos/o/n/pulls/7", ghPull(7, x, s.base));
  const hc = await importHostChange(app, t.id, 7, "test");
  assert.equal(hc.bound, null);
  assert.notEqual(tryGit(s.dir, ["--no-lazy-fetch", "cat-file", "-e", `${x}^{commit}`]).status, 0, "promisor=1 원격에서 PR head 를 받아 왔다");
  noLazyFetch.supported = false;
  try {
    gh.setApi("repos/o/n/pulls/8", ghPull(8, s.head, s.base));
    for (const v of ["1", "yes", "on", "TRUE"]) {
      git(s.dir, ["config", "remote.origin.promisor", v]);
      assert.match((await importHostChange(app, t.id, 8, "test")).unbound ?? "", /--no-lazy-fetch 를 몰라/, `promisor=${v}`);
    }
    git(s.dir, ["config", "--unset", "remote.origin.promisor"]);
    appendFileSync(join(s.dir, ".git", "config"), '[remote "origin"]\n\tpromisor\n');
    assert.match((await importHostChange(app, t.id, 8, "test")).unbound ?? "", /--no-lazy-fetch 를 몰라/, "값 없는 promisor");
    git(s.dir, ["config", "--unset-all", "remote.origin.promisor"]);
    git(s.dir, ["config", "remote.origin.promisor", "false"]);
    assert.equal((await importHostChange(app, t.id, 8, "test")).bound?.base, s.base, "부분 복제가 아닌데 묶지 않았다");
  } finally {
    noLazyFetch.supported = null;
  }
});

test("머지 확인·안내 명령이 믿는 원격은 호스트까지 같아야 한다 - 경로 끝만 같은 남의 서버의 원격 추적 main 이 PR head 를 가리켜도 바깥 코드 그대로(Codex r2)", async () => {
  const { s, gh, app, root, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base, { merged: true }));
  gh.setApi("repos/o/n/pulls/8", ghPull(8, MISSING, s.base));
  const hc = await importHostChange(app, t.id, 7, "test");
  const ref = { repoRoot: root, commit: s.head, tree: treeOf(s.dir, s.head) };
  // 경로 끝만 같은 남의 서버, git 이 실제로는 남의 서버에 붙는 꼴(사용자 칸의 ':'·'%2f'), insteadOf 로 바뀌는 주소(Codex r3)
  git(s.dir, ["config", "url.https://attacker.invalid/.insteadOf", "https://github.com/o/"]);
  for (const [name, url] of [
    ["evil", "https://attacker.invalid/o/n.git"],
    ["evil2", "git@attacker.invalid:o/n.git"],
    ["evil3", "https://attacker.invalid/github.com/o/n.git"],
    ["evil4", "attacker.invalid:payload@github.com:o/n.git"],
    ["evil5", "ssh://attacker.invalid%2f@github.com/o/n.git"],
    ["evil6", "https://github.com/o/n.git"],
  ] as const) {
    git(s.dir, ["remote", "add", name, url]);
    git(s.dir, ["update-ref", `refs/remotes/${name}/main`, s.head]);
  }
  assert.match(git(s.dir, ["remote", "get-url", "evil6"]), /attacker\.invalid/, "insteadOf 가 펼쳐지지 않았다(시험 준비)");
  assert.equal((await hostChangeOfHead(app, ref))?.id, hc.id, "남의 서버 원격의 main 을 믿고 머지됐다고 쳤다");
  assert.equal((await importHostChange(app, t.id, 8, "test")).fetchHint, "git fetch <원격 이름> pull/8/head main", "남의 서버 원격을 안내했다");
  // 진짜 호스트 원격(scp 꼴·대소문자)이 그 커밋을 담으면 머지된 것으로 본다
  git(s.dir, ["remote", "add", "origin", "git@github.com:O/N.git"]);
  git(s.dir, ["update-ref", "refs/remotes/origin/main", s.head]);
  assert.equal((await hostChangeOfHead(app, ref)), null, "진짜 원격의 main 에 들어온 머지를 바깥 코드로 막았다");
  assert.equal((await importHostChange(app, t.id, 8, "test")).fetchHint, "git fetch origin pull/8/head main");
  // GitLab: 트래커 주소의 호스트 + 경로(ssh 는 하위 경로 없이) - 다른 호스트·다른 경로는 아니다
  const m = await gitlabMock((req) => (new URL(req.url, "http://x").pathname.endsWith("/merge_requests/3") ? { status: 200, body: { id: 1, iid: 3, project_id: 5, source_project_id: 5, title: "MR", state: "opened", target_branch: "main", sha: MISSING, diff_refs: { base_sha: s.base, head_sha: MISSING } } } : { status: 200, body: [] }));
  mocks.push(m);
  const host = new URL(m.base).hostname;
  const glt = addTracker(app, { projectId: hc.projectId, kind: "gitlab", baseUrl: `${m.base}/gitlab`, projectPath: "g/p" }, "test");
  git(s.dir, ["remote", "add", "glx", `git@other.invalid:g/p.git`]);
  git(s.dir, ["remote", "add", "gly", `http://${host}:1/gitlab/g/q.git`]);
  assert.equal((await importHostChange(app, glt.id, 3, "test")).fetchHint, "git fetch <원격 이름> merge-requests/3/head main");
  git(s.dir, ["remote", "add", "gl", `ssh://git@${host}:2222/g/p.git`]);
  assert.equal((await importHostChange(app, glt.id, 3, "test")).fetchHint, "git fetch gl merge-requests/3/head main");
});

test("원격 주소는 엄격한 꼴만 - git 과 해석이 갈릴 수 있는 꼴은 받지 않고, IPv6 는 [ ] 안을 호스트로(Codex r3)", () => {
  const ok: [string, string, string][] = [
    ["https://github.com/O/N.git", "github.com", "o/n"],
    ["https://user@github.com:443/o/n/", "github.com", "o/n"],
    ["ssh://git@github.com/o/n.git", "github.com", "o/n"],
    ["git@github.com:o/n.git", "github.com", "o/n"],
    ["github.com:o/n", "github.com", "o/n"],
    ["git@[2001:db8::1]:g/p.git", "2001:db8::1", "g/p"],
    ["ssh://git@[2001:DB8::1]:2222/g/p.git", "2001:db8::1", "g/p"],
    ["http://gl.example:8080/gitlab/g/p.git", "gl.example", "gitlab/g/p"],
    ["git@[::ffff:127.0.0.1]:g/p.git", "::ffff:7f00:1", "g/p"],
  ];
  for (const [u, host, path] of ok) assert.deepEqual(remoteParts(u), { host, path }, u);
  for (const u of [
    "attacker.invalid:payload@github.com:o/n.git",
    "ssh://attacker.invalid%2f@github.com/o/n.git",
    "https://github.com/o/n%2e.git",
    "https://a@b@github.com/o/n.git",
    "git@github.com:o/n.git extra",
    "ext::sh -c touch% /tmp/x",
    "file:///home/o/n.git",
    "/home/o/n.git",
    "https://github.com",
  ])
    assert.equal(remoteParts(u), null, u);
});

test("밀려난 옛 head 도, 본 뒤에 프로젝트에 붙은 다른 이름표의 저장소에서 같은 tree 면 바깥 코드다(Codex r2)", async () => {
  const { s, gh, app, project, root, t } = await world();
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base));
  const hc = await importHostChange(app, t.id, 7, "test");
  const head2 = commit(s.dir, { "feature.txt": "feature v2\n" }, "v2");
  gh.setApi("repos/o/n/pulls/7", ghPull(7, head2, s.base));
  await refreshHostChange(app, hc.id, "test");
  // 둘째 저장소: 옛 head 위에 더 오래된 남의 뿌리를 합친 커밋 - 옛 head 와 같은 tree, 다른 이름표
  const b = tmp("orbit-hc-oldb-");
  git(b, ["clone", "-q", s.dir, "."]);
  git(b, ["config", "core.autocrlf", "false"]);
  git(b, ["checkout", "-q", "--orphan", "old"]);
  git(b, ["rm", "-rfq", "."]);
  const id = ["user.name=T", "user.email=t@example.invalid", "commit.gpgsign=false"];
  const r0 = spawnSync("git", ["-C", b, ...id.flatMap((c) => ["-c", c]), "commit", "-q", "--allow-empty", "-m", "old root"], { encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z", GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z" } });
  assert.equal(r0.status, 0, r0.stderr);
  git(b, ["checkout", "-q", "-b", "y", s.head]);
  git(b, ["merge", "-q", "--allow-unrelated-histories", "--no-edit", "old"], { configs: id });
  const merged = git(b, ["rev-parse", "HEAD"]).trim();
  assert.equal(treeOf(b, merged), treeOf(s.dir, s.head));
  const rootB = addRepo(app, { repoDir: b, projectId: project.id, actor: "test" }).repos.map((x) => x.rootCommit).find((x) => x !== root) as string;
  assert.equal((await hostChangeOfHead(app, { repoRoot: rootB, commit: merged, tree: treeOf(b, merged) }))?.id, hc.id, "나중에 붙은 저장소의 옛 head 같은 tree 를 이 PC 코드로 쳤다");
  // 프로젝트 밖의 다른 이름표 저장소는 그 변경과 상관없다
  assert.equal((await hostChangeOfHead(app, { repoRoot: "e".repeat(40), commit: merged, tree: treeOf(b, merged) })), null);
});

test("가리기는 자르기 전에 - 잘리는 자리에 걸친 비밀·토큰 조각도 남지 않는다(검사 이름·제목·gh 오류 글, Codex r2)", async () => {
  const { s, gh, app, t } = await world();
  const SECRET = "orbit-secret-value-abcdefghij";
  app.env = { ...app.env, ORBIT_TELEGRAM_TOKEN: SECRET };
  const TOK = `ghp_${"y".repeat(36)}`;
  gh.setApi("repos/o/n/pulls/7", ghPull(7, s.head, s.base, { title: `${"t".repeat(190)}${TOK}` }));
  gh.setApi(`repos/o/n/commits/${s.head}/check-runs`, { total_count: 1, check_runs: [{ id: 11, head_sha: s.head, name: `${"n".repeat(75)}${SECRET}`, status: "completed", conclusion: "success", completed_at: AT, app: { id: 1 } }] });
  gh.setApi(`repos/o/n/commits/${s.head}/status`, { state: "success", total_count: 1, statuses: [{ context: `${"c".repeat(90)}${TOK}`, state: "success", updated_at: AT }] });
  const hc = await importHostChange(app, t.id, 7, "test");
  const seen = JSON.stringify(hc) + dumpDb(app);
  for (const frag of [SECRET.slice(0, 12), TOK.slice(0, 10)]) assert.ok(!seen.includes(frag), `잘린 조각이 남았다: ${frag}`);
  gh.setApi("repos/o/n/pulls/9", { fail: { code: 1, stderr: `${"e".repeat(230)}${SECRET}` } });
  await assert.rejects(importHostChange(app, t.id, 9, "test"), (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && !e.message.includes(SECRET.slice(0, 8)));
  // 숨는 글자(U+200B·방향 제어)로 쪼갠 비밀·토큰 - 다듬기가 되살린 뒤에도 가려진다(Codex r3)
  const split = (x: string, ch: string): string => `${x.slice(0, 7)}${ch}${x.slice(7)}`;
  gh.setApi("repos/o/n/pulls/10", { ...ghPull(10, s.head, s.base, { title: `고침 ${split(TOK, "\u200b")}` }), user: { login: split(SECRET, "\u202e") } });
  const z = await importHostChange(app, t.id, 10, "test");
  const seen2 = JSON.stringify(z) + dumpDb(app);
  assert.ok(!seen2.includes(TOK) && !seen2.includes(SECRET), "숨는 글자로 쪼갠 비밀이 다듬기로 되살아나 남았다");
  // 줄바꿈·겹친 공백이 든 비밀이 JSON 글자로 새어 나와도 가려진다 - 다듬기 전 가리기(Codex r4)
  const ODD = "R4Synthetic\nPrivate  Value";
  const mask = maskOf({ ...app, env: { ...app.env, ORBIT_TELEGRAM_TOKEN: ODD } } as App);
  for (const leak of [JSON.stringify({ error: ODD }), JSON.stringify(JSON.stringify({ error: ODD })), `x ${ODD} y`, `x ${ODD.replace("Private", "Pri\u200bvate")} y`]) {
    const out = mask(leak);
    assert.ok(!out.includes("Private") && !out.includes("Pri"), `비밀이 남았다: ${out}`);
  }
  // 토큰 모양 앞부분 뒤에 숨는 글자를 끼워도 뒷부분이 남지 않는다 - 한 번만, 다듬은 뒤에 가린다(Codex r5)
  const LONG = `ghp_${"A".repeat(20)}${"B".repeat(16)}`;
  const mask2 = maskOf({ ...app, env: { ...app.env, ORBIT_TELEGRAM_TOKEN: LONG } } as App);
  for (const leak of [`x ghp_${"A".repeat(20)}\u200b${"B".repeat(16)} y`, `x ${LONG} y`]) {
    const out = mask2(leak);
    assert.ok(!out.includes("AAAA") && !out.includes("BBBB"), `토큰 조각이 남았다: ${out}`);
  }
});

test("CLI 검사: Orbit 기록(DB)이 없는 설정 폴더에서는 바깥 변경도 없다 - 새 기록을 만들지 않고 그대로 검사한다", async () => {
  const s = await cardScenario({ check: "none", review: "none" });
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["check", "run", "--head", s.head, "--base", s.base], { out: (x) => out.push(x), err: (x) => err.push(x), cwd: s.dir, env: { ...process.env, ORBIT_HOME: s.home } });
  assert.equal(code, 0, out.join("") + err.join(""));
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  assert.equal(existsSync(join(s.home, "orbit.db")), false, "검사만 했는데 Orbit DB 를 새로 만들었다");
});
