import type { App } from "../core/app.ts";
import { newId } from "../core/app.ts";
import { one, run, tx } from "../core/db.ts";
import { OrbitError, text } from "../core/errors.ts";
import { admit } from "../core/hooks.ts";
import { approvalViewHash, issueApproval, registerApprovalKind, type Approval } from "../approvals/approvals.ts";
import { canApprove, getProject } from "../org/projects.ts";
import { commonDirAsync, gitAsync, tryGit, tryGitAsync } from "../runner/git.ts";
import { storeFor } from "../runner/store.ts";
import { readDeployEvidence } from "../runner/deploy-evidence.ts";
import { deployKeySettings } from "./failure.ts";
import { outputMasker } from "../runner/secrets.ts";
import { credentials, retainedRuleTokenMatcher } from "./credentials.ts";
import { looksLikeJenkinsToken, someParameterValue } from "./parameter-secrets.ts";
import { assertTransportIdentity, ensureDeploy, fail, getTarget, hash, pinnedTransportIdentity, targetHash, only } from "./store.ts";
import { DEPLOY_GAPS, TRANSPORT_LABEL, type DeployIntent, type Target } from "./types.ts";
const refPart = (v: unknown): string => {
  if (typeof v !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_./-]{0,99}$/.test(v) || v.includes("..") || v.includes("//") || v.endsWith("/") || v.endsWith(".lock")) throw new OrbitError("BAD_INPUT", "배포 branch/remote 형식 오류");
  return v;
};
/** 원격 추적 가지에 없을 때 - Orbit 이 몰래 fetch 하지 않으니(네트워크·자격) 사람이 할 길을 함께(#242). */
const notOnRemote = (remote: string): string => `COMMIT_NOT_ON_REMOTE: 원격에 올라가지 않은 커밋일 수 있어요 - 원격에 올렸는데도 이 말이 나오면 터미널에서 \`git fetch ${remote}\` 한 뒤 다시 해 주세요`;
/**
 * 올리지 않은 커밋이 병합 커밋(부모 둘)이면 그 병합 범위(base=첫 부모, head=둘째 부모) - 화면이 「원격으로 push」가 있는 병합 화면으로 바로 잇는다(ORB-318 Z-09).
 * 커밋 id 만 담는다. 병합 커밋이 아니거나 못 읽으면 빈 칸(길을 지어내지 않는다).
 */
async function mergedRangeOf(path: string, commit: string, branch: string): Promise<{ mergedHead?: string; mergedBase?: string; mergedTarget?: string }> {
  const r = await tryGitAsync(path, ["rev-list", "--parents", "-n", "1", commit]);
  const p = r.status === 0 ? r.stdout.trim().split(" ") : [];
  return p.length === 3 && p.every((x) => /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(x)) ? { mergedBase: p[1], mergedHead: p[2], mergedTarget: branch } : {}; // 대상 가지도 - main 이 아닌 가지의 병합 기록은 그 가지로 열어야 찾는다(Codex r1)
}
export function approve(app: App, personId: string, projectId: string): void {
  if (!canApprove(app, personId, projectId)) throw new OrbitError("FORBIDDEN", "이 프로젝트의 배포 결정 권한이 없어요"); // GUARD:deploy-auth
}
export function repoPath(app: App, i: Pick<DeployIntent, "projectId" | "root">): string {
  const p = getProject(app, i.projectId);
  if (p.archived) fail("PROJECT_ARCHIVED");
  const r = p.repos.find(r => r.rootCommit === i.root); if (!r) fail("REPO_NOT_IN_PROJECT"); return r.path;
}
export async function gitSnapshot(app: App, i: Pick<DeployIntent, "projectId" | "root" | "branch" | "remote">): Promise<{ commit: string; tree: string }> {
  const path = repoPath(app, i);
  try {
    const commit = (await gitAsync(path, ["rev-parse", "--verify", "refs/heads/" + refPart(i.branch) + "^{commit}"])).trim();
    const tree = (await gitAsync(path, ["rev-parse", "--verify", commit + "^{tree}"])).trim();
    if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit) || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(tree)) fail("COMMIT_UNVERIFIED");
    const remote = await tryGitAsync(path, ["merge-base", "--is-ancestor", commit, "refs/remotes/" + refPart(i.remote) + "/" + i.branch]);
    if (remote.status !== 0) throw new OrbitError("HOLD", notOnRemote(i.remote), await mergedRangeOf(path, commit, i.branch));
    return { commit, tree };
  } catch (e) { if (e instanceof OrbitError) throw e; return fail("COMMIT_UNVERIFIED"); }
}
const COMMIT_ID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const commitChanged = (expected: string, current: string): OrbitError =>
  new OrbitError("HOLD", "COMMIT_CHANGED: 그 사이 배포 branch 의 commit 이 바뀌어서 멈췄어요. 지금 commit 을 다시 확인하고 카드를 받아 주세요", { expectedCommit: expected, currentCommit: current });
/**
 * 발급 요청의 기대 commit(#434) - 사람이 보고 있던 온전한 commit id. 배포 branch 가 아직 그 commit 인지 본다.
 * 없거나 모양이 틀리면 BAD_INPUT(fail-closed), 다르면 COMMIT_CHANGED. 원격에 있는지(COMMIT_NOT_ON_REMOTE)보다 먼저 본다 - 본 것이 낡았다는 것이 먼저.
 */
export async function assertExpectedCommit(app: App, projectId: string, input: Record<string, unknown>): Promise<string> {
  const expected = input.expectedCommit;
  if (typeof expected !== "string" || !COMMIT_ID.test(expected)) {
    throw new OrbitError("BAD_INPUT", "배포할 commit 을 확인하지 못했어요. 지금 commit 을 다시 확인하고 카드를 받아 주세요", { field: "expectedCommit" });
  }
  const path = repoPath(app, { projectId, root: text(input.root, "저장소") });
  const branch = refPart(input.branch); refPart(input.remote ?? "origin"); // 모양 거절(BAD_INPUT)이 COMMIT_CHANGED 보다 먼저
  let current: string;
  try { current = (await gitAsync(path, ["rev-parse", "--verify", "refs/heads/" + branch + "^{commit}"])).trim(); }
  catch { return fail("COMMIT_UNVERIFIED"); }
  if (current !== expected) throw commitChanged(expected, current);
  return expected;
}
export function finalGit(app: App, i: DeployIntent): void {
  const path = repoPath(app, i);
  const r = tryGit(path, ["rev-parse", "--verify", "refs/heads/" + i.branch + "^{commit}"]);
  if (r.status !== 0 || r.stdout.trim() !== i.commit) fail("STALE_COMMIT");
  const remote = tryGit(path, ["merge-base", "--is-ancestor", i.commit, "refs/remotes/" + i.remote + "/" + i.branch]);
  if (remote.status !== 0) fail(notOnRemote(i.remote)); // GUARD:deploy-remote-ref
}
export function intentOf(app: App, a: Approval): DeployIntent {
  const r = one<{ data: string }>(app.db, "SELECT data FROM deploy_intents WHERE id=?", String(a.payload.deploymentId));
  if (!r || hash(JSON.parse(r.data)) !== hash(a.payload)) fail("INTENT_CHANGED");
  return JSON.parse(r.data) as DeployIntent;
}
export function cardStale(app: App, a: Approval): string | null {
  try {
    const i = intentOf(app, a), t = getTarget(app, i.targetId);
    if (a.kind !== "deploy" || a.projectId !== i.projectId || t.projectId !== i.projectId || !t.enabled || !t.configHash) return "TARGET_UNAVAILABLE";
    if (approvalViewHash(a) !== a.viewHash) return "VIEW_CHANGED"; // GUARD:deploy-view
    if (targetHash(app, t) !== i.targetHash) return "SETTINGS_CHANGED"; // 예산 판은 묶지 않는다 - 배포는 두뇌 예산을 받지 않는다(ORB-235)
    const latest = one<{ id: string }>(app.db, "SELECT id FROM approvals WHERE card_id=? ORDER BY version DESC LIMIT 1", a.cardId);
    if (latest?.id !== a.id || !a.expiresAt || a.expiresAt <= app.now().toISOString()) return "CARD_EXPIRED"; // GUARD:deploy-fresh
    finalGit(app, i);
    return null;
  } catch (e) { return staleCode(e); }
}
/**
 * 낡음 확인 중 막힌 이유를 그대로 말한다(ORB-301 Z-37) - 배포 가지에 새 커밋(STALE_COMMIT)·묶인 내용이 바뀜(INTENT_CHANGED) 같은
 * 배포 자신의 HOLD 코드는 그 코드로, 그 밖(읽기 실패 등)은 확인하지 못함(DEPLOYMENT_UNVERIFIED). 어느 쪽이든 낡음이다(fail-closed).
 */
function staleCode(e: unknown): string {
  if (!(e instanceof OrbitError) || e.code !== "HOLD") return "DEPLOYMENT_UNVERIFIED";
  return /^([A-Z][A-Z_]{2,59})(?::|$)/.exec(e.message)?.[1] ?? "DEPLOYMENT_UNVERIFIED";
}
registerApprovalKind("deploy", {
  label: "Jenkins 배포 요청(한 번)", expireWhenStale: true, staleReason: cardStale,
  apply: (app, a) => {
    if (a.identityVerified !== true || a.channel !== "web") fail("WEB_IDENTITY_REQUIRED");
    const stale = cardStale(app, a); if (stale) fail(stale);
    return "배포 승인을 적용했어요. 배포 요청을 보내기 직전에 '모두 멈춤'인지 다시 확인해요."; // ORB-296 S14
  },
});
export function admission(app: App, projectId: string, runId?: string): void {
  const a = admit(app, { kind: "deploy", trigger: "human", projectId, agentId: null, runId });
  if (!a.ok) fail(a.code);
}
export function parameters(t: Target, input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new OrbitError("BAD_INPUT", "배포 파라미터 객체 필요");
  const v = input as Record<string, unknown>; only(v, Object.keys(t.parameters));
  const out: Record<string, string> = {};
  for (const [name, r] of Object.entries(t.parameters).sort(([a],[b]) => a.localeCompare(b))) {
    const x = r.kind === "fixed" ? r.value : v[name];
    if (r.kind === "fixed" && v[name] !== undefined && v[name] !== r.value) fail("FIXED_PARAMETER_CHANGED");
    if (typeof x !== "string" || /[\x00-\x1f]/.test(x) || x.length > 500 ||
      r.kind === "enum" && !r.values.includes(x) || r.kind === "string" && x.length > r.max ||
      r.kind === "integer" && (!/^-?\d+$/.test(x) || !Number.isSafeInteger(Number(x)) || Number(x) < r.min || Number(x) > r.max)) throw new OrbitError("BAD_INPUT", "배포 파라미터 값 오류");
    out[name] = x;
  } return out;
}
/** beforeWrite 는 카드를 쓰는 트랜잭션 맨 앞에서 부른다 - 거절되면 그 쓰기도 함께 사라진다(#434 쓰기 0건). */
export async function issueCard(app: App, t: Target, input: Record<string, unknown>, personId: string, beforeWrite?: () => void): Promise<Approval> {
  approve(app, personId, t.projectId); ensureDeploy(app); admission(app, t.projectId);
  only(input, ["root", "branch", "remote", "parameters", "reason", "evidence", "expectedCommit"]);
  if (!t.enabled || !t.configHash) fail("JOB_CONFIG_UNVERIFIED: 대상 확인을 먼저 해 주세요");
  const expected = await assertExpectedCommit(app, t.projectId, input);
  const base = { projectId: t.projectId, root: text(input.root, "저장소"), branch: refPart(input.branch), remote: refPart(input.remote ?? "origin") };
  const git = await gitSnapshot(app, base);
  if (git.commit !== expected) throw commitChanged(expected, git.commit);
  const repo = getProject(app, t.projectId).repos.find(r => r.rootCommit === base.root)!;
  let recorded: string;
  try { recorded = await readDeployEvidence(storeFor(await commonDirAsync(repo.path)), { rootCommit: repo.rootCommit, localName: repo.name, hostUrl: null }, git.tree); }
  catch { recorded = "Orbit 기록을 읽지 못했어요(미확인 자료, 승인 효력 없음)."; }
  let repositoryKeysUrl: string | null = null;
  try { const remoteUrl = await tryGitAsync(repo.path, ["remote", "get-url", base.remote]); if (remoteUrl.status === 0) repositoryKeysUrl = deployKeySettings(remoteUrl.stdout.trim()); }
  catch { /* An unavailable optional settings link is not a deployment failure. */ }
  const c = await credentials(app, t.id);
  const retained = retainedRuleTokenMatcher(t);
  if (someParameterValue(t.parameters, value => c.matchesToken(value) || looksLikeJenkinsToken(value) || retained(value))) {
    fail("SECRET_IN_CARD: 허용 파라미터 규칙에 토큰이 들어 있어요 - 규칙에서 빼 주세요");
  }
  const identity=pinnedTransportIdentity(app,t,t.transportIdentity);
  const extra = input.evidence === "검사·리뷰·머지 증거 미제공" ? undefined : input.evidence;
  const i: DeployIntent = { ...base, ...git, targetId: t.id, targetHash: targetHash(app, t), transportIdentity:identity, deploymentId: newId("dpl", app.now()),
    ...(repositoryKeysUrl ? { repositoryKeysUrl } : {}),
    parameters: parameters(t, input.parameters ?? {}), reason: text(input.reason, "이유", { max: 400 }), evidence: recorded + "\n추가 자료: " + text(extra ?? "없음", "증거(미검증 자료)", { max: 1200 }) };
  i.parameters.ORBIT_DEPLOYMENT_ID = i.deploymentId; i.parameters.ORBIT_COMMIT = i.commit;
  const mask = outputMasker(c.tokenValues); // GUARD:deploy-r1-public-username
  const hasSecretValue = (value: unknown): boolean => typeof value === "string" ? mask(value) !== value :
    value !== null && typeof value === "object" && Object.values(value).some(hasSecretValue); // GUARD:deploy-r1-value-only
  if (hasSecretValue(i) || Object.values(i.parameters).some(looksLikeJenkinsToken)) fail("SECRET_IN_CARD");
  // 위의 기록·자격 읽기를 기다리는 사이 branch 가 움직였을 수 있다 - 쓰기 직전에 한 번 더 보고, 여기부터 쓰기까지는 기다림이 없다.
  await assertExpectedCommit(app, t.projectId, input);
  return tx(app.db, () => {
    beforeWrite?.();
    if (targetHash(app, getTarget(app, t.id)) !== i.targetHash) fail("SETTINGS_CHANGED");
    assertTransportIdentity(app,t,identity);
    run(app.db, "INSERT INTO deploy_intents VALUES (?,?)", i.deploymentId, JSON.stringify(i));
    const body = [
      "프로젝트: " + getProject(app, i.projectId).name,
      "대상: " + t.name + " - " + t.endpoint + " · job " + t.job,
      "연결 방식: " + (TRANSPORT_LABEL[t.transport.kind] ?? t.transport.kind),
      "고정 커밋: " + i.commit, "고정 tree: " + i.tree,
      ...(t.configUnread ? ["\n주의: 이 Jenkins 계정은 job 설정(config.xml)을 읽을 권한(ExtendedRead)이 없어, job 정의가 바뀌었는지 확인하지 않고 보내요. 파라미터 이름(ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT)만 확인했어요."] : []), // GUARD:orb235-unread-card
      "\n보낼 파라미터 전문(비밀 없음):",
      ...Object.entries(i.parameters).map(([key, value]) => key + " = " + JSON.stringify(value)),
      "\n이유(자료): " + i.reason, "증거와 미확인 항목(미검증 자료): " + i.evidence,
      "\n기한 20분 · 적용된 카드로 한 번만 요청해요. 머지 승인과 배포 승인은 별개예요.", DEPLOY_GAPS,
    ].join("\n");
    return issueApproval(app, { kind: "deploy", subjectKey: i.deploymentId, projectId: t.projectId, title: t.name + ": Jenkins 배포 요청", body, payload: i, ttlSec: 1200, createdBy: "person:" + personId });
  });
}
