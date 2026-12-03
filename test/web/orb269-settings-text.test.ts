// ORB-269 - 설정 화면 글: 감사 기록은 영어 동작 코드 대신 한국어 이름표(코드는 작은 보조), 트래커 연결 확인은 원인별 해요체 + 줄에 남는 결과,
// 창구 시험 발송은 배송 기록에 '시험' 줄, 상한 칸 이름표·토큰 없음 뜻은 보이는 글, 평문 http 체크는 켜는 순간 경고.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test, { after, before } from "node:test";
import { createMemoryVault } from "../../src/vault/index.ts";
import { setTrackerSecret } from "../../src/tracker/secrets.ts";
import { addTracker, getTracker, githubProbeOf, probeGithubTracker } from "../../src/tracker/tracker.ts";
import { AUDIT_ACTION, auditActionText, auditSubjectName } from "../../ui/src/lib/audit-text.ts";
import { type Mock, gitlabMock, project, trackerApp } from "../tracker/helpers.ts";
import { cleanupAll } from "../runner/helpers.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const TOKEN = "fake-probe-credential-abcdefghijklmnopqrstuvwxyz";

/** 서버 소스의 audit(…) 동작 이름을 모두 모은다 - 글자 그대로·삼항 양쪽·`budget.${level}`(soft·hard). */
function serverActions(): Set<string> {
  const out = new Set<string>();
  const walk = (dir: URL): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const u = new URL(e.name + (e.isDirectory() ? "/" : ""), dir);
      if (e.isDirectory()) walk(u);
      else if (e.name.endsWith(".ts")) {
        const src = readFileSync(u, "utf8").replaceAll("\r\n", "\n");
        for (const m of src.matchAll(/\baudit\(\s*[^,]+,\s*[^,]+,\s*([^,]+?),\s*[^,]/g)) {
          const arg = m[1]!;
          for (const q of arg.matchAll(/["'`]([a-z][a-z0-9_.-]*(?:\$\{level\})?)["'`]/g)) {
            const name = q[1]!;
            if (name.includes("${level}")) { out.add("budget.soft"); out.add("budget.hard"); } else out.add(name);
          }
        }
      }
    }
  };
  walk(new URL("../../src/", import.meta.url));
  out.delete("system");
  return out;
}

test("ORB-269 감사 동작 표: 서버가 남기는 동작 이름이 표에 다 있고, 화면 글에 영어 코드가 없다 · 상속 이름도 글", () => {
  const actions = serverActions();
  assert.ok(actions.size > 150, `동작을 너무 적게 찾았다(${actions.size}) - 훑기 정규식이 깨졌다`);
  const missing = [...actions].filter((a) => !Object.hasOwn(AUDIT_ACTION, a));
  assert.deepEqual(missing, [], "표에 없는 동작");
  for (const [code, text] of Object.entries(AUDIT_ACTION)) {
    assert.doesNotMatch(text, /^[a-z][a-z0-9_.-]*$/, `${code} → ${text}`);
    assert.doesNotMatch(text, /\b(create|update|remove|delete|secret|clear)\b/, `${code} 글에 영어 낱말`);
  }
  assert.equal(auditActionText("tracker.secret.clear"), "트래커 토큰 지움");
  assert.equal(auditActionText("tracker.새것"), "트래커 기록", "표에 없는 새 동작도 영역 이름으로");
  assert.equal(auditActionText("zzz.unknown"), "기타 기록");
  for (const n of ["__proto__", "constructor", "toString", "__proto__.x"]) assert.equal(typeof auditActionText(n), "string", n);
  assert.equal(auditSubjectName(null, { name: " 사내 수신기 " }), "사내 수신기");
  assert.equal(auditSubjectName("dev-lead", { name: "x" }), "dev-lead");
  assert.equal(auditSubjectName(null, { projectId: "prj-1" }), null);
});

test("ORB-269 감사 기록 화면: 본문은 이름표·대상 이름, 원래 코드는 작은 보조 표지 · 「열기」 뒤 돌아오면 같은 자리", () => {
  const s = ui("pages/settings.tsx");
  // ORB-511 R18: 감사 제목은 이름표·대상을 변수로 모아 줄바꿈하고, 줄인 대상 이름에는 전체 글 title
  assert.match(s, /const subject = name\(e\);\s*const action = auditActionText\(e\.action\);[\s\S]*<span className="text-sm \[overflow-wrap:anywhere\]">\{action\}<\/span>/);
  assert.match(s, /\{subject && <span [^>]*title=\{subject\}>\{subject\}<\/span>\}/);
  assert.match(s, /badges=\{<CodeHint code=\{e\.action\} \/>\}/);
  assert.doesNotMatch(s, /bg-secondary px-1\.5 py-0\.5 font-mono text-\[12px\] text-secondary-foreground">\{e\.action\}/, "영어 코드 칩이 본문으로 남았다");
  assert.match(s, /const href = subjectHref\(e\.subject\);[\s\S]*onClick=\{\(\) => \{ savedAuditView = \{ kind, limit: auditLimit \}; rememberScroll\(\); \}\}\n\s+href=\{href\}/);
  assert.match(s, /requestAnimationFrame\(\(\) => window\.scrollTo\(\{ top: y \}\)\)/);
  assert.match(s, /savedScroll = Math\.round\(window\.scrollY\);/);
  assert.doesNotMatch(s, /sessionStorage|localStorage/, "화면 저장소 규칙(ui-bundle) 밖");
});

// ── 트래커 연결 확인(GitHub) - 진짜 함수를 127.0.0.1 가짜 GitHub 에 ─────────────────────────────

const nativeFetch = globalThis.fetch;
let githubBase = "";
const mocks: Mock[] = [];
const apps: ReturnType<typeof trackerApp>[] = [];
before(() => {
  globalThis.fetch = (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.github.com/") && githubBase) return nativeFetch(url.replace("https://api.github.com", githubBase), init);
    assert.ok(url.startsWith("http://127.0.0.1:"), "실제 호스트 요청 금지");
    return nativeFetch(input, init);
  };
});
after(async () => { globalThis.fetch = nativeFetch; for (const m of mocks) await m.close(); for (const a of apps) a.db.close(); cleanupAll(); });

test("ORB-269 GitHub 연결 확인: 401 → 토큰 거절 + 「바꾸기」, 404 → 저장소 못 찾음, 성공 → 읽기만 · 결과가 줄(lastGithubProbe)에 남고 토큰은 어디에도 없다", async () => {
  let status = 401;
  const m = await gitlabMock(() => (status === 200 ? { status: 200, body: { id: 1, full_name: "o/n" } } : { status, body: { message: TOKEN } }));
  mocks.push(m); githubBase = m.base;
  const app = trackerApp(); apps.push(app); app.vault = createMemoryVault();
  const t = addTracker(app, { projectId: project(app), kind: "github", auth: "token", repo: "o/n" }, "test");
  // 금고가 비었으면 요청 없이 「넣기」
  const none = await probeGithubTracker(app, t.id, "test");
  assert.equal(none.cause, "no-secret");
  assert.match(none.message, /「넣기」/);
  assert.equal(m.seen.length, 0);
  await setTrackerSecret(app, t.id, "token", TOKEN, "test");
  const bad = await probeGithubTracker(app, t.id, "test");
  assert.deepEqual([bad.ok, bad.cause], [false, "token-rejected"]);
  assert.match(bad.message, /토큰을 받아들이지 않았어요\(HTTP 401\) - 트래커 줄의 토큰 칸에서 새 토큰을 넣어 주세요/);
  assert.doesNotMatch(bad.message, /「바꾸기」/, "토큰을 지우면 없는 버튼을 가리킨다(ORB-292 S68)");
  assert.deepEqual(getTracker(app, t.id).lastGithubProbe, bad, "마지막 결과가 줄에 남지 않았다");
  status = 404;
  const lost = await probeGithubTracker(app, t.id, "test");
  assert.equal(lost.cause, "not-found");
  assert.match(lost.message, /저장소 o\/n 를 찾지 못했어요/);
  status = 200;
  const ok = await probeGithubTracker(app, t.id, "test");
  assert.deepEqual([ok.ok, ok.cause], [true, "ok"]);
  assert.match(ok.message, /^읽기만 했어요 - /);
  assert.equal(getTracker(app, t.id).lastGithubProbe?.ok, true);
  for (const p of [none, bad, lost, ok]) {
    assert.doesNotMatch(p.message, /다$|하세요|했다/, "해요체가 아니다");
    assert.equal(JSON.stringify(p).includes(TOKEN), false, "서버가 돌려준 글(토큰)이 결과에 섞였다");
  }
  const db = JSON.stringify(app.db.prepare("SELECT * FROM tracker_probes").all()) + JSON.stringify(app.db.prepare("SELECT * FROM audit").all());
  assert.equal(db.includes(TOKEN), false);
});

test("ORB-269 연결 확인 문장 고르기(순수): 403·5xx·네트워크·gh 없음·gh 실패·환경변수 빔·시크릿 저장소 못 읽음", () => {
  const at = "2026-11-15T00:00:00.000Z";
  const yes = { ok: true } as const;
  assert.equal(githubProbeOf("o/n", "token", yes, { ok: false, status: 403 }, at).cause, "token-rejected");
  assert.equal(githubProbeOf("o/n", "token", yes, { ok: false, status: 502 }, at).cause, "refused");
  assert.equal(githubProbeOf("o/n", "token", yes, { ok: false }, at).cause, "network");
  assert.equal(githubProbeOf("o/n", "gh", yes, { ok: false, status: "unavailable", code: "NO_GH" }, at).cause, "gh-missing");
  assert.equal(githubProbeOf("o/n", "gh", yes, { ok: false, status: "failed", code: "GH_FAILED" }, at).cause, "gh-failed");
  assert.equal(githubProbeOf("o/n", "token", { ok: false, code: "ENV_EMPTY", message: "x" }, null, at).cause, "env-empty");
  assert.equal(githubProbeOf("o/n", "token", { ok: false, code: "VAULT_READ", message: "x" }, null, at).cause, "vault");
});

test("ORB-269 같은 트래커를 또 붙이면 해요체 + 원본 키 없이", () => {
  const app = trackerApp(); apps.push(app);
  const p = project(app);
  addTracker(app, { projectId: p, kind: "github", auth: "gh", repo: "o/n" }, "test");
  assert.throws(() => addTracker(app, { projectId: p, kind: "github", auth: "gh", repo: "o/n" }, "test"), (e: Error) => {
    assert.match(e.message, /^이 프로젝트에는 같은 GitHub 트래커가 이미 붙어 있어요/);
    assert.doesNotMatch(e.message, /github:|o\/n/);
    return true;
  });
});

test("ORB-269 트래커 화면: GitHub 줄에 마지막 연결 확인 결과(기호·시각) · 평문 http 체크를 켜면 바로 경고", () => {
  const t = ui("pages/trackers.tsx");
  assert.match(t, /t\.kind === "github" && \([\s\S]{0,300}t\.lastGithubProbe\.ok \? "✓ " : "✕ "[\s\S]{0,120}t\.lastGithubProbe\.message/);
  assert.match(t, /warnWhenChecked: "⚠ 켰어요 - 이 PC 밖 http 주소면 토큰과 이슈 내용이 암호화 없이 나가요\."/);
  const f = ui("components/spec-form.tsx");
  assert.match(f, /\{f\.hint && <span className="block text-xs text-muted-foreground">\{f\.hint\}<\/span>\}/, "체크박스 설명이 화면에 없다");
  assert.match(f, /\{f\.warnWhenChecked && vals\[f\.name\] === true && \(\n\s+<span role="alert"/);
});

test("ORB-269 알림 채널: 시험 발송이 배송 기록에 '시험' 줄 · 상한 칸에 보이는 이름표 · 토큰 없음 뜻은 글로", () => {
  const c = ui("pages/channels.tsx");
  assert.match(c, /function DeliveryLog\(\{ ch \}: \{ ch: ChannelView \}\)/);
  assert.match(c, /if \(deliveries\.length === 0 && queued\.length === 0 && test === null\) return <EmptyState/);
  assert.match(c, /<Tone tone="info">시험<\/Tone>/);
  assert.match(c, /<Field label="하루 알림 상한\(긴급 제외\)" htmlFor=\{`cap-\$\{ch\.id\}`\}/); // ORB-432 F12: 기준서 50번
  assert.doesNotMatch(c, /aria-label="하루 (비긴급|알림) 상한/, "이름표가 aria-label 에만");
  assert.match(c, /!ch\.secretPresent && <span className="w-full text-xs text-bad">데몬 환경에 이 이름의 값이 없어요 - 지금 보내면 실패해요/);
  assert.match(c, /warnWhenChecked: "⚠ 켰어요/);
});
