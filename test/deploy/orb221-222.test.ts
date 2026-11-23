// ORB-221 — 처음 연결하는 사람용 Jenkins 안내의 예시가 Orbit 의 job 확인을 통과하고, 빠진 조건은 한 번에 다 보인다.
// ORB-222 — 같은 프로젝트 같은 이름의 대상은 거절, 대상 끄기(archived)·다시 켜기, 진행 중 배포 잠금은 그대로.
// ORB-222 덧붙임 — 한 번도 쓰이지 않은 대상만 완전 삭제(금고 ref 도), 쓰인 대상은 끄기만.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import { createTarget, getTarget, targets } from "../../src/deploy/index.ts";
import { Jenkins, jobChecks } from "../../src/deploy/jenkins.ts";
import { deleteTarget, verifyTarget } from "../../src/deploy/operations.ts";
import { setSecret } from "../../src/deploy/credentials.ts";
import type { DeploymentConnection, Target } from "../../src/deploy/types.ts";
import { all, run } from "../../src/core/db.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { checkLines, checksOf, FREESTYLE_STEPS, JENKINSFILE_EXAMPLE } from "../../ui/src/lib/deploy-guide.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { TOKEN, world } from "./helpers.ts";

after(cleanup);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const PARAMS = "<hudson.model.ParametersDefinitionProperty><parameterDefinitions>" +
  ["ORBIT_DEPLOYMENT_ID", "ORBIT_COMMIT"].map((n) => `<hudson.model.StringParameterDefinition><name>${n}</name><defaultValue></defaultValue><trim>false</trim></hudson.model.StringParameterDefinition>`).join("") +
  "</parameterDefinitions></hudson.model.ParametersDefinitionProperty>";
/** 안내의 Jenkinsfile 을 job 에 직접 넣은 Pipeline 설정 — afterFirstRun 이면 Jenkins 가 첫 빌드 뒤 적는 파라미터 정의까지. */
const pipelineXml = (afterFirstRun: boolean) => `<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job">
  <properties>${afterFirstRun ? PARAMS : ""}</properties>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsFlowDefinition" plugin="workflow-cps"><script>${esc(JENKINSFILE_EXAMPLE)}</script><sandbox>true</sandbox></definition>
  <disabled>false</disabled>
</flow-definition>`;
/** 안내의 Freestyle 순서대로 만든 설정. */
const freestyleXml = `<?xml version='1.1' encoding='UTF-8'?>
<project>
  <properties>${PARAMS}</properties>
  <scm class="hudson.plugins.git.GitSCM" plugin="git"><userRemoteConfigs><hudson.plugins.git.UserRemoteConfig><url>https://git.example.com/team/app.git</url></hudson.plugins.git.UserRemoteConfig></userRemoteConfigs><branches><hudson.plugins.git.BranchSpec><name>\${ORBIT_COMMIT}</name></hudson.plugins.git.BranchSpec></branches></scm>
  <builders><hudson.tasks.Shell><command>./deploy.sh</command></hudson.tasks.Shell></builders>
  <publishers><hudson.tasks.ArtifactArchiver><artifacts>orbit-deploy.json</artifacts></hudson.tasks.ArtifactArchiver></publishers>
</project>`;

function jenkinsOf(xml: string, artifact: string | null = "orbit-deploy.json"): Jenkins {
  const connection: DeploymentConnection = { request: async () => ({ status: 200, body: xml }), close: async () => {} };
  const target = { id: "dpt-x", name: "x", projectId: "p", endpoint: "https://jenkins.example.com", job: "release", transport: { kind: "https" }, parameters: {}, artifact, version: 1, credentialRevision: 0, configHash: null, enabled: false } as Target;
  return new Jenkins(connection, target, "Basic x");
}

test("ORB-221 안내의 Pipeline 예시(첫 빌드 뒤 설정)는 Orbit job 확인을 통과한다 - 스크립트는 해석하지 않으니 권장 조건은 '못 봄'", async () => {
  const r = await jenkinsOf(pipelineXml(true)).inspect();
  assert.match(r.config.hash, /^sha256:/);
  assert.deepEqual(r.checks.map((c) => [c.id, c.status]), [["param:ORBIT_DEPLOYMENT_ID", "ok"], ["param:ORBIT_COMMIT", "ok"], ["git:ORBIT_COMMIT", "unknown"], ["artifact", "unknown"], ["repository-access", "unknown"]]);
  assert.equal((await jenkinsOf(pipelineXml(true)).config()).hash, r.config.hash, "config() 는 같은 지문");
});

test("ORB-221 안내의 Freestyle 순서로 만든 설정도 통과하고, 안내에 Branch Specifier·매개변수·보관 단계가 다 있다", async () => {
  const r = await jenkinsOf(freestyleXml).inspect();
  assert.deepEqual(r.checks.map(c => c.status), ["ok", "ok", "ok", "ok", "unknown"]);
  const steps = FREESTYLE_STEPS.join("\n");
  for (const must of ["ORBIT_DEPLOYMENT_ID", "ORBIT_COMMIT", "${ORBIT_COMMIT}", "Archive the artifacts"]) assert.ok(steps.includes(must), must);
});

test("ORB-221 첫 빌드 전 Pipeline 처럼 필수 조건이 여럿 빠지면 한 번에 다 보인다(오류 코드는 그대로)", async () => {
  await assert.rejects(jenkinsOf(pipelineXml(false)).inspect(), (e: unknown) => {
    assert.ok(e instanceof OrbitError);
    assert.equal(e.message, "RESERVED_PARAMETER_UNDECLARED");
    const checks = checksOf(e);
    assert.ok(checks, "detail.checks 가 없다");
    assert.deepEqual(checks!.filter((c) => c.required && c.status !== "ok").map((c) => c.id), ["param:ORBIT_DEPLOYMENT_ID", "param:ORBIT_COMMIT"]);
    const lines = checkLines(checks!);
    assert.equal(lines.filter((l) => l.tone === "bad").length, 2);
    assert.ok(lines.filter((l) => l.tone === "bad").every((l) => l.fix !== null && /매개변수/.test(l.fix)), "빠진 조건에 고치는 법이 없다");
    return true;
  });
});

test("ORB-221 권장 조건은 확인 실패로 만들지 않는다 - Git 이 ORBIT_COMMIT 을 안 쓰면 '빠짐' 경고, 저장소 Jenkinsfile 이면 '못 봄', artifact 칸이 비면 '쓰지 않음'", async () => {
  const noGit = freestyleXml.replace("${ORBIT_COMMIT}", "*/main");
  const r = await jenkinsOf(noGit, null).inspect();
  assert.deepEqual(r.checks.map((c) => c.status), ["ok", "ok", "missing", "off", "unknown"]);
  assert.deepEqual(checkLines(r.checks).map((l) => l.tone), ["ok", "ok", "warn", "muted", "warn"]);
  const scm = `<flow-definition><properties>${PARAMS}</properties><definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps"><scriptPath>Jenkinsfile</scriptPath></definition></flow-definition>`;
  assert.deepEqual(jobChecks(scm, { artifact: "orbit-deploy.json" }).map((c) => c.status), ["ok", "ok", "unknown", "unknown", "unknown"]);
  // Codex 1차 반례: 스크립트에 파라미터 선언만 있고 checkout 없음, 보관은 주석에만 — 거짓 "됨"을 내지 않는다.
  const fake = pipelineXml(true).replace(/<script>[\s\S]*<\/script>/, `<script>${esc("pipeline { agent any\n parameters { string(name: 'ORBIT_COMMIT') }\n stages { stage('x') { steps { sh 'echo $ORBIT_COMMIT' /* archiveArtifacts 'orbit-deploy.json' */ } } } }")}</script>`);
  assert.deepEqual(jobChecks(fake, { artifact: "orbit-deploy.json" }).slice(2).map((c) => c.status), ["unknown", "unknown", "unknown"]);
  // Freestyle: ORBIT_COMMIT 글자가 빌드 명령에만 있고 Branch Specifier 는 main → 빠짐. 다른 파일을 보관 → 빠짐, 글롭 → 못 봄.
  const echoOnly = freestyleXml.replace("${ORBIT_COMMIT}", "*/main").replace("./deploy.sh", "echo $ORBIT_COMMIT");
  assert.equal(jobChecks(echoOnly, { artifact: null })[2]!.status, "missing");
  assert.equal(jobChecks(freestyleXml.replace("<artifacts>orbit-deploy.json", "<artifacts>other.json"), { artifact: "orbit-deploy.json" })[3]!.status, "missing");
  assert.equal(jobChecks(freestyleXml.replace("<artifacts>orbit-deploy.json", "<artifacts>*.json"), { artifact: "orbit-deploy.json" })[3]!.status, "unknown");
  assert.equal(jobChecks(freestyleXml.replace("</artifacts>", "</artifacts><excludes>orbit-deploy.json</excludes>"), { artifact: "orbit-deploy.json" })[3]!.status, "unknown", "제외 규칙을 무시했다");
  assert.equal(jobChecks(freestyleXml.replace("</publishers>", "<!-- <hudson.tasks.ArtifactArchiver><artifacts>x.json</artifacts></hudson.tasks.ArtifactArchiver> --></publishers>"), { artifact: "x.json" })[3]!.status, "missing", "XML 주석 속 보관 단계");
  // 주석 안의 글자로 통과시키지 않는다.
  const commented = `<project><properties><!-- ${PARAMS} --></properties></project>`;
  assert.deepEqual(jobChecks(commented, { artifact: null }).slice(0, 2).map((c) => c.status), ["missing", "missing"]);
});

test("ORB-221 reject: 모양이 다른 detail 은 체크리스트로 지어내지 않는다", () => {
  assert.equal(checksOf({ detail: { checks: [{ id: "param:ORBIT_COMMIT", status: "fine", required: true }] } }), null);
  assert.equal(checksOf({ detail: { checks: [{ id: "other", status: "ok", required: true }] } }), null);
  assert.equal(checksOf({ detail: {} }), null);
  assert.equal(checksOf(null), null);
});

test("ORB-222 같은 프로젝트에 같은 이름(공백·대소문자 무시)의 대상은 두 번 만들 수 없다 - 다른 프로젝트는 된다", async () => {
  const app = memApp({ vault: createMemoryVault() });
  const owner = addPerson(app, { name: "owner" }, "test");
  const p = createProject(app, { name: "a" }, "test");
  const q = createProject(app, { name: "b" }, "test");
  const input = (projectId: string, name: string) => ({ name, projectId, endpoint: "https://jenkins.example.com", job: "release", transport: { kind: "https" }, parameters: {} });
  await createTarget(app, input(p.id, "e2e-jenkins"), owner.id);
  for (const name of ["e2e-jenkins", " E2E-Jenkins "]) {
    await assert.rejects(createTarget(app, input(p.id, name), owner.id), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT", name);
  }
  await createTarget(app, input(q.id, "e2e-jenkins"), owner.id);
  assert.equal(targets(app, p.id).length, 1);
  assert.equal(targets(app, q.id).length, 1);
});

test("ORB-222 웹: 저장 두 번은 둘째가 409, 이름 바꾸기도 같은 이름이면 409 - 끄기·다시 켜기, 꺼진 대상은 확인을 받지 않는다", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const body = { name: "e2e-jenkins", projectId: w.project.id, endpoint: "https://jenkins.example.com", job: "release", transport: { kind: "https" }, parameters: {}, artifact: null };
    const [one, two] = await Promise.all([api.post("/api/deploy/targets", body), api.post("/api/deploy/targets", body)]);
    assert.deepEqual([one.status, two.status].sort(), [200, 409], "저장을 두 번 눌러 대상이 둘 생겼다");
    assert.equal(targets(w.app, w.project.id).filter((t) => t.name === "e2e-jenkins").length, 1);
    const made = targets(w.app, w.project.id).find((t) => t.name === "e2e-jenkins")!;
    const rename = await api.patch(`/api/deploy/targets/${made.id}`, { ...body, name: "TEST jenkins", version: made.version });
    assert.equal(rename.status, 409, "다른 대상(test Jenkins)과 같은 이름으로 바꿨다");
    const same = await api.patch(`/api/deploy/targets/${made.id}`, { ...body, job: "release2", version: made.version });
    assert.equal(same.status, 200, "이름을 그대로 두고 고치는 것은 된다");
    // 끄기
    const cur = getTarget(w.app, made.id);
    const off = await api.patch(`/api/deploy/targets/${made.id}`, { version: cur.version, archived: true });
    assert.equal(off.status, 200);
    const archived = getTarget(w.app, made.id);
    assert.equal(archived.archived, true);
    assert.equal(archived.enabled, false);
    const verify = await api.post(`/api/deploy/targets/${made.id}/verify`, { version: archived.version });
    assert.equal(verify.status, 409);
    assert.match(String((verify.json as { error: { message: string } }).error.message), /TARGET_ARCHIVED/);
    // 꺼진 대상 이름도 다시 쓸 수 없다(지우지 않는다 — 다시 켜서 쓴다).
    assert.equal((await api.post("/api/deploy/targets", body)).status, 409);
    const on = await api.patch(`/api/deploy/targets/${made.id}`, { version: archived.version, archived: false });
    assert.equal(on.status, 200);
    assert.equal(getTarget(w.app, made.id).archived, undefined, "켠 대상에 archived 칸이 남았다(옛 대상 정체 해시가 바뀐다)");
    assert.equal(getTarget(w.app, made.id).enabled, false, "다시 켜도 대상 확인 전에는 쓸 수 없다");
    // 다른 사람(owner 아님)은 끌 수 없다.
    const viewer = addPerson(w.app, { name: "viewer", role: "viewer" }, "test");
    const other = client(ws, await login(w.app, ws, viewer.id));
    assert.equal((await other.patch(`/api/deploy/targets/${made.id}`, { version: getTarget(w.app, made.id).version, archived: true })).status, 403);
  } finally { await w.close(); }
});

test("ORB-222 reject: 진행 중이거나 결과를 모르는 배포가 있는 대상은 끌 수 없다(잠금 그대로)", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    run(w.app.db, "INSERT INTO deployments (id, approval_id, card_id, version, target_id, unresolved, data) VALUES ('dep-x', 'apr-x', 'card-x', 1, ?, 1, '{}')", w.target.id);
    const t = getTarget(w.app, w.target.id);
    const r = await api.patch(`/api/deploy/targets/${t.id}`, { version: t.version, archived: true });
    assert.equal(r.status, 409);
    assert.match(String((r.json as { error: { message: string } }).error.message), /TARGET_SETTINGS_LOCKED/);
    assert.equal(getTarget(w.app, t.id).archived, undefined);
  } finally { await w.close(); }
});

test("ORB-221 대상 확인 응답에 조건 목록이 붙는다", async () => {
  const w = await world();
  try {
    const t = getTarget(w.app, w.target.id);
    const r = await verifyTarget(w.app, t.id, t.version, w.owner.id, w.transport);
    assert.deepEqual(r.checks.slice(0, 2).map((c) => c.status), ["ok", "ok"]);
  } finally { await w.close(); }
});

const errMessage = (r: { json: unknown }) => String((r.json as { error: { message: string } }).error.message);

test("ORB-222 한 번도 쓰이지 않은 대상은 금고까지 지운다 - 감사에는 대상과 프로젝트 ID를 남긴다", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const t = getTarget(w.app, w.target.id);
    assert.equal(await w.app.vault.get(`deploy/${t.id}/token`), TOKEN, "시험 준비: 시크릿 저장소에 토큰이 있어야 한다");
    const listed = await api.get(`/api/deploy/targets?projectId=${w.project.id}`);
    assert.equal((listed.json as { targets: { id: string; used: boolean }[] }).targets.find((x) => x.id === t.id)?.used, false);
    const r = await api.del(`/api/deploy/targets/${t.id}?version=${t.version}`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.throws(() => getTarget(w.app, t.id), (e: unknown) => e instanceof OrbitError && e.code === "NOT_FOUND");
    assert.equal(await w.app.vault.get(`deploy/${t.id}/token`), null, "시크릿 저장소에 토큰이 남았다");
    assert.equal(await w.app.vault.get(`deploy/${t.id}/username`), null, "시크릿 저장소에 사용자 이름이 남았다");
    const rows = all<{ actor: string; detail: string }>(w.app.db, "SELECT actor, detail FROM audit WHERE action='deploy.target.delete' AND subject=?", t.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.actor, "person:" + w.owner.id);
    assert.deepEqual(JSON.parse(rows[0]!.detail), { projectId: t.projectId });
    const dump = JSON.stringify(all(w.app.db, "SELECT * FROM audit"));
    assert.ok(!dump.includes(TOKEN) && !dump.includes("jenkins-user"), "감사에 비밀 값이 들어갔다");
    // 지운 대상의 이름은 다시 쓸 수 있다.
    const again = await api.post("/api/deploy/targets", { name: t.name, projectId: w.project.id, endpoint: "https://jenkins.example.com", job: "release", transport: { kind: "https" }, parameters: {}, artifact: null });
    assert.equal(again.status, 200);
  } finally { await w.close(); }
});

test("ORB-222 reject: 배포 카드를 받은 대상·배포 기록이 있는 대상은 지우지 않는다(끄기만) - 시크릿 저장소도 그대로", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    await w.card(); // 카드만 받고 답하지 않음 — 이것도 이력이다
    let t = getTarget(w.app, w.target.id);
    const r = await api.del(`/api/deploy/targets/${t.id}?version=${t.version}`);
    assert.equal(r.status, 409);
    assert.match(errMessage(r), /TARGET_USED/);
    assert.equal(getTarget(w.app, t.id).id, t.id);
    assert.equal(await w.app.vault.get(`deploy/${t.id}/token`), TOKEN, "거절했는데 시크릿 저장소 토큰을 지웠다");
    const listed = await api.get(`/api/deploy/targets?projectId=${w.project.id}`);
    assert.equal((listed.json as { targets: { id: string; used: boolean }[] }).targets.find((x) => x.id === t.id)?.used, true);
    // 끝난 배포 기록만 있는 대상(카드 원장 없이)도, 진행 중 배포가 있는 대상도 거절.
    const other = await createTarget(w.app, { name: "other", projectId: w.project.id, endpoint: "https://jenkins.example.com", job: "release", transport: { kind: "https" }, parameters: {} }, w.owner.id);
    for (const unresolved of [0, 1]) {
      run(w.app.db, "DELETE FROM deployments WHERE target_id=?", other.id);
      run(w.app.db, "INSERT INTO deployments (id, approval_id, card_id, version, target_id, unresolved, data) VALUES (?, ?, 'card-y', ?, ?, ?, '{}')", "dep-y" + unresolved, "apr-y" + unresolved, 1 + unresolved, other.id, unresolved);
      t = getTarget(w.app, other.id);
      const x = await api.del(`/api/deploy/targets/${t.id}?version=${t.version}`);
      assert.equal(x.status, 409, "unresolved=" + unresolved);
      assert.match(errMessage(x), /TARGET_USED/);
    }
    assert.equal(getTarget(w.app, other.id).id, other.id);
  } finally { await w.close(); }
});

test("ORB-222 reject: 지우기는 전체 owner 만, 본 판(version)이 다르거나 없으면 거절, 시크릿 저장소를 못 쓰면 대상은 그대로", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const t = getTarget(w.app, w.target.id);
    // 이 프로젝트의 승인자(바꾸기 권한은 있지만 전체 owner 아님)도 못 지운다.
    const approver = addPerson(w.app, { name: "approver", role: "approver" }, "test");
    setMember(w.app, w.project.id, approver.id, "approver", "test");
    const other = client(ws, await login(w.app, ws, approver.id));
    const denied = await other.del(`/api/deploy/targets/${t.id}?version=${t.version}`);
    assert.equal(denied.status, 403);
    assert.match(errMessage(denied), /전체 owner/);
    assert.equal(await w.app.vault.get(`deploy/${t.id}/token`), TOKEN, "권한 없는 요청이 시크릿 저장소를 지웠다");
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const stale = await api.del(`/api/deploy/targets/${t.id}?version=${t.version - 1}`);
    assert.equal(stale.status, 409);
    assert.match(errMessage(stale), /SETTINGS_CHANGED/);
    assert.equal((await api.del(`/api/deploy/targets/${t.id}`)).status, 400);
  } finally { await w.close(); }
});

test("ORB-222 reject: 시크릿 저장소 정리가 중간에 실패하면 대상은 '지우는 중'으로 남아 쓸 수 없고, 다시 지우면 이어서 끝난다", async () => {
  const w = await world();
  try {
    const ws = await serve(w.app);
    const api = client(ws, await login(w.app, ws, w.owner.id));
    const t = getTarget(w.app, w.target.id);
    const vault = w.app.vault;
    // 사용자 이름은 지워지고 토큰에서 실패 — 부분 실패.
    w.app.vault = { ...vault, delete: async (ref: string) => { if (ref.endsWith("/token")) throw new Error("locked"); await vault.delete(ref); } };
    const down = await api.del(`/api/deploy/targets/${t.id}?version=${t.version}`);
    assert.equal(down.status, 409);
    assert.match(errMessage(down), /VAULT_UNAVAILABLE/);
    w.app.vault = vault;
    const half = getTarget(w.app, t.id);
    assert.equal(half.deleting, true);
    assert.equal(half.enabled, false, "지우는 중인 대상이 켜져 있다");
    // 지우는 중에는 확인·설정 변경·금고 넣기·카드 모두 거절.
    await assert.rejects(verifyTarget(w.app, t.id, half.version, w.owner.id, w.transport), /TARGET_DELETING/);
    await assert.rejects(setSecret(w.app, t.id, "username", "again", w.owner.id), /TARGET_DELETING/);
    assert.equal(await vault.get(`deploy/${t.id}/username`), null, "지우는 중에 시크릿 저장소에 값을 넣었다");
    const patch = await api.patch(`/api/deploy/targets/${t.id}`, { version: half.version, archived: true });
    assert.match(errMessage(patch), /TARGET_DELETING/);
    await assert.rejects(w.card(), /JOB_CONFIG_UNVERIFIED|CREDENTIALS_MISSING/);
    const listed = await api.get(`/api/deploy/targets?projectId=${w.project.id}`);
    assert.equal((listed.json as { targets: { id: string; deleting?: boolean; used: boolean }[] }).targets.find((x) => x.id === t.id)?.deleting, true);
    // 다시 지우기 — 이어서 끝난다.
    const again = await api.del(`/api/deploy/targets/${t.id}?version=${half.version}`);
    assert.equal(again.status, 200, JSON.stringify(again.json));
    assert.throws(() => getTarget(w.app, t.id), /배포 대상 없음/);
    assert.equal(await vault.get(`deploy/${t.id}/token`), null);
    assert.equal(all(w.app.db, "SELECT 1 FROM audit WHERE action='deploy.target.delete' AND subject=?", t.id).length, 1);
  } finally { await w.close(); }
});

test("ORB-222 reject: 시크릿 저장소를 지우는 사이 들어온 카드 발급·시크릿 저장소 넣기는 거절되고, 삭제는 끝난다(자격만 사라지고 대상이 남지 않는다)", async () => {
  const w = await world();
  try {
    const t = getTarget(w.app, w.target.id);
    const vault = w.app.vault;
    let release!: () => void; const paused = new Promise<void>((r) => { release = r; });
    let entered!: () => void; const inVault = new Promise<void>((r) => { entered = r; });
    w.app.vault = { ...vault, delete: async (ref: string) => { if (ref.endsWith("/username")) { entered(); await paused; } await vault.delete(ref); } };
    const deleting = deleteTarget(w.app, t.id, t.version, w.owner.id);
    await inVault;
    const card = w.card().then(() => "issued", (e: unknown) => String((e as Error).message));
    const put = setSecret(w.app, t.id, "token", "new-token-value", w.owner.id).then(() => "set", (e: unknown) => String((e as Error).message));
    const cardResult = await card; // 금고가 멈춘 동안 카드 발급은 끝까지 간다 — 그리고 거절돼야 한다
    release();
    assert.deepEqual(await deleting, { ok: true });
    assert.match(cardResult, /JOB_CONFIG_UNVERIFIED|SETTINGS_CHANGED/, "지우는 중인 대상으로 카드가 나갔다: " + cardResult);
    assert.match(await put, /배포 대상 없음|TARGET_DELETING/);
    w.app.vault = vault;
    assert.throws(() => getTarget(w.app, t.id), /배포 대상 없음/);
    assert.equal(await vault.get(`deploy/${t.id}/token`), null, "삭제 도중 넣은 토큰이 시크릿 저장소에 홀로 남았다");
    assert.equal(all(w.app.db, "SELECT 1 FROM deploy_intents").length, 0);
  } finally { await w.close(); }
});

test("ORB-222 reject: 시크릿 저장소 넣기가 먼저 시작돼 멈춘 사이 들어온 삭제는 그 뒤로 줄을 선다 - 넣은 값이 시크릿 저장소에 홀로 남지 않는다", async () => {
  const w = await world();
  try {
    const t = getTarget(w.app, w.target.id);
    const vault = w.app.vault;
    let release!: () => void; const paused = new Promise<void>((r) => { release = r; });
    let entered!: () => void; const inVault = new Promise<void>((r) => { entered = r; });
    w.app.vault = { ...vault, set: async (ref: string, value: string) => { entered(); await paused; await vault.set(ref, value); } };
    const put = setSecret(w.app, t.id, "token", "new-token-value", w.owner.id);
    await inVault;
    const deleting = deleteTarget(w.app, t.id, t.version, w.owner.id).then(() => "deleted", (e: unknown) => String((e as Error).message));
    release();
    await put;
    // 넣기가 판을 올렸으니 예전 판으로 낸 삭제는 거절 — 대상과 새 토큰이 함께 남는다(따로 놀지 않는다).
    assert.match(await deleting, /SETTINGS_CHANGED/);
    w.app.vault = vault;
    assert.equal(getTarget(w.app, t.id).deleting, undefined);
    assert.equal(await vault.get(`deploy/${t.id}/token`), "new-token-value");
  } finally { await w.close(); }
});
