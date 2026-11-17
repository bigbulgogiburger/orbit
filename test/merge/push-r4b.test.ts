// 원격 push R4b — 원격이 push 를 거부했을 때 사유로 나눈다: 앞서 있음(non-fast-forward·fetch first·stale info)만 REMOTE_AHEAD,
// 그 밖의 거부(remote rejected — 보호 브랜치·pre-receive 훅 등)는 REMOTE_REJECTED + 가린 사유 한 줄.
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { previewPush, pushNow, pushSpawns } from "../../src/merge/push.ts";
import { git } from "../../src/runner/git.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { IDENTITY, decide, gateOf, mergeWorld, throwsCode, type World, web } from "./helpers.ts";

after(cleanup);
afterEach(() => {
  pushSpawns.beforePush = null;
});

function bare(): string {
  const d = join(tmp("orbit-push-remote-"), "r.git");
  git(tmp("orbit-push-cwd-"), ["init", "--bare", "-q", d]);
  return d;
}
const tipOf = (remote: string, branch = "main"): string => git(remote, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]).trim();
const req = (w: World) => ({ projectId: w.projectId, path: w.path, person: w.owner, via: web });

async function mergedWorld(): Promise<{ w: World; newOid: string }> {
  const w = await mergeWorld();
  await decide(w);
  const g = await gateOf(w);
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const r = await mergeNow(w.app, { projectId: w.projectId, path: w.path, head: g.head as string, base: g.base as string, targetRef: g.targetRef, person: w.owner, seenGateHash: g.gateHash, via: web });
  return { w, newOid: r.newOid };
}

test("ORB-199-R4b 원격 pre-receive 훅이 거부 → REMOTE_REJECTED(REMOTE_AHEAD 아님) + 사유 한 줄, 원격 끝 그대로, 성공 감사 없음", async () => {
  const { w } = await mergedWorld();
  const remote = bare();
  git(w.path, ["remote", "add", "origin", remote]);
  const hook = join(remote, "hooks", "pre-receive");
  writeFileSync(hook, "#!/bin/sh\necho 'protected branch: main' >&2\nexit 1\n");
  chmodSync(hook, 0o755);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  let msg = "";
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: v.viewHash }), "HOLD", /REMOTE_REJECTED: 원격이 push 를 거부했어요: /);
  await assert.rejects(() => pushNow(w.app, { ...req(w), viewHash: v.viewHash }), (e: Error) => { msg = e.message; return true; });
  assert.doesNotMatch(msg, /REMOTE_AHEAD|원격이 앞서 있어요/);
  assert.match(msg, /pre-receive hook declined/, "거부 사유(porcelain 요약)를 보이지 않았다");
  assert.doesNotMatch(msg, /\n/, "사유가 한 줄이 아니다");
  assert.equal(tipOf(remote), "");
  const audits = listAudit(w.app, { limit: 50 });
  assert.ok(!audits.some((a) => a.action === "merge.push"), "거부를 성공으로 남겼다");
  assert.ok(audits.some((a) => a.action === "merge.push.refused" && (a.detail as { code?: string }).code === "REMOTE_REJECTED"));
});

test("ORB-199-R4b 진짜 non-fast-forward(미리 보기 뒤 다른 사람이 원격에 올림) → REMOTE_AHEAD 그대로", async () => {
  const { w } = await mergedWorld();
  const remote = bare();
  git(w.path, ["push", "-q", remote, `${w.s.base}:refs/heads/main`]);
  git(w.path, ["remote", "add", "origin", remote]);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  // 원격 끝을 읽은 뒤 ~ push 직전에 다른 clone 이 원격을 앞서게 한다 → 원격이 이 push 를 non-ff 로 거부한다.
  pushSpawns.beforePush = () => {
    const other = join(tmp("orbit-push-other-"), "c");
    git(tmp("orbit-push-cwd-"), ["clone", "-q", "-b", "main", remote, other]);
    git(other, ["commit", "-q", "--allow-empty", "-m", "ahead"], { configs: [...IDENTITY, "commit.gpgsign=false"] });
    git(other, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
  };
  const before = () => tipOf(remote);
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: v.viewHash }), "CONFLICT", /REMOTE_AHEAD: 원격이 앞서 있어요/);
  assert.notEqual(before(), w.s.base, "다른 사람의 commit 이 원격에 있어야 시험이 의미 있다");
});

test("ORB-199-R4b 화면·CLI: 거절 코드를 따로 옮기지 않고 서버 글(코드: 사유)을 그대로 그린다 - 새 코드 REMOTE_REJECTED 도 같은 자리에 보인다", () => {
  const box = readFileSync(new URL("../../ui/src/components/merge-gate.tsx", import.meta.url), "utf8");
  const common = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
  const cli = readFileSync(new URL("../../src/cli/merge.ts", import.meta.url), "utf8");
  // push 버튼은 ActionButton — 실패하면 오류 글(e.message = "코드: 사유")을 토스트로 그대로 보인다.
  assert.match(box.slice(box.indexOf("function PushBox")), /<ActionButton/);
  // ORB-256·292: 알림에 다음 길 단추가 더 붙을 뿐 — 글은 여전히 e.message 그대로(공통 failToast)
  assert.match(common, /failToast\(e\);/);
  assert.match(readFileSync(new URL("../../ui/src/lib/store.ts", import.meta.url), "utf8"), /toast\(e instanceof Error \? e\.message : String\(e\), "bad", action\);/);
  // 미리 보기 거절은 서버 reason 그대로, CLI 는 "거절됨(코드): 글"·"[거절] 코드: 이유" 그대로.
  assert.match(box, /\{p\.reason\}/);
  assert.match(cli, /io\.err\(`거절됨\(\$\{e\.code\}\): \$\{e\.message\}\\n`\)/);
  assert.match(cli, /\[거절\] \$\{v\.code\}/);
  // 코드별로 글을 바꿔 끼우는 표가 화면·CLI 에 없다(새 코드가 빠질 자리가 없다).
  for (const src of [box, cli]) assert.doesNotMatch(src, /REMOTE_AHEAD|REMOTE_REJECTED/);
});
