// 금고 방식(auth token) Jira 의 빠진 인증 안내가 환경변수·데몬 셸을 가리키지 않는지 본다(ORB-122, UAT38 B2).
// 막는 동작(요청 0)은 그대로이고, 환경변수 방식의 글은 바뀌지 않아야 한다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createMemoryVault } from "../../src/vault/index.ts";
import { secretRef, setTrackerSecret } from "../../src/tracker/secrets.ts";
import { addTracker, probeJiraTracker, syncTracker } from "../../src/tracker/tracker.ts";
import { cleanupAll } from "../runner/helpers.ts";
import { type Mock, gitlabMock, project, trackerApp } from "./helpers.ts";

const EMAIL = "fake-vault-user@example.test";
const TOKEN = "fakeVaultJiraCredential1234567890";
const mocks: Mock[] = [];
const apps: ReturnType<typeof trackerApp>[] = [];
after(async () => {
  for (const m of mocks) await m.close();
  for (const a of apps) a.db.close();
  cleanupAll();
});
async function fixture(o: { auth: "token" | "env"; email?: string; token?: string; env?: NodeJS.ProcessEnv }) {
  const m = await gitlabMock(() => ({ status: 200, body: { accountId: "fake", active: true } }));
  mocks.push(m);
  const a = trackerApp({ env: o.env ?? {} });
  apps.push(a);
  a.vault = createMemoryVault();
  const t = addTracker(a, { projectId: project(a, `Jira 시크릿 저장소 안내 ${apps.length}`), kind: "jira", baseUrl: m.base, projectKey: "EX",
    ...(o.auth === "token" ? { auth: "token" } : { emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" }) }, "test");
  if (o.email !== undefined) await setTrackerSecret(a, t.id, "email", o.email, "test");
  if (o.token !== undefined) await setTrackerSecret(a, t.id, "token", o.token, "test");
  return { a, t, m };
}
async function messages(f: Awaited<ReturnType<typeof fixture>>): Promise<string[]> {
  const p = await probeJiraTracker(f.a, f.t.id, "test");
  assert.equal(p.ok, false, "빠진 인증으로 연결 확인이 성공했다");
  assert.equal(p.code, "NO_AUTH");
  const r = await syncTracker(f.a, f.t.id, "test");
  assert.equal(r.status, "failed", r.message);
  assert.equal(f.m.seen.length, 0, "빠진 인증인데 Jira 로 요청이 나갔다");
  return [p.message, r.message];
}

for (const [name, given, field] of [
  ["이메일 없음", { token: TOKEN }, "email"],
  ["API 토큰 없음", { email: EMAIL }, "token"],
] as const) test(`시크릿 저장소 방식 Jira ${name}: 시크릿 저장소와 넣는 명령을 안내하고 환경변수·데몬 셸을 말하지 않는다`, async () => {
  const f = await fixture({ auth: "token", ...given });
  for (const message of await messages(f)) {
    assert.doesNotMatch(message, /환경변수|데몬|셸/, message);
    assert.match(message, /시크릿 저장소/, message);
    assert.ok(message.includes(`orbit tracker secret set ${f.t.id} --field ${field}`), message);
  }
});

test("시크릿 저장소 방식 Jira 형식 오류: 환경변수 값이라고 하지 않는다", async () => {
  // 넣을 때 형식 검사가 막으므로, 금고에 이미 든 나쁜 값(옛 판·바깥에서 바뀜)을 바로 쓴다.
  const f = await fixture({ auth: "token", email: EMAIL, token: TOKEN });
  await f.a.vault.set(secretRef(f.t.id, "email"), "not-an-email");
  for (const message of await messages(f)) {
    assert.doesNotMatch(message, /환경변수|데몬|셸/, message);
    assert.match(message, /형식/, message);
  }
});

test("환경변수 방식 Jira 는 기존 안내 그대로 - 빈 이름이면 환경변수·데몬 셸을 가리킨다", async () => {
  for (const env of [{ ORBIT_JIRA_TOKEN: TOKEN }, { ORBIT_JIRA_EMAIL: EMAIL }]) {
    const f = await fixture({ auth: "env", env });
    for (const message of await messages(f)) assert.match(message, /환경변수가 비어 있어요 - 데몬을 띄운 셸에 넣어 주세요/, message);
  }
  const f = await fixture({ auth: "env", env: { ORBIT_JIRA_EMAIL: "not-an-email", ORBIT_JIRA_TOKEN: TOKEN } });
  for (const message of await messages(f)) assert.match(message, /환경변수 값의 형식/, message);
});
