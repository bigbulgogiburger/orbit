import { settingsFrame } from "../helpers/settings-frame.ts";
import { fieldParts } from "../helpers/field-parts.ts";
// ORB-195 두뇌 화면 시험 - 응답 읽기는 lib/brains.ts 를 직접 부르고, 화면은 진짜 소스를 esbuild 로 바꿔 vm 에서 돌려 그린 트리·보낸 요청을 읽는다.
// 키 값은 전부 가짜다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import * as confirmLib from "../../ui/src/lib/confirm.ts";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as brains from "../../ui/src/lib/brains.ts";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as format from "../../ui/src/lib/format.ts";
import { permissions, permitMock } from "../helpers/permit-mock.ts";
import type { Brain, BrainProbe } from "../../ui/src/lib/types.ts";
import { parseProfile } from "../../src/brains/registry.ts";
import { orbitConfig } from "../../src/brains/orbit.ts";
import { one, run } from "../../src/core/db.ts";
import { addPerson } from "../../src/org/projects.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const FAKE_KEY = "fake-key-for-test-0000";
const uiDir = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const ui = (p: string) => readFileSync(join(uiDir, p), "utf8").replaceAll("\r\n", "\n");

const brain = (over: Partial<Brain> & Record<string, unknown> = {}): Brain => ({ name: "b", kind: "claude-code", label: "", model: null, permission: "read-only", timeoutSec: 900, ...over }) as Brain;
const probe = (over: Partial<BrainProbe> = {}): BrainProbe => ({ status: "pass", checks: [], version: null, at: "", ...over });
const KIND = { kind: "claude-code", label: "Claude Code", authModes: ["cli-login", "vault-key", "env"], keyEnv: "ANTHROPIC_API_KEY", models: ["opus"] };
const VAULT_OK = { ok: true };
const catalogOf = (raw: unknown) => brains.readBrainKinds(raw);
const firstKind = (raw: Record<string, unknown> = KIND) => catalogOf({ kinds: [raw], vault: VAULT_OK }).kinds[0]!;

test("ORB-195-UI FIX1 API env selection survives the actual server parser and configuration", () => {
  const draft = { name: "api-env", kind: "orbit", label: "", model: "fixture", permission: "read-only" as const, mode: "env" as const, env: "DEEPSEEK_API_KEY", keyEnv: "OPENAI_API_KEY", timeout: "", api: "openai" as const, baseUrl: "" };
  const parsed = parseProfile(brains.brainBody(null, draft));
  const config = orbitConfig(parsed);
  assert.ok(!("error" in config));
  if ("error" in config) return;
  assert.equal(config.keyEnv, "DEEPSEEK_API_KEY");
  const stored = brain({ kind: "orbit", label: "fixture", auth: { mode: "env" }, envAllow: ["KEEP_KEY", "DEEPSEEK_API_KEY"], options: { api: "openai", keyEnv: "DEEPSEEK_API_KEY" } });
  assert.equal(brains.envNameOf(stored), "DEEPSEEK_API_KEY");
  const vault = parseProfile(brains.brainBody(stored, { ...draft, mode: "vault-key" }));
  assert.equal(vault.options.keyEnv, undefined);
  assert.deepEqual(vault.auth, { mode: "vault-key", env: "OPENAI_API_KEY" });
  const anthropic = orbitConfig(parseProfile(brains.brainBody(null, { ...draft, env: "", keyEnv: "ANTHROPIC_API_KEY", api: "anthropic" })));
  assert.ok(!("error" in anthropic));
  if (!("error" in anthropic)) assert.equal(anthropic.keyEnv, "ANTHROPIC_API_KEY");
  const codex = parseProfile(brains.brainBody(stored, { ...draft, kind: "codex", mode: "vault-key" }));
  assert.equal(codex.options.keyEnv, undefined);
});

// ── 응답 읽기 ──

test("ORB-195-UI auth 가 없거나 모르는 mode 면 안전한 표시(방식 확인 불가)", () => {
  for (const auth of [undefined, null, {}, { mode: "password" }, { mode: 3 }, "cli-login"]) {
    const b = brain({ auth } as never);
    assert.equal(brains.authModeOf(b), null);
    const chip = brains.authChip(b);
    assert.match(chip.text, /확인 불가/);
    assert.notEqual(chip.tone, "ok");
    assert.equal(brains.brainKeyState(b), null, "방식을 모르면 키를 있다고도 없다고도 하지 않는다");
  }
  assert.equal(brains.authChip(brain({ auth: { mode: "cli-login" } })).text, "이 PC 로그인");
  assert.equal(brains.authChip(brain({ auth: { mode: "vault-key" } })).text, "API 키 · 시크릿 저장소");
  assert.equal(brains.authChip(brain({ auth: { mode: "env" } })).text, "환경변수");
});

test("ORB-195-UI keyPresent null·없음·이상한 값은 확인 불가이고 있음으로 보이지 않는다", () => {
  const auth = { mode: "vault-key" as const };
  for (const keyPresent of [null, undefined, "true", 1, {}]) {
    const state = brains.brainKeyState(brain({ auth, keyPresent } as never));
    assert.equal(state, "unknown");
    const chip = brains.keyChip(state!);
    assert.equal(chip.text, "키 확인 불가");
    assert.notEqual(chip.tone, "ok");
    assert.doesNotMatch(chip.text, /있음/);
  }
  assert.equal(brains.brainKeyState(brain({ auth, keyPresent: true })), "present");
  assert.equal(brains.brainKeyState(brain({ auth, keyPresent: false })), "absent");
  assert.equal(brains.keyChip("present").tone, "ok");
  assert.notEqual(brains.keyChip("absent").tone, "ok");
  assert.equal(brains.brainKeyState(brain({ auth: { mode: "cli-login" }, keyPresent: true })), null, "API 키 방식에서만 뜻이 있다");
});

test("ORB-195-UI 키 상태 칩은 색만으로 구분하지 않는다(글·기호가 서로 다름)", () => {
  const chips = (["present", "absent", "unknown"] as const).map(brains.keyChip);
  assert.equal(new Set(chips.map((c) => c.sym)).size, 3);
  assert.equal(new Set(chips.map((c) => c.text)).size, 3);
});

test("ORB-195-UI 연결 확인이 준 키 상태(null 포함)가 목록 값보다 앞선다", () => {
  const b = brain({ auth: { mode: "vault-key" }, keyPresent: true });
  assert.equal(brains.brainKeyState(b, probe({ keyPresent: null })), "unknown");
  assert.equal(brains.brainKeyState(b, probe({ keyPresent: false })), "absent");
  assert.equal(brains.brainKeyState(b, probe()), "present", "연결 확인이 말이 없으면 목록 값");
});

test("ORB-195-UI unsupported - 없거나 false 만 쓸 수 있고, 모르는 값은 고를 수 없는 쪽", () => {
  assert.equal(brains.isUnsupported(brain({ unsupported: true })), true);
  for (const unsupported of [false, undefined]) assert.equal(brains.isUnsupported(brain({ unsupported } as never)), false);
  for (const unsupported of ["true", 1]) assert.equal(brains.isUnsupported(brain({ unsupported } as never)), true, String(unsupported));
  assert.equal(brains.isUnsupported(brain({ retired: true } as never)), false, "옛 칸 이름은 읽지 않는다");
  assert.deepEqual(brains.pickableBrains({ brains: [brain({ name: "a" }), brain({ name: "b", unsupported: true })] }).map((b) => b.name), ["a"]);
  for (const raw of [undefined, null, {}, { brains: "x" }]) assert.deepEqual(brains.pickableBrains(raw), [], "깨진 응답에 터지지 않는다");
  assert.equal(brains.brainKindText(brain({ kind: "gone", unsupported: true })), "지원하지 않는 종류");
  assert.equal(brains.brainKindText(brain({ kind: "claude-code", unsupported: true })), "지원하지 않는 종류");
  assert.equal(brains.brainKindText(brain({ kind: "모르는것" })), "지원하지 않는 종류");
  assert.equal(brains.brainKindText(brain({ kind: "orbit" })), "API 직접");
  assert.equal(labels.BRAIN_KIND.orbit, "API 직접");
});

test("ORB-195-UI 모델 목록이 깨지면 null(모델이 없다고 단정하지 않음)", () => {
  for (const raw of [undefined, null, {}, { brains: "x" }, []]) assert.equal(brains.readBrains(raw), null);
  assert.deepEqual(brains.readBrains({ brains: [] }), []);
  assert.deepEqual(brains.readBrains({ brains: [null, 3, {}, { name: "" }, { name: "ok" }] }), [{ name: "ok" }]);
});

test("ORB-195-UI kinds 응답이 비었거나 깨지면 고를 수 있는 종류 0(화면이 목록을 지어내지 않음)", () => {
  for (const raw of [undefined, null, 3, {}, { kinds: "x" }, { kinds: [] }, { kinds: [null, 1, {}, { kind: "" }, { kind: "a" }, { kind: "a", authModes: [] }, { kind: "a", authModes: ["password"] }] }]) {
    const c = catalogOf(raw);
    assert.equal(c.kinds.length, 0);
    assert.equal(c.vault.ok, false, "시크릿 저장소도 모르면 못 쓴다");
    assert.notEqual(c.vault.reason, "");
  }
});

test("ORB-195-UI kinds 는 아는 방식·글자 모델만 남긴다", () => {
  const k = firstKind({ kind: "codex", authModes: ["password", "cli-login"], models: ["m1", 3, ""], keyEnv: 7 });
  assert.deepEqual(k.authModes, ["cli-login"]);
  assert.deepEqual(k.models, ["m1"]);
  assert.equal(k.keyEnv, null);
  assert.equal(k.label, "Codex", "label 이 없으면 쉬운 이름");
  assert.match(k.blurb, /Codex/);
});

test("ORB-195-UI keyEnv - 글자 또는 API 형식별 객체, 깨지면 null", () => {
  const orbit = firstKind({ kind: "orbit", authModes: ["vault-key", "env"], keyEnv: { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" } });
  assert.equal(brains.keyEnvFor(orbit, "anthropic"), "ANTHROPIC_API_KEY");
  assert.equal(brains.keyEnvFor(orbit, "openai"), "OPENAI_API_KEY");
  assert.equal(brains.keyEnvFor(firstKind(), "openai"), "ANTHROPIC_API_KEY", "글자면 형식과 상관없다");
  const half = firstKind({ kind: "orbit", authModes: ["env"], keyEnv: { anthropic: "A_KEY", openai: 7 } });
  assert.equal(brains.keyEnvFor(half, "anthropic"), "A_KEY");
  assert.equal(brains.keyEnvFor(half, "openai"), null, "모르는 값은 없는 것");
  for (const keyEnv of [null, undefined, "", {}, { anthropic: 1, openai: null }, []]) assert.equal(firstKind({ kind: "x", authModes: ["env"], keyEnv }).keyEnv, null, JSON.stringify(keyEnv));
});

test("ORB-195-UI vault.reason 이 null 이어도 안전하게 읽는다", () => {
  assert.deepEqual(catalogOf({ kinds: [], vault: { ok: true, reason: null } }).vault, { ok: true, reason: "" });
  const down = catalogOf({ kinds: [], vault: { ok: false, reason: null } }).vault;
  assert.equal(down.ok, false);
  assert.match(down.reason, /확인하지 못했어요/);
});

test("ORB-195-UI 서버 시크릿 저장소 불가 문장이 환경변수를 이미 말하면 같은 안내를 덧붙이지 않는다", () => {
  const reason = "OS 자격 증명 저장소를 쓸 수 없어요 - 환경변수 이름 방식을 사용하세요";
  assert.equal(brains.authChoices(firstKind(), { ok: false, reason }).find((c) => c.mode === "vault-key")!.reason, reason);
});

test("ORB-195-UI vault.ok 가 true 가 아니면 API 키 방식을 고를 수 없다", () => {
  const kind = firstKind();
  for (const vault of [{ ok: false, reason: "시크릿 저장소 없음" }, { ok: undefined as unknown as boolean, reason: "x" }, { ok: "true" as unknown as boolean, reason: "x" }]) {
    const c = brains.authChoices(kind, vault).find((x) => x.mode === "vault-key")!;
    assert.equal(c.disabled, true);
    assert.match(c.reason ?? "", /환경변수 방식으로 쓸 수 있어요/);
    assert.equal(brains.authChoices(kind, vault).find((x) => x.mode === "env")!.disabled, false);
  }
  assert.equal(brains.authChoices(kind, { ok: true, reason: "" }).find((x) => x.mode === "vault-key")!.disabled, false);
});

test("ORB-195-UI 시크릿 저장소가 안 될 때 환경변수 방식이 없는 종류에는 환경변수를 권하지 않는다", () => {
  const kind = firstKind({ kind: "x", authModes: ["vault-key"] });
  const c = brains.authChoices(kind, { ok: false, reason: "시크릿 저장소 없음" })[0]!;
  assert.equal(c.reason, "시크릿 저장소 없음");
  assert.equal(brains.defaultAuthMode(kind, { ok: false, reason: "시크릿 저장소 없음" }), null, "고를 수 있는 방식이 없다");
});

test("ORB-195-UI 기본 방식은 고를 수 있는 것 중 첫 번째이고 환경변수는 다른 길이 없을 때만", () => {
  assert.equal(brains.defaultAuthMode(firstKind(), { ok: true, reason: "" }), "cli-login");
  const keyFirst = firstKind({ kind: "orbit", authModes: ["env", "vault-key"] });
  assert.equal(brains.defaultAuthMode(keyFirst, { ok: true, reason: "" }), "vault-key");
  assert.equal(brains.defaultAuthMode(keyFirst, { ok: false, reason: "x" }), "env");
});

test("ORB-195-UI 고칠 때는 시크릿 저장소가 잠시 안 돼도 저장된 방식을 몰래 바꾸지 않는다", () => {
  assert.equal(brains.initialAuthMode("vault-key", firstKind(), { ok: false, reason: "x" }), "vault-key");
  assert.equal(brains.initialAuthMode("env", firstKind({ kind: "c", authModes: ["cli-login"] }), { ok: true, reason: "" }), "cli-login", "그 종류에 없는 방식이면 기본으로");
});

test("ORB-195-UI 이름 제안은 서버 이름 규칙을 늘 지킨다", () => {
  const models = [null, "", "opus", "claude-opus-5-5", "gpt-6.1-sol", "GPT 5/Turbo!", "한글모델", "---", "x".repeat(120), `${"a-".repeat(30)}z`];
  for (const kind of ["claude-code", "codex", "orbit", "fake", "9bad", "한글", ""]) {
    for (const model of models) {
      const name = brains.suggestBrainName(kind, model === "" ? null : model, []);
      assert.match(name, brains.BRAIN_NAME_RE, `${kind} / ${model} → ${name}`);
      assert.doesNotMatch(name, /[-_]$/);
    }
  }
  assert.equal(brains.suggestBrainName("claude-code", "opus", []), "claude-opus");
  assert.equal(brains.suggestBrainName("claude-code", "claude-opus-5-5", []), "claude-opus-5-5");
  assert.equal(brains.suggestBrainName("orbit", null, []), "api");
  assert.deepEqual(brains.BRAIN_NAME_RE.source, "^[a-z][a-z0-9_-]{0,39}$");
});

test("ORB-195-UI 이름 제안은 있는 이름을 피한다(같은 이름 POST 는 덮어쓰기라서)", () => {
  assert.equal(brains.suggestBrainName("claude-code", "opus", ["claude-opus"]), "claude-opus-2");
  assert.equal(brains.suggestBrainName("claude-code", "opus", ["claude-opus", "claude-opus-2"]), "claude-opus-3");
  const long = "x".repeat(120);
  const first = brains.suggestBrainName("codex", long, []);
  const next = brains.suggestBrainName("codex", long, [first]);
  assert.notEqual(next, first);
  assert.match(next, brains.BRAIN_NAME_RE);
});

test("ORB-195-UI 연결 확인의 로그인 세 상태 → 색·글, 확인 불가는 ok 톤이 아니다", () => {
  const cli = brain({ auth: { mode: "cli-login" } });
  const inn = brains.loginView(cli, probe({ login: { status: "logged-in", authMethod: "claude.ai" } }))!;
  assert.equal(inn.tone, "ok");
  assert.equal(inn.text, "로그인됨 · 구독 로그인");
  assert.equal(brains.loginView(cli, probe({ login: { status: "logged-in", authMethod: "chatgpt" } }))!.text, "로그인됨 · 구독 로그인");
  assert.equal(brains.loginView(cli, probe({ login: { status: "logged-in", authMethod: "api-key" } }))!.text, "로그인됨 · API 키");
  assert.equal(brains.loginView(cli, probe({ login: { status: "logged-in", authMethod: null } }))!.text, "로그인됨", "모르는 방식은 지어내지 않는다");
  const out = brains.loginView(cli, probe({ login: { status: "logged-out", authMethod: null } }))!;
  assert.equal(out.tone, "bad");
  assert.match(out.text, /로그인 안 됨/);
  assert.match(out.hint ?? "", /터미널에서 claude 를 열어 로그인한 뒤 다시 눌러 주세요/);
  assert.match(brains.loginView(brain({ kind: "codex", auth: { mode: "cli-login" } }), probe({ login: { status: "logged-out", authMethod: null } }))!.hint ?? "", /터미널에서 codex 를/);
  const unk = brains.loginView(cli, probe({ login: { status: "unknown", authMethod: null } }))!;
  assert.equal(unk.tone, "warn");
  assert.match(unk.text, /확인 불가/);
});

test("ORB-195-UI 이 PC 로그인인데 연결 확인 답에 login 이 없으면 숨기지 않고 확인 불가", () => {
  for (const auth of [{ mode: "cli-login" as const }, undefined]) {
    const v = brains.loginView(brain({ auth }), probe())!;
    assert.equal(v.tone, "warn");
    assert.match(v.text, /확인 불가/);
  }
  assert.equal(brains.loginView(brain({ auth: { mode: "vault-key" } }), probe()), null);
  assert.equal(brains.loginView(brain({ auth: { mode: "env" } }), probe()), null);
});

test("ORB-195-UI 로그인 안 됨 안내는 방식에 맞는다(API 키 방식에 터미널 로그인을 시키지 않음)", () => {
  const hint = (mode: "vault-key" | "env") => brains.loginView(brain({ auth: { mode } }), probe({ login: { status: "logged-out", authMethod: null } }))!.hint ?? "";
  assert.doesNotMatch(hint("vault-key"), /로그인한 뒤/);
  assert.match(hint("vault-key"), /키/);
  assert.match(hint("env"), /환경변수/);
});

test("ORB-195-UI 연결 확인 응답이 깨져도 통과로 읽지 않고 터지지 않는다", () => {
  for (const raw of [undefined, null, 3, {}, { status: "ok", checks: "x" }]) {
    const p = brains.readProbe(raw);
    assert.equal(p.status, "warn");
    assert.deepEqual(p.checks, []);
    assert.equal("keyPresent" in p, false);
  }
  assert.deepEqual(brains.readProbe({ login: { status: "weird", authMethod: "odd" } }).login, { status: "unknown", authMethod: null });
  assert.deepEqual(brains.readProbe({ login: { status: "logged-in", authMethod: "claude.ai" } }).login, { status: "logged-in", authMethod: "claude.ai" });
  assert.equal(brains.readProbe({ login: { state: "logged-in" } }).login!.status, "unknown", "옛 칸 이름은 읽지 않는다");
  assert.equal(brains.readProbe({ keyPresent: "yes" }).keyPresent, null);
  assert.equal(brains.readProbe({ keyPresent: true }).keyPresent, true);
  assert.deepEqual(brains.readProbe({ checks: [{ code: "a", message: "m", level: "?" }, { code: 1 }] }).checks, [{ code: "a", message: "m", level: "warn" }]);
});

const check = (over: Partial<brains.BrainFormCheck> = {}): brains.BrainFormCheck => ({ isEdit: false, name: "claude", taken: [], mode: "cli-login", storedMode: null, vaultOk: true, keyFilled: false, env: "", keyEnv: null, timeout: "900", baseUrl: "", ...over });

test("ORB-195-UI 보내기 전 검사 - 이름·겹침·방식", () => {
  assert.equal(brains.brainFormProblem(check()), null);
  for (const name of ["", "9a", "A", "a b", "a".repeat(41)]) assert.match(brains.brainFormProblem(check({ name })) ?? "", /영어 소문자/, name);
  assert.match(brains.brainFormProblem(check({ taken: ["claude"] })) ?? "", /같은 이름/);
  assert.equal(brains.brainFormProblem(check({ taken: ["claude"], isEdit: true })), null, "고칠 때는 제 이름");
  assert.match(brains.brainFormProblem(check({ mode: null })) ?? "", /로그인 방식/);
});

test("ORB-195-UI 보내기 전 검사 - 키·시크릿 저장소", () => {
  assert.match(brains.brainFormProblem(check({ mode: "vault-key" })) ?? "", /API 키를 넣어/);
  assert.equal(brains.brainFormProblem(check({ mode: "vault-key", keyFilled: true })), null);
  assert.equal(brains.brainFormProblem(check({ mode: "vault-key", storedMode: "vault-key", isEdit: true })), null, "고칠 때 비워 두면 그대로");
  assert.match(brains.brainFormProblem(check({ mode: "vault-key", keyFilled: true, vaultOk: false })) ?? "", /시크릿 저장소를 쓸 수 없어요/);
  assert.match(brains.brainFormProblem(check({ mode: "vault-key", storedMode: "cli-login", vaultOk: false, isEdit: true })) ?? "", /시크릿 저장소를 쓸 수 없어요/);
  assert.equal(brains.brainFormProblem(check({ mode: "vault-key", storedMode: "vault-key", vaultOk: false, isEdit: true })), null, "키를 안 건드리면 그대로 저장");
});

test("ORB-195-UI 보내기 전 검사 - 환경변수·제한 시간·주소", () => {
  assert.equal(brains.brainFormProblem(check({ mode: "env", keyEnv: null })), null, "기본 이름이 없는 종류(개발용 fake)는 이름 없이 저장한다");
  assert.equal(brains.brainFormProblem(check({ mode: "env", keyEnv: "ANTHROPIC_API_KEY" })), null);
  assert.match(brains.brainFormProblem(check({ mode: "env", env: "A B" })) ?? "", /영어·숫자/);
  for (const timeout of ["0", "-1", "1.5", "abc"]) assert.match(brains.brainFormProblem(check({ timeout })) ?? "", /제한 시간/, timeout);
  assert.equal(brains.brainFormProblem(check({ timeout: "" })), null);
  assert.match(brains.brainFormProblem(check({ baseUrl: "javascript:alert(1)" })) ?? "", /주소/);
  assert.equal(brains.brainFormProblem(check({ baseUrl: "https://x.example/v1" })), null);
});

test("ORB-195-UI 고칠 때 화면에 없는 칸을 잃지 않고 화면용 칸은 보내지 않는다", () => {
  const stored = brain({ kind: "orbit", cli: "x", envAllow: ["A_KEY"], location: "ssh1", inactivitySec: 60, windowsSandbox: "user", builtin: false, keyPresent: true, unsupported: false, options: { api: "openai", baseUrl: "https://old", allowPlainHttp: true, maxTurns: 3 } } as never);
  const body = brains.brainBody(stored, { name: "b", kind: "orbit", label: "", model: "m", permission: "workspace-write", mode: "vault-key", env: "", keyEnv: null, timeout: "", api: "anthropic", baseUrl: "" });
  assert.equal(body.cli, "x");
  assert.deepEqual(body.envAllow, ["A_KEY"]);
  assert.equal(body.location, "ssh1");
  assert.equal(body.inactivitySec, 60);
  assert.equal(body.timeoutSec, 900);
  assert.deepEqual(body.options, { api: "anthropic", allowPlainHttp: true, maxTurns: 3 }, "주소를 비우면 지우고 다른 옵션은 둔다");
  for (const k of ["builtin", "keyPresent", "unsupported", "value", "key"]) assert.equal(k in body, false, k);
  assert.deepEqual(body.auth, { mode: "vault-key" });
});

test("ORB-195-UI 만들기 본문 - 환경변수 이름은 envAllow 로 보내고(빈칸이면 keyEnv), API 직접이 아니면 options 를 만들지 않는다", () => {
  const draft = { name: "c", kind: "claude-code", label: " 설명 ", model: null, permission: "read-only" as const, mode: "env" as const, env: "", keyEnv: "ANTHROPIC_API_KEY", timeout: "60", api: "anthropic" as const, baseUrl: "" };
  const body = brains.brainBody(null, draft);
  assert.deepEqual(body.auth, { mode: "env" });
  assert.deepEqual(body.envAllow, ["ANTHROPIC_API_KEY"]);
  assert.equal(body.label, "설명");
  assert.equal(body.model, null);
  assert.equal(body.timeoutSec, 60);
  assert.equal("options" in body, false);
  assert.deepEqual(brains.brainBody(null, { ...draft, env: "MY_KEY" }).envAllow, ["MY_KEY"]);
  assert.deepEqual(brains.brainBody(null, { ...draft, mode: "cli-login" }).envAllow, [], "새 모델의 다른 방식은 빈 목록");
  assert.deepEqual(brains.brainBody(null, { ...draft, mode: "cli-login" }).auth, { mode: "cli-login" });
});

test("ORB-195-UI 고칠 때 envAllow - 보이던 이름만 바꾸거나 빼고, 화면에 없는 이름은 둔다", () => {
  const draft = { name: "c", kind: "claude-code", label: "", model: null, permission: "read-only" as const, env: "", keyEnv: null, timeout: "", api: "anthropic" as const, baseUrl: "" };
  const stored = brain({ auth: { mode: "env" }, envAllow: ["OLD_KEY", "OTHER_KEY"] });
  assert.equal(brains.envNameOf(stored), "OLD_KEY");
  assert.deepEqual(brains.brainBody(stored, { ...draft, mode: "env", env: "NEW_KEY" }).envAllow, ["NEW_KEY", "OTHER_KEY"]);
  assert.deepEqual(brains.brainBody(stored, { ...draft, mode: "cli-login" }).envAllow, ["OTHER_KEY"], "환경변수 방식을 떠나면 그 이름은 뺀다");
  const cli = brain({ auth: { mode: "cli-login" }, envAllow: ["KEEP_KEY"] });
  assert.equal(brains.envNameOf(cli), "");
  assert.deepEqual(brains.brainBody(cli, { ...draft, mode: "vault-key" }).envAllow, ["KEEP_KEY"], "환경변수 방식이 아니었으면 건드리지 않는다");
  assert.equal(brains.envNameOf(brain({ auth: { mode: "vault-key", env: "ANTHROPIC_API_KEY" } })), "", "시크릿 저장소 방식의 env 는 입력칸에 보이지 않는다");
});

test("ORB-195-UI 지우기 409·시크릿 저장소 503 - 서버 문장은 그대로, 문장이 없을 때만 쉬운 말", () => {
  const err = (status: number, message: string) => Object.assign(new Error(message), { status });
  assert.equal(brains.brainDeleteErrorText(err(409, "에이전트 a·b 외 1개가 쓰고 있어요")), "에이전트 a·b 외 1개가 쓰고 있어요");
  assert.match(brains.brainDeleteErrorText(err(409, "요청 실패(409)")), /쓰는 에이전트가 있어/);
  assert.equal(brains.brainDeleteErrorText(err(503, "시크릿 저장소 정리에 실패했어요")), "시크릿 저장소 정리에 실패했어요");
  assert.match(brains.brainDeleteErrorText(err(503, "요청 실패(503)")), /시크릿 저장소를 쓸 수 없어요/);
  assert.equal(brains.brainErrorText(err(400, "요청 실패(400)")), "요청 실패(400)");
  assert.match(brains.keyRejectText(err(503, "요청 실패(503)"), FAKE_KEY), /모델은 저장했어요\. 키는 받지 않았어요: .*시크릿 저장소를 쓸 수 없어요/);
});

test("ORB-195-UI 모델 - 제안이 아니면 직접 입력, 비우면 null(그 도구의 기본)", () => {
  assert.equal(brains.modelPickOf(null, ["a"]), "");
  assert.equal(brains.modelPickOf("a", ["a"]), "a");
  assert.equal(brains.modelPickOf("z", ["a"]), brains.MODEL_CUSTOM);
  assert.equal(brains.resolveModel("", "무시", ["a"]), null);
  assert.equal(brains.resolveModel("a", "무시", ["a"]), "a");
  assert.equal(brains.resolveModel(brains.MODEL_CUSTOM, " z ", ["a"]), "z");
  assert.equal(brains.resolveModel(brains.MODEL_CUSTOM, "  ", ["a"]), null);
  assert.equal(brains.resolveModel("", " z ", []), "z", "제안이 없으면 글칸");
});

test("ORB-195-UI 키 저장 실패 글(ORB-273: 알림 대신 키 칸 아래)에 값이 섞이지 않는다", () => {
  assert.match(brains.keyRejectText(new Error("시크릿 저장소 잠김"), FAKE_KEY), /모델은 저장했어요\. 키는 받지 않았어요: 시크릿 저장소 잠김\./);
  const leaked = brains.keyRejectText(new Error(`bad value ${FAKE_KEY}`), FAKE_KEY);
  assert.equal(leaked.includes(FAKE_KEY), false);
  assert.match(leaked, /모델은 저장했어요/);
  assert.equal(brains.keyRejectText("문자열", FAKE_KEY).includes(FAKE_KEY), false);
});

// ── 소스 읽기 ──

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walkFiles(p, out);
    else out.push(p);
  }
  return out;
}

test("ORB-195-UI hermes 낱말이 ui/src 어디에도 없다", () => {
  for (const f of walkFiles(uiDir)) assert.doesNotMatch(readFileSync(f, "utf8"), /hermes|헤르메스/i, f);
});

test("ORB-195-UI 키 칸은 password + autoComplete off 이고 값이 알림·콘솔·저장소·URL 로 가는 줄이 없다", () => {
  const s = ui("components/brain-dialog.tsx");
  assert.match(s, /<Input \{\.\.\.fieldAria\(`\$\{uid\}-key`, \{ help: true, error: keyProblem \}\)\} type="password" autoComplete="off" value=\{keyDraft\}/);
  assert.equal(s.match(/type="password"/g)?.length, 1);
  assert.doesNotMatch(s, /console\.|localStorage|sessionStorage/);
  for (const line of s.split("\n")) {
    if (!/keyDraft|\bsecret\b/.test(line)) continue;
    assert.doesNotMatch(line, /toast\(|setProblem\(|location\.|ActionButton|freeze|\$\{[^}]*(keyDraft|secret)/, line);
  }
  assert.match(s, /await api\("PUT", `\/api\/brains\/\$\{enc\(name\)\}\/key`, \{ value: secret \}\)/);
});

test("ORB-195-UI 키 값은 lib/api 말고 다른 길로 보내지 않는다(직접 fetch 없음)", () => {
  for (const f of ["components/brain-dialog.tsx", "pages/brains.tsx", "lib/brains.ts"]) assert.doesNotMatch(ui(f), /\bfetch\(|XMLHttpRequest|innerHTML/i, f);
});

test("ORB-195-UI 에이전트 만들기 기본값에 fake 가 없다", () => {
  assert.doesNotMatch(ui("components/create-dialogs.tsx"), /value: "fake"/);
  assert.doesNotMatch(ui("components/create-dialogs.tsx"), /"fake"/);
});

test("ORB-195-UI 모델 대화상자에 라디오 이름표·접힌 칸이 있고 넓이가 좁아도 쌓인다", () => {
  const s = ui("components/brain-dialog.tsx");
  assert.match(s, /<fieldset className="min-w-0/);
  assert.match(s, /<legend className=\{LEGEND\}>종류<\/legend>/);
  assert.match(s, /<legend className=\{LEGEND\}>로그인 방식<\/legend>/);
  assert.match(s, /<legend className=\{LEGEND\}>하는 일<\/legend>/);
  assert.match(s, /<input type="radio" className="sr-only"/);
  assert.match(s, /has-\[:focus-visible\]:ring/, "키보드 초점이 보인다");
  assert.match(s, /grid gap-2 sm:grid-cols-3/, "좁으면 세로로 쌓임");
  assert.ok((s.match(/<details/g)?.length ?? 0) >= 2);
});

// ── 화면(진짜 소스) ──

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });

function loadUi(file: string, extra: string, mocks: Record<string, unknown>) {
  const module = { exports: {} as Record<string, any> };
  const state: unknown[] = [];
  let index = 0;
  const react = {
    useState: (init: unknown) => {
      const i = index++;
      if (!(i in state)) state[i] = typeof init === "function" ? (init as () => unknown)() : init;
      return [state[i], (v: unknown) => { state[i] = typeof v === "function" ? (v as (x: unknown) => unknown)(state[i]) : v; }];
    },
    useEffect() {}, useLayoutEffect() {}, useRef: (v: unknown) => ({ current: v }), useId: () => "id",
  };
  const code = transformSync(ui(file) + extra, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code;
  runInNewContext(code, {
    module, exports: module.exports, Error, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return react;
      if (name === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (name === "@/lib/permissions") return permissions;
      if (name === "@/hooks/use-permit" && !(name in mocks)) return permitMock(mocks["@/lib/store"], mocks["@/hooks/use-directory"]);
      if (name in mocks) return mocks[name];
      if (name === "@/lib/confirm") return confirmLib; // 확인창 문구는 순수 함수 - 진짜를 쓴다(ORB-251)
      if (name === "@/hooks/use-directory") return { useDir: () => ({ agents: [] }) }; // 두뇌 지우기 확인창이 쓰는 에이전트를 찾는다
      if (name === "@/lib/format") return format; // 시간 글(span - '제한 30분')은 순수 함수 - 진짜를 쓴다(ORB-296)
      if (name === "@/components/common") return new Proxy(settingsFrame, { get: (target, key) => target[String(key)] ?? String(key) });
      return loose;
    },
  });
  return { exports: module.exports, rewind: () => { index = 0; } };
}

const isNode = (n: unknown): n is Node => typeof n === "object" && n !== null && !Array.isArray(n) && "children" in n;
/** 함수 컴포넌트까지 펼친 전체 노드. */
function nodes(n: unknown, out: Node[] = []): Node[] {
  if (Array.isArray(n)) n.forEach((x) => nodes(x, out));
  else if (isNode(n)) {
    if (typeof n.type === "function") nodes((n.type as (p: unknown) => unknown)({ ...n.props, children: n.children }), out);
    else { out.push(n); n.children.forEach((c) => nodes(c, out)); }
  }
  return out;
}
function text(n: unknown): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  if (isNode(n)) return typeof n.type === "function" ? text((n.type as (p: unknown) => unknown)({ ...n.props, children: n.children })) : n.children.map(text).join("");
  return String(n);
}

const CATALOG = catalogOf({
  kinds: [
    KIND,
    { kind: "orbit", label: "API 직접", authModes: ["vault-key", "env"], keyEnv: { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" }, models: [] },
  ],
  vault: VAULT_OK,
});

function formOf(opts: { stored?: Brain | null; catalog?: brains.BrainCatalog; owner?: boolean; existing?: Brain[]; postFails?: boolean; putError?: string } = {}) {
  const calls: { method: string; path: string; body: any }[] = [];
  const toasts: { text: string; tone: string }[] = [];
  let closed = 0;
  let duringPost: string | undefined;
  const catalog = opts.catalog ?? CATALOG;
  const stored = opts.stored ?? null;
  // vm 안에서 만든 객체는 다른 realm 이라 deepStrictEqual 이 어긋난다 - JSON 으로 푼다.
  const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
  const mod = loadUi("components/brain-dialog.tsx", "\nexport { BrainFormBody };", {
    "@/lib/brains": brains,
    "@/lib/api": {
      enc: encodeURIComponent,
      post: async (path: string, body: unknown) => {
        calls.push({ method: "POST", path, body: plain(body) });
        duringPost = passwordValue();
        if (opts.postFails) throw new Error("이름이 잘못됐어요");
        return {};
      },
      api: async (method: string, path: string, body: unknown) => {
        calls.push({ method, path, body: plain(body) });
        if (opts.putError !== undefined) throw new Error(opts.putError);
        return {};
      },
      del: async (path: string) => { calls.push({ method: "DELETE", path, body: undefined }); return {}; },
    },
    "@/lib/store": { toast: (t: string, tone: string) => toasts.push({ text: t, tone }), bumpChange() {}, closeCreate: () => { closed++; }, sessionStore: {}, useStore: () => null },
  });
  const initialKind = stored ? catalog.kinds.find((k) => k.kind === stored.kind)! : catalog.kinds[0]!;
  let existing = opts.existing ?? [];
  const render = () => { mod.rewind(); return mod.exports.BrainFormBody({ catalog, brains: existing, stored, initialKind, owner: opts.owner ?? true }) as Node; };
  const inputs = () => nodes(render());
  const passwordValue = () => inputs().find((n) => n.props.type === "password")?.props.value as string | undefined;
  const radio = (value: string) => inputs().find((n) => n.type === "input" && n.props.type === "radio" && n.props.value === value)!;
  return {
    calls, toasts, render, radio, passwordValue, inputs,
    setExisting(b: Brain[]) { existing = b; },
    closed: () => closed,
    duringPost: () => duringPost,
    typeKey(v: string) { inputs().find((n) => n.props.type === "password")!.props.onChange({ target: { value: v } }); },
    submit: async () => { await inputs().find((n) => n.type === "form")!.props.onSubmit({ preventDefault() {} }); },
  };
}

test("ORB-195-UI 저장 순서: POST 뒤에 키 PUT, 키 값은 POST 본문에 없다", async () => {
  const f = formOf();
  f.radio("vault-key").props.onChange();
  f.typeKey(FAKE_KEY);
  assert.equal(f.passwordValue(), FAKE_KEY);
  await f.submit();
  assert.deepEqual(f.calls.map((c) => [c.method, c.path]), [["POST", "/api/brains"], ["PUT", "/api/brains/claude/key"]]);
  assert.equal(JSON.stringify(f.calls[0]!.body).includes(FAKE_KEY), false);
  assert.deepEqual(f.calls[1]!.body, { value: FAKE_KEY });
  assert.deepEqual(f.calls[0]!.body.auth, { mode: "vault-key" });
  assert.equal(f.closed(), 1);
  assert.equal(f.toasts.some((t) => t.text.includes(FAKE_KEY)), false);
});

test("ORB-195-UI reject: 키 state 는 보내는 동안 이미 비어 있다", async () => {
  const f = formOf();
  f.radio("vault-key").props.onChange();
  f.typeKey(FAKE_KEY);
  await f.submit();
  assert.equal(f.duringPost(), "");
  assert.equal(f.passwordValue(), "");
});

test("ORB-195-UI reject: POST 가 실패해도 키 state 를 비우고 키 PUT 을 하지 않는다", async () => {
  const f = formOf({ postFails: true });
  f.radio("vault-key").props.onChange();
  f.typeKey(FAKE_KEY);
  await f.submit();
  assert.equal(f.passwordValue(), "");
  assert.deepEqual(f.calls.map((c) => c.method), ["POST"]);
  assert.match(text(f.render()), /이름이 잘못됐어요/);
  assert.equal(f.closed(), 0, "창은 남아 고칠 수 있다");
});

test("ORB-195-UI reject: 키 저장이 실패하면 모델은 남고 이유를 알리되 값은 넣지 않는다 - ORB-273: 창은 열어 둔 채 키 칸 아래 빨간 글, 다시 누르면 키만", async () => {
  const f = formOf({ putError: `시크릿 저장소 실패 ${FAKE_KEY}` });
  f.radio("vault-key").props.onChange();
  f.typeKey(FAKE_KEY);
  await f.submit();
  assert.deepEqual(f.calls.map((c) => c.method), ["POST", "PUT"]);
  assert.equal(f.toasts.length, 0, "4초 알림으로만 사라지면 안 된다");
  assert.equal(f.closed(), 0, "창이 닫혔다");
  const alert = f.inputs().find((n) => n.type === "p" && n.props.role === "alert");
  assert.ok(alert, "키 칸 아래 이유가 없다");
  const text = JSON.stringify(alert);
  assert.match(text, /모델은 저장했어요/);
  assert.equal(text.includes(FAKE_KEY), false);
  assert.equal((text.match(/ - /g) ?? []).length <= 1, true, "' - ' 가 두 번");
  const key = f.inputs().find((n) => n.props.type === "password")!;
  assert.equal(key.props["aria-invalid"], true);
  assert.equal(f.passwordValue(), "", "키 값이 칸에 남았다");
  // 다시 넣고 저장 → 두뇌는 또 만들지 않고 키만
  f.typeKey(FAKE_KEY);
  await f.submit();
  assert.deepEqual(f.calls.map((c) => c.method), ["POST", "PUT", "PUT"]);
});

test("ORB-273 이미 키가 있는 모델의 키 바꾸기가 실패한 뒤 빈 칸으로 다시 누르면 성공으로 닫지 않고 키를 다시 묻는다 (Codex r2 MAJOR)", async () => {
  const f = formOf({ stored: brain({ name: "existing", auth: { mode: "vault-key" } }), putError: "시크릿 저장소 잠김" });
  f.typeKey(FAKE_KEY);
  await f.submit();
  assert.deepEqual(f.calls.map((c) => c.method), ["POST", "PUT"]);
  await f.submit();
  assert.deepEqual(f.calls.map((c) => c.method), ["POST", "PUT"], "보낼 것이 없는데 무언가 보냈다");
  assert.equal(f.closed(), 0, "키를 받지 않았는데 창이 닫혔다");
  assert.equal(f.toasts.length, 0, "키를 받지 않았는데 성공 알림");
  assert.match(text(f.render()), /키를 다시 넣어 주세요/);
  f.typeKey(FAKE_KEY);
  await f.submit();
  assert.deepEqual(f.calls.map((c) => [c.method, c.path]).at(-1), ["PUT", "/api/brains/existing/key"]);
});

test("ORB-273 키 실패 뒤 목록이 다시 읽혀도(방금 만든 모델이 목록에 생김) 같은 이름으로 키만 다시 · 다른 칸은 잠긴다 (Codex r1 MAJOR)", async () => {
  const f = formOf({ putError: "시크릿 저장소 잠김" });
  f.radio("vault-key").props.onChange();
  f.typeKey(FAKE_KEY);
  await f.submit();
  assert.equal(f.calls[1]!.path, "/api/brains/claude/key");
  // bumpChange() 로 목록을 다시 읽은 것과 같게 - 방금 만든 이름이 '이미 있는 이름' 이 된다
  f.setExisting([brain({ name: "claude", auth: { mode: "vault-key" } })]);
  const nameInput = f.inputs().find((n) => n.props.id === "id-name")!;
  assert.equal(nameInput.props.value, "claude", "자동 이름이 바뀌었다");
  // 키 말고 다른 칸(종류·로그인 방식·모델·이름·하는 일·고급)은 잠김
  const locked = f.inputs().find((n) => n.type === "fieldset" && n.props.disabled === true)!;
  const lockedIds = nodes(locked).map((n) => n.props.id).filter(Boolean);
  for (const id of ["id-model", "id-name", "id-label", "id-timeout"]) assert.ok(lockedIds.includes(id), `${id} 가 잠기지 않았다`);
  assert.ok(nodes(locked).some((n) => n.props.type === "radio" && n.props.value === "workspace-write"), "하는 일 칸이 잠기지 않았다");
  assert.equal(f.radio("claude-code").props.disabled, true, "종류가 잠기지 않았다");
  assert.equal(f.radio("cli-login").props.disabled, true, "로그인 방식이 잠기지 않았다");
  assert.equal(f.inputs().find((n) => n.props.type === "password")!.props.disabled, false, "키 칸은 열려 있어야 한다");
  // ORB-320 5: 빨간 글이 '두뇌는 저장했어요'를 이미 말하면 회색 글은 되풀이하지 않고 다른 길만, 버튼 이름은 실제 「키 저장」
  const shown = text(f.render());
  assert.match(shown, /키를 다시 넣고 「키 저장」을 누르면 키만 보내요/);
  assert.match(shown, /다른 설정은 창을 닫고 모델 「고치기」에서 바꿔 주세요/);
  assert.equal(shown.split("저장했어요").length - 1, 1, "'모델은 저장했어요'를 두 번 말한다");
  f.typeKey(FAKE_KEY);
  await f.submit();
  assert.deepEqual(f.calls.map((c) => [c.method, c.path]), [["POST", "/api/brains"], ["PUT", "/api/brains/claude/key"], ["PUT", "/api/brains/claude/key"]], "이름 중복으로 막히거나 다른 이름으로 보냈다");
  assert.doesNotMatch(text(f.render()), /이미 있는 이름|이미 있어요/);
});

test("ORB-195-UI 방식이나 종류를 바꾸면 쓰던 키를 비운다", () => {
  const f = formOf();
  f.radio("vault-key").props.onChange();
  f.typeKey(FAKE_KEY);
  f.radio("cli-login").props.onChange();
  f.radio("vault-key").props.onChange();
  assert.equal(f.passwordValue(), "");
  f.typeKey(FAKE_KEY);
  f.radio("orbit").props.onChange();
  assert.equal(f.passwordValue(), "");
});

test("ORB-195-UI 개발 모드의 fake(환경변수뿐·keyEnv null)도 이름 없이 만들고 고칠 수 있다", async () => {
  const catalog = catalogOf({ kinds: [{ kind: "fake", label: "가짜", authModes: ["env"], keyEnv: null, models: [] }], vault: VAULT_OK });
  const made = formOf({ catalog });
  await made.submit();
  assert.deepEqual(made.calls.map((c) => c.method), ["POST"]);
  assert.deepEqual(made.calls[0]!.body.auth, { mode: "env" });
  assert.deepEqual(made.calls[0]!.body.envAllow, []);
  const edited = formOf({ catalog, stored: brain({ name: "f", kind: "fake", auth: { mode: "env" }, envAllow: [] }) });
  await edited.submit();
  assert.deepEqual(edited.calls.map((c) => c.path), ["/api/brains"]);
});

test("ORB-195-UI 환경변수 칸: API 형식을 바꾸면 기본 이름은 따라가고 사람이 적은 이름은 둔다", async () => {
  const orbit = (name: string) => brain({ name: "o", kind: "orbit", model: "m", auth: { mode: "env" }, envAllow: [name], options: { api: "anthropic", keyEnv: name } });
  const f = formOf({ stored: orbit("ANTHROPIC_API_KEY") });
  f.radio("openai").props.onChange();
  await f.submit();
  assert.deepEqual(f.calls[0]!.body.envAllow, ["OPENAI_API_KEY"]);
  const mine = formOf({ stored: orbit("MY_KEY") });
  mine.radio("openai").props.onChange();
  await mine.submit();
  assert.deepEqual(mine.calls[0]!.body.envAllow, ["MY_KEY"]);
});

test("ORB-195-UI 설명이 이름과 같으면(서버 기본값) 없는 것으로 본다", () => {
  assert.equal(brains.brainDescription(brain({ name: "a", label: "a" })), "");
  assert.equal(brains.brainDescription(brain({ name: "a", label: "내 설명" })), "내 설명");
  assert.equal(brains.brainDescription(brain({ name: "a", label: undefined } as never)), "");
  const same = pageOf({ brains: [brain({ name: "zzz", label: "zzz", auth: { mode: "cli-login" } })] }, "owner").html;
  assert.equal(same.split("zzz").length - 1, 1, "카드에 이름이 한 번만");
  assert.match(pageOf({ brains: [brain({ name: "a", label: "내 설명", auth: { mode: "cli-login" } })] }, "owner").html, /내 설명/);
  const f = formOf({ stored: brain({ name: "a", label: "a", auth: { mode: "cli-login" } }) });
  assert.equal(f.inputs().find((n) => n.props.id === "id-label")!.props.value, "");
});

test("ORB-195-UI 키를 안 넣으면 PUT 없음 · 이 PC 로그인은 키 칸 자체가 없다", async () => {
  const f = formOf();
  assert.equal(f.passwordValue(), undefined);
  assert.match(text(f.render()), /로그인 정보를 받지 않아요/);
  await f.submit();
  assert.deepEqual(f.calls.map((c) => c.method), ["POST"]);
  assert.deepEqual(f.calls[0]!.body.auth, { mode: "cli-login" });
});

test("ORB-195-UI reject: vault.ok=false 면 API 키 라디오가 막히고 이유가 보인다", () => {
  const f = formOf({ catalog: { ...CATALOG, vault: { ok: false, reason: "이 PC 시크릿 저장소를 못 써요." } } });
  assert.equal(f.radio("vault-key").props.disabled, true);
  assert.match(text(f.render()), /이 PC 시크릿 저장소를 못 써요\. 환경변수 방식으로 쓸 수 있어요\./);
});

test("ORB-195-UI 만들기에서 있는 이름을 쳐도 덮어쓰지 않는다", async () => {
  const f = formOf({ existing: [brain({ name: "taken" })] });
  f.inputs().find((n) => n.props.id === "id-name")!.props.onChange({ target: { value: "taken" } });
  await f.submit();
  assert.equal(f.calls.length, 0);
  assert.match(text(f.render()), /같은 이름의 모델이 있어요/);
});

test("ORB-195-UI reject: owner 가 아니면 저장이 막히고 요청도 안 나간다", async () => {
  const f = formOf({ owner: false });
  const submit = f.inputs().find((n) => n.props.type === "submit")!;
  assert.equal(submit.props.disabled, true);
  await f.submit();
  assert.equal(f.calls.length, 0);
  assert.match(text(f.render()), /전체 owner 만/);
});

test("ORB-195-UI 고치기: 종류·이름은 못 바꾸고 키 칸은 비어 있으며 저장된 키 상태와 지우기가 보인다", async () => {
  const stored = brain({ name: "mine", auth: { mode: "vault-key" }, keyPresent: true, model: "opus" });
  const f = formOf({ stored, existing: [stored] });
  assert.equal(f.radio("claude-code").props.disabled, true);
  assert.equal(f.inputs().find((n) => n.props.id === "id-name")!.props.disabled, true);
  assert.equal(f.passwordValue(), "");
  const html = text(f.render());
  assert.match(html, /저장된 키 있음 - 바꾸려면 새 키를 넣으세요/);
  const remove = f.inputs().find((n) => n.type === "ActionButton" && /키 지우기/.test(text(n)))!;
  assert.ok(remove.props.confirm, "확인창");
  await remove.props.onAct();
  assert.deepEqual(f.calls.at(-1), { method: "DELETE", path: "/api/brains/mine/key", body: undefined });
  await f.submit();
  assert.deepEqual(f.calls.at(-1)!.path, "/api/brains", "키를 안 넣으면 PUT 없음");
  assert.equal(f.calls.at(-1)!.body.name, "mine");
});

test("ORB-195-UI 고치기: 키 상태를 모르면 있다고 하지 않고, 없으면 지우기가 없다", () => {
  const unknown = formOf({ stored: brain({ auth: { mode: "vault-key" }, keyPresent: null }) });
  assert.match(text(unknown.render()), /키가 있는지 확인하지 못했어요/);
  assert.doesNotMatch(text(unknown.render()), /저장된 키 있음/);
  const absent = formOf({ stored: brain({ auth: { mode: "vault-key" }, keyPresent: false }) });
  assert.equal(absent.inputs().some((n) => n.type === "ActionButton" && /키 지우기/.test(text(n))), false);
});

test("ORB-195-UI API 직접을 고르면 형식·주소 칸이 나오고 options 로 간다", async () => {
  const f = formOf();
  assert.doesNotMatch(text(f.render()), /API 형식/);
  f.radio("orbit").props.onChange();
  assert.match(text(f.render()), /API 형식/);
  f.radio("openai").props.onChange();
  f.inputs().find((n) => n.props.id === "id-base")!.props.onChange({ target: { value: "https://llm.example/v1" } });
  f.typeKey(FAKE_KEY);
  await f.submit();
  assert.deepEqual(f.calls[0]!.body.options, { api: "openai", baseUrl: "https://llm.example/v1" });
});

test("FX18-3 ORB-412 API 직접 주소의 사용자 정보·질의·조각은 주소 칸에서 거절해요", async () => {
  const fixture = "orb412-form-fixture";
  for (const value of [
    `https://llm.example/v1?key=${fixture}`, `https://account:${fixture}@llm.example/v1`,
    `https://llm.example/v1#${fixture}`, "https://@llm.example/v1",
    `https:///llm.example/v1?key=${fixture}`, `https:///account:${fixture}@llm.example/v1`,
    `https:///llm.example/v1#${fixture}`, "https:///@llm.example/v1",
  ]) {
    const f = formOf();
    f.radio("orbit").props.onChange();
    f.inputs().find((n) => n.props.id === "id-base")!.props.onChange({ target: { value } });
    f.typeKey(FAKE_KEY);
    await f.submit();
    assert.equal(f.calls.length, 0);
    assert.equal(f.inputs().find((n) => n.props.id === "id-base")!.props["aria-invalid"], true);
    const error = f.inputs().find((n) => n.props.id === "id-base-error");
    assert.match(text(error), /시크릿 저장소/);
    assert.ok(!text(error).includes(fixture));
  }
});

test("FX18-3 editing just the description of a saved model with three slashes submits and saves", async () => {
  const app = memApp({ vault: createMemoryVault() });
  const ws = await serve(app);
  const owner = addPerson(app, { name: "owner" }, "test");
  const api = client(ws, await login(app, ws, owner.id));
  const name = "legacy-three-slashes";
  const address = "https:///llm.example.invalid/v1";
  const profile = { name, kind: "orbit", model: "fixture", auth: { mode: "vault-key" }, options: { api: "openai", baseUrl: address } };
  assert.equal((await api.post("/api/brains", profile)).status, 200);
  assert.equal((await api.put(`/api/brains/${name}/key`, { value: FAKE_KEY })).status, 200);
  const listed = await api.get("/api/brains");
  assert.equal(listed.status, 200);
  const stored = (listed.json as { brains: Brain[] }).brains.find(b => b.name === name)!;
  assert.equal(stored.options?.baseUrl, address);
  assert.equal(stored.baseUrlWarning, undefined);

  const f = formOf({ stored });
  f.inputs().find(n => n.props.id === "id-label")!.props.onChange({ target: { value: "Edited description" } });
  await f.submit();
  assert.deepEqual(f.calls.map(c => [c.method, c.path]), [["POST", "/api/brains"]]);
  const request = f.calls[0]!;
  assert.equal(request.body.options.baseUrl, address);
  const saved = await api.post(request.path, request.body);
  assert.equal(saved.status, 200, saved.text);
  const row = one<{ profile: string; key_ref: string }>(app.db, "SELECT profile, key_ref FROM brains WHERE name = ?", name)!;
  assert.equal(JSON.parse(row.profile).label, "Edited description");
  assert.equal(JSON.parse(row.profile).options.baseUrl, address);
  assert.equal(await app.vault.get(row.key_ref), FAKE_KEY);
});

test("FX16a-2 the model editor submits addresses with empty query or fragment delimiters", async () => {
  for (const suffix of ["?", "#", "?#"]) {
    const value = `https://llm.example/v1${suffix}`;
    const f = formOf();
    f.radio("orbit").props.onChange();
    f.inputs().find(n => n.props.id === "id-base")!.props.onChange({ target: { value } });
    f.typeKey(FAKE_KEY);
    await f.submit();
    assert.equal(f.calls[0]?.body.options.baseUrl, value);
  }
});

test("ORB-412 model editor explains a hidden query and only marks deliberate address replacement", async () => {
  const address = "https://llm.example.invalid/v1";
  const stored = brain({ kind: "orbit", auth: { mode: "vault-key" }, keyPresent: true, options: { baseUrl: address }, baseUrlWarning: "query" });
  const unchanged = formOf({ stored });
  assert.match(text(unchanged.render()), /저장된 주소에 질의가 있어/);
  await unchanged.submit();
  assert.equal(unchanged.calls[0]!.body.replaceBaseUrl, undefined);
  const changed = formOf({ stored });
  const url = () => changed.inputs().find(n => n.props.id === "id-base")!;
  url().props.onChange({ target: { value: "" } });
  url().props.onChange({ target: { value: address } });
  await changed.submit();
  assert.equal(changed.calls[0]!.body.replaceBaseUrl, true);
});

test("FX16a-1 rendered model edits send only profile fields and save over HTTP", async () => {
  const app = memApp({ vault: createMemoryVault() });
  const ws = await serve(app);
  const owner = addPerson(app, { name: "owner" }, "test");
  const api = client(ws, await login(app, ws, owner.id));
  const name = "legacy";
  const address = "https://llm.example.invalid/v1";
  const legacy = `${address}?key=fixture-only`;
  const profile = { name, kind: "orbit", model: "fixture", auth: { mode: "vault-key" }, options: { api: "openai", baseUrl: address } };
  assert.equal((await api.post("/api/brains", profile)).status, 200);
  assert.equal((await api.put(`/api/brains/${name}/key`, { value: FAKE_KEY })).status, 200);
  run(app.db, "UPDATE brains SET profile = json_set(profile, '$.options.baseUrl', ?) WHERE name = ?", legacy, name);
  const readStored = () => one<{ profile: string; key_ref: string | null }>(app.db, "SELECT * FROM brains WHERE name = ?", name)!;
  const ref = readStored().key_ref;
  assert.ok(ref);
  const list = await api.get("/api/brains");
  const stored = (list.json as { brains: Brain[] }).brains.find(b => b.name === name)!;
  assert.equal(stored.baseUrlWarning, "query");

  const f = formOf({ stored });
  f.inputs().find(n => n.props.id === "id-label")!.props.onChange({ target: { value: "Edited description" } });
  await f.submit();
  assert.deepEqual(f.calls.map(c => [c.method, c.path]), [["POST", "/api/brains"]]);
  const request = f.calls[0]!;
  const response = await api.post(request.path, request.body);
  assert.equal(response.status, 200, response.text);
  for (const key of ["builtin", "keyPresent", "unsupported", "lastProbe", "probeGen", "baseUrlWarning"]) {
    assert.equal(Object.hasOwn(request.body, key), false, key);
  }
  assert.equal(JSON.parse(readStored().profile).label, "Edited description");
  assert.equal(JSON.parse(readStored().profile).options.baseUrl, legacy);
  assert.equal(readStored().key_ref, ref);
  assert.equal(await app.vault.get(ref), FAKE_KEY);

  const replace = formOf({ stored });
  const input = () => replace.inputs().find(n => n.props.id === "id-base")!;
  input().props.onChange({ target: { value: "" } });
  input().props.onChange({ target: { value: address } });
  await replace.submit();
  const change = replace.calls[0]!;
  assert.equal(change.body.replaceBaseUrl, true);
  assert.equal(Object.hasOwn(change.body, "baseUrlWarning"), false);
  assert.equal((await api.post(change.path, change.body)).status, 200);
  assert.equal(JSON.parse(readStored().profile).options.baseUrl, address);
  assert.equal(readStored().key_ref, null);
});

test("O2 empty required model name reports a field error before sending", async () => {
  const f = formOf();
  assert.equal(f.inputs().find((n) => n.type === "form")!.props.noValidate, true);
  f.inputs().find((n) => n.props.id === "id-name")!.props.onChange({ target: { value: "" } });
  await f.submit();
  assert.equal(f.calls.length, 0);
  assert.equal(f.inputs().find((n) => n.props.id === "id-name")!.props["aria-invalid"], true);
  assert.ok(f.inputs().some((n) => n.props.id === "id-name-error" && n.props.role === "alert"));
});

function pageOf(data: unknown, role: string | null, delError?: Error) {
  const created: unknown[][] = [];
  const mod = loadUi("pages/brains.tsx", "", {
    "@/lib/brains": brains,
    "@/lib/api": { enc: encodeURIComponent, post: async () => ({}), del: async () => { if (delError) throw delError; return {}; } },
    "@/lib/store": { useStore: () => (role === null ? null : { person: { role } }), sessionStore: {}, bumpChange() {}, openCreate: (...a: unknown[]) => created.push(a) },
    "@/hooks/use-api": { useApi: () => ({ data, error: null, reload() {} }) },
    "@/components/common": {
      ...settingsFrame,
      ...Object.fromEntries(["ActionButton", "ErrorState", "PageSkeleton", "StateBadge", "Tone"].map((k) => [k, k])),
      PageHeader: ({ title, description, actions }: Record<string, unknown>) => ({ type: "header", props: {}, children: [title, description, actions] }),
      EmptyState: ({ title, hint, action }: Record<string, unknown>) => ({ type: "empty", props: {}, children: [title, hint, action] }),
      // ORB-325: 머리 「두뇌 더하기」의 꺼진 이유 줄이 버튼 곁 Why 로 옮겨 왔다 - 진짜처럼 이유가 없으면 그리지 않는다
      Why: ({ why, id }: Record<string, unknown>) => (why ? { type: "p", props: { id }, children: [why] } : null),
    },
  });
  const tree = mod.exports.BrainsPage() as Node;
  const all = nodes(tree);
  const press = (label: RegExp) => all.find((n) => (n.type === "Button" || n.type === "ActionButton") && label.test(text(n)));
  return { tree, all, press, created, html: text(tree) };
}
const ACT = [/고치기/, /지우기/];

test("ORB-195-UI reject: owner 가 아니면 만들기·고치기·지우기가 비활성 + 이유 한 줄", () => {
  for (const role of ["viewer", "approver", null]) {
    const p = pageOf({ brains: [brain({ name: "a", auth: { mode: "cli-login" } })] }, role);
    for (const l of [...ACT, /모델 추가/]) {
      const b = p.press(l)!;
      assert.equal(b.props.disabled, true, String(l));
      assert.equal(b.props.title, brains.OWNER_ONLY_REASON);
    }
    assert.ok(p.html.includes(brains.OWNER_ONLY_REASON));
    // ORB-244(B-45): 연결 확인은 서버가 전체 owner·approver 만 받는다(mustApprove(null)) - viewer·로그인 없음은 꺼짐 + 이유, approver 는 켜짐.
    const probe = p.press(/연결 확인/)!;
    if (role === "approver") assert.notEqual(probe.props.disabled, true, "approver 의 연결 확인은 막지 않는다");
    else {
      assert.equal(probe.props.disabled, true, `${role}: 연결 확인이 켜져 있다`);
      // ORB-537-10: viewer 는 줄마다 같은 이유를 쓰지 않고 머리의 이유 한 줄(brain-add-why)을 가리킨다. 그 밖은 버튼 아래 한 줄(ORB-302)
      if (role === "viewer") { assert.equal(probe.props["aria-describedby"], "brain-add-why"); assert.ok(p.all.some((n) => (n.props as Record<string, unknown> | undefined)?.id === "brain-add-why" && text(n) === brains.OWNER_ONLY_REASON), "가리키는 이유 줄이 없다"); }
      else assert.ok(probe.props.disabledReason, "꺼진 이유가 없다");
    }
  }
});

test("ORB-195-UI owner 면 버튼이 살아 있고 고치기는 그 모델로 연다", () => {
  const p = pageOf({ brains: [brain({ name: "a", auth: { mode: "cli-login" } })] }, "owner");
  for (const l of [...ACT, /모델 추가/]) assert.equal(p.press(l)!.props.disabled, false, String(l));
  assert.equal(p.html.includes(brains.OWNER_ONLY_REASON), false);
  p.press(/고치기/)!.props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.created.at(-1))), ["brain", { edit: "a" }]);
});

test("ORB-195-UI 샌드박스 저장도 고치기라서 owner 만, 화면용 칸은 보내지 않는다", () => {
  const b = brain({ name: "c", kind: "codex", auth: { mode: "cli-login" } });
  assert.equal(pageOf({ brains: [b], platform: "win32" }, "viewer").press(/샌드박스 저장/)!.props.disabled, true); // 칸은 Windows 에서만(ORB-241)
  assert.match(ui("pages/brains.tsx"), /post\("\/api\/brains", \{ \.\.\.storedProfile\(b\), windowsSandbox \}\)/);
});

test("ORB-241 렌더: 맥·리눅스·모름에선 Windows 샌드박스 칸이 없고, Windows 에선 쉬운 말 선택지로 보이며, 격리 약함 표지는 어느 OS 든 보인다", () => {
  const b = brain({ name: "c", kind: "codex", auth: { mode: "cli-login" } });
  for (const platform of ["darwin", "linux", undefined]) {
    const html = pageOf({ brains: [b], ...(platform ? { platform } : {}) }, "owner").html;
    assert.doesNotMatch(html, /Windows 샌드박스/, String(platform));
    assert.doesNotMatch(html, /샌드박스 저장/, String(platform));
  }
  const win = pageOf({ brains: [b], platform: "win32" }, "owner").html;
  assert.match(win, /Windows 샌드박스/);
  assert.match(win, /관리자 설정 없이\(격리 약함\)/);
  assert.doesNotMatch(win, />unelevated</, "영어 원문 선택지가 보인다");
  const weak = brain({ name: "w", kind: "codex", auth: { mode: "cli-login" }, windowsSandbox: "unelevated" });
  for (const platform of ["darwin", "win32"]) assert.match(pageOf({ brains: [weak], platform }, "owner").html, /격리 약함\(관리자 설정 없는 codex Windows 샌드박스\)/, platform);
});

test("ORB-195-UI 목록 줄: 키 상태를 글·기호로, 확인 불가는 있음이 아니다", () => {
  const html = pageOf({ brains: [brain({ auth: { mode: "vault-key" }, keyPresent: null })] }, "owner").html;
  assert.match(html, /API 키 · 시크릿 저장소/);
  assert.match(html, /키 확인 불가/);
  assert.doesNotMatch(html, /키 있음/);
  assert.match(pageOf({ brains: [brain({ auth: { mode: "vault-key" }, keyPresent: true })] }, "owner").html, /키 있음/);
  assert.doesNotMatch(pageOf({ brains: [brain({ auth: { mode: "cli-login" }, keyPresent: true })] }, "owner").html, /키 있음/);
});

test("ORB-195-UI unsupported 모델은 안내와 지우기만", () => {
  const p = pageOf({ brains: [brain({ name: "old", kind: "gone", unsupported: true })] }, "owner");
  assert.match(p.html, /더 지원하지 않는 종류예요 - 지우고 새로 만들어 주세요/);
  const pressable = p.all.filter((n) => n.type === "Button" || n.type === "ActionButton").map(text);
  assert.deepEqual(pressable.filter((t) => !/모델 추가/.test(t)).map((t) => t.trim()), ["지우기"]);
});

test("ORB-195-UI 빈 목록: 안내 + 만들기 버튼 하나, 깨진 응답은 빈 목록으로 보이지 않는다", () => {
  const p = pageOf({ brains: [] }, "owner");
  assert.match(p.html, /아직 모델이 없어요/);
  assert.match(p.html, /에이전트가 쓸 AI/);
  assert.ok(p.press(/모델 추가/));
  assert.equal(p.all.filter((n) => n.type === "Button" && /모델 추가/.test(text(n))).length, 1);
  const broken = pageOf({ nope: true }, "owner");
  assert.doesNotMatch(broken.html, /아직 모델이 없어요/);
  assert.equal(broken.tree.type, "ErrorState");
});

test("ORB-195-UI 화면 설명에 옛 모델 이름이 없고 fake 는 서버가 줄 때만 보인다", () => {
  assert.doesNotMatch(ui("pages/brains.tsx"), /b\.kind === "fake"|kind: "fake"/);
  assert.doesNotMatch(pageOf({ brains: [] }, "owner").html, /가짜/);
  assert.match(pageOf({ brains: [brain({ kind: "fake", auth: { mode: "cli-login" } })] }, "owner").html, /시험용 모델/); // #436: 서버 이름표(시험용 모델(실제 모델 아님))와 같은 말
});

test("ORB-195-UI 지우기는 확인창을 거치고 서버 거절 문장을 ActionButton 알림에 맡긴다", async () => {
  const p = pageOf({ brains: [brain({ name: "a", auth: { mode: "cli-login" } })] }, "owner");
  const del = p.press(/지우기/)!;
  assert.ok(del.props.confirm, "확인창");
  assert.equal(del.props.danger, true);
  // ORB-320 12: 지운 뒤 카드가 조용히 사라지지 않게 성공 알림(거절 문장은 그대로 ActionButton 실패 알림)
  assert.equal(del.props.ok, "지웠어요: a", "지운 뒤 알림이 없다");
  const refused = pageOf({ brains: [brain({ name: "a", auth: { mode: "cli-login" } })] }, "owner", Object.assign(new Error("요청 실패(409)"), { status: 409 }));
  await assert.rejects(refused.press(/지우기/)!.props.onAct(), /쓰는 에이전트가 있어/);
});

function agentFormOf(list: Record<string, unknown>) {
  const mod = loadUi("components/create-dialogs.tsx", "\nexport { CreateBody };", {
    "@/hooks/use-api": { useApi: (p: string | null) => ({ data: p === "/api/brains" ? list : undefined, error: null, reload() {} }) },
    "@/hooks/use-directory": { useDir: () => ({ ready: true, projects: [{ id: "p1", name: "프로젝트" }], agents: [] }) },
    "@/lib/labels": { MODE: {}, ROLE: { lead: "담당" }, WORK_KIND: {} },
    "@/lib/brains": brains,
    "@/lib/clarify": clarify, // 「만들기」 막기 판정은 진짜(ORB-312 - blockWhy 를 부른다)
    "@/lib/api": { post: async () => ({}) },
    // 만들기 양식은 로그인한, 그 일을 할 수 있는 사람에게만 그려진다(ORB-244) - 여기서는 전체 owner.
    "@/lib/store": { bumpChange() {}, closeCreate() {}, createStore_: {}, toast() {}, useStore: () => ({ person: { id: "me", role: "owner" } }) },
  });
  const tree = mod.exports.CreateBody({ kind: "agent", preset: {} }) as Node;
  const form = nodes(tree).find((n) => n.type === "SpecForm")!;
  const field = (form.props.fields as { name: string; options: [string, string][]; value: string }[]).find((f) => f.name === "brain")!;
  return { tree, form, field };
}

// ORB-312 3: 기본값은 '서버 목록의 첫 두뇌'가 아니라 역할(기본 담당)에 맞는 두뇌 - 쓰기 가능하고 연결 확인을 통과한 것. 맞는 게 없으면 비우고 '두뇌를 고르세요'.
test("ORB-195-UI 에이전트 만들기: 기본값은 역할에 맞는(쓰기 가능·연결 확인된) 첫 모델이고 unsupported 는 고를 수 없다", () => {
  const ok = { status: "pass", at: "2026-11-16T00:00:00Z" };
  const { field, tree, form } = agentFormOf({ brains: [{ name: "old", label: "옛", unsupported: true, permission: "workspace-write", lastProbe: ok }, { name: "ro", label: "읽기만", permission: "read-only", lastProbe: ok }, { name: "mine", label: "내 모델", permission: "workspace-write", lastProbe: ok }, { name: "two", label: "둘" }] });
  assert.equal(field.value, "mine");
  // '두뇌를 고르세요'는 늘 맨 앞 - 창을 연 채 목록이 다시 읽혀도 빈 상태가 칸에 그대로 보인다(Codex r1)
  const opts = JSON.parse(JSON.stringify(field.options)) as [string, string][];
  assert.deepEqual(opts[0], ["", "모델을 고르세요"]);
  assert.deepEqual(opts.slice(1).map((o) => o[0]), ["ro", "mine", "two"]);
  // ORB-320 2: 이름표는 '이름 · 종류 · 로그인 · 모델' 한 꼴 - 이름을 두 번 쓰지 않는다.
  // ORB-363: 고르는 줄에는 이름만(긴 글이 칸에서 잘렸다), 그 한 꼴은 칸 아래 도움말 한 줄(pick)로 옮겼다.
  const pick = (field as unknown as { pick: (v: string) => unknown }).pick;
  for (const [n, l] of opts.slice(1)) {
    assert.equal(l, n, "고르는 줄에 이름 말고 긴 글이 있다");
    const help = text(pick(n));
    assert.ok(help.startsWith(`${n} · `), help);
    assert.doesNotMatch(help, / - /, help);
    assert.equal(help.split(n).length - 1, 1, `이름을 두 번 썼다: ${help}`);
  }
  assert.doesNotMatch(text(tree), /먼저 모델을 연결해 주세요/);
  const none = agentFormOf({ brains: [{ name: "ro", label: "읽기만", permission: "read-only", lastProbe: ok }, { name: "two", label: "둘" }] }).field;
  assert.equal(none.value, "", "맞는 모델이 없는데 첫 모델로 잡았다");
  // 「만들기」: 빈 값·지금 목록에 없는 이름이면 이유와 함께 꺼지고, 목록에 있는 두뇌면 켜진다(보이는 값 = 보내는 값)
  const why = form.props.blockWhy as (v: Record<string, string | boolean>) => string | null;
  const base = { role: "reviewer", projectId: "" };
  assert.equal(why({ ...base, brain: "" }), brains.AGENT_PICK_BRAIN);
  assert.equal(why({ ...base, brain: "gone" }), brains.AGENT_PICK_BRAIN, "목록에서 사라진 모델로 보낸다");
  assert.equal(why({ ...base, brain: "old" }), brains.AGENT_PICK_BRAIN, "지원 끝난 모델로 보낸다");
  assert.equal(why({ ...base, brain: "two" }), null);
});

test("ORB-195-UI reject: 고를 모델이 없으면 안내·링크를 보이고 만들기를 막는다", async () => {
  for (const list of [{ brains: "깨짐" }, { brains: [] }, { brains: [{ name: "old", label: "옛", unsupported: true }] }]) {
    const { field, form } = agentFormOf(list);
    assert.equal(field.value, "");
    const submitted: unknown[] = [];
    const { exports } = loadUi("components/spec-form.tsx", "", { "@/components/common": fieldParts });
    const rendered = exports.SpecForm({
      ...form.props,
      onSubmit: (values: unknown) => { submitted.push(values); },
    }) as Node;
    assert.match(text(rendered), /먼저 모델을 연결해 주세요/);
    const link = nodes(rendered).find((n) => n.type === "a" && n.props.href === "#/brains");
    assert.ok(link);
    assert.equal(text(link), brains.BRAIN_LINK);
    const submit = nodes(rendered).find((n) => n.type === "Button" && n.props.type === "submit");
    assert.ok(submit);
    assert.equal(submit.props.disabled, true);
    await rendered.props.onSubmit({ preventDefault() {} });
    assert.deepEqual(submitted, [], "꺼진 양식이 제출됐다");
    await assert.rejects(form.props.onSubmit({ name: "x" }), /먼저 모델을 연결해 주세요/);
  }
});

// ── 덧붙임 1: 두뇌 고르기 세 곳 ──

const reader = (data: unknown) => ({ useApi: () => ({ data, error: null, loading: data === undefined, reload() {} }) });

function observeLauncher(data: unknown, isOwner = true) {
  const sent: unknown[] = [];
  const mod = loadUi("pages/observe-template.tsx", "\nexport { DraftLauncher };", {
    "@/lib/brains": brains,
    "@/hooks/use-api": reader(data),
    "@/lib/api": { enc: encodeURIComponent, post: async (_p: string, b: unknown) => { sent.push(JSON.parse(JSON.stringify(b))); return {}; } },
  });
  const render = () => { mod.rewind(); return mod.exports.DraftLauncher({ sourceId: "s", isOwner }) as Node; };
  const select = () => nodes(render()).find((n) => n.props["aria-label"] === "템플릿 제안 모델")!;
  const start = () => nodes(render()).find((n) => n.type === "ActionButton")!;
  return { render, select, start, sent, options: () => nodes(select()).filter((n) => n.type === "NativeSelectOption" && n.props.value !== "") };
}

test("ORB-195-UI 템플릿 제안: 조건에 맞는 첫 모델이 기본이고 이름에 기대지 않으며 고른 이름을 늘 보낸다", async () => {
  const f = observeLauncher({ brains: [brain({ name: "claude-review", kind: "hermes" }), brain({ name: "mine", kind: "claude-code" }), brain({ name: "two", kind: "claude-code" })] });
  assert.equal(f.select().props.value, "mine", "이름이 claude-review 여도 종류가 안 맞으면 고르지 않는다");
  await f.start().props.onAct();
  assert.deepEqual(f.sent, [{ brain: "mine" }]);
  f.select().props.onChange({ target: { value: "two" } });
  await f.start().props.onAct();
  assert.deepEqual(f.sent.at(-1), { brain: "two" });
});

test("ORB-195-UI reject: 템플릿 제안에 맞는 모델이 없으면 고를 수 없고 무엇이 필요한지 보인다", () => {
  for (const list of [[], [brain({ kind: "hermes" })], [brain({ kind: "claude-code", unsupported: true })]]) {
    const f = observeLauncher({ brains: list });
    assert.equal(f.select().props.disabled, true);
    assert.equal(f.select().props.value, "");
    assert.equal(f.start().props.disabled, true, "요청을 보낼 수 없다");
    assert.match(text(f.render()), /쓸 수 있는 모델이 없어요 - Claude Code·Codex·API 모델/);
    assert.equal(nodes(f.render()).find((n) => n.type === "a")?.props.href, "#/brains");
  }
});

test("ORB-195-UI 템플릿 제안: 옛 종류는 목록에 없고, 조건이 안 맞는 모델은 이유와 함께 막힌다", () => {
  const f = observeLauncher({ brains: [brain({ name: "old", kind: "claude-code", unsupported: true }), brain({ name: "hx", kind: "hermes", label: "H" }), brain({ name: "ok", kind: "claude-code", label: "K" }), brain({ name: "cx", kind: "codex", label: "C" }), brain({ name: "api", kind: "orbit", label: "A" })] });
  assert.deepEqual(f.options().map((o) => o.props.value), ["hx", "ok", "cx", "api"]);
  assert.equal(f.options()[0]!.props.disabled, true);
  assert.match(text(f.options()[0]), /쓸 수 없는 종류/);
  for (const o of f.options().slice(1)) {
    assert.equal(o.props.disabled, false, `ORB-234: ${o.props.value} 는 도구 없이 대화할 수 있다`);
    assert.doesNotMatch(text(o), /쓸 수 없는 종류/);
  }
});

test("ORB-195-UI 템플릿 제안: 아직 못 읽었을 때는 없다고 단정하지 않는다", () => {
  assert.doesNotMatch(text(observeLauncher(undefined).render()), /필요해요/);
});

test("ORB-195-UI 템플릿 제안: 사라진 모델을 고른 채로 두지 않는다", () => {
  const f = observeLauncher({ brains: [brain({ name: "ok", kind: "claude-code" })] });
  f.select().props.onChange({ target: { value: "gone" } });
  assert.equal(f.select().props.value, "ok");
});

function skillLauncher(data: unknown) {
  const mod = loadUi("pages/skill-draft.tsx", "", {
    "@/lib/brains": brains,
    "@/hooks/use-api": reader(data),
    "@/hooks/use-directory": { useDir: () => ({ projects: [] }) },
    "@/lib/project-pick": { keepDefaultProject: (c: string) => c },
    "@/lib/api": { enc: encodeURIComponent, post: async () => ({}) },
    "@/lib/form-why": formWhy, // ORB-265: 꺼진 버튼의 이유
    "@/lib/permissions": permissions,
  });
  const tree = mod.exports.DraftLauncher({ readOnly: false, isOwner: true }) as Node;
  return { tree, select: nodes(tree).find((n) => n.props["aria-label"] === "만들기 모델")!, start: nodes(tree).find((n) => n.type === "ActionButton")! };
}

test("ORB-195-UI 스킬 만들기: 옛 종류를 빼고 쓸 수 있는 첫 모델이 기본이며 고른 이름을 보낸다", () => {
  const f = skillLauncher({ brains: [brain({ name: "old", unsupported: true }), brain({ name: "mine", kind: "codex" })] });
  assert.equal(f.select.props.value, "mine");
  assert.deepEqual(nodes(f.select).filter((n) => n.type === "NativeSelectOption").map((o) => o.props.value), ["mine"]);
  assert.equal(f.start.props.freeze().brain, "mine");
  assert.equal(f.start.props.disabled, false);
  assert.doesNotMatch(text(f.tree), /모델을 연결해/);
});

test("ORB-195-UI reject: 스킬 만들기에 쓸 모델이 없으면 고를 수 없고 모델부터 만들라고 한다", () => {
  for (const list of [[], [brain({ name: "old", unsupported: true })]]) {
    const f = skillLauncher({ brains: list });
    // ORB-329 10·11: 고를 것이 없으면 이름 없는 빈 고르기 칸을 그리지 않고, 버튼 아래 '골라 주세요'를 또 쓰지 않는다
    assert.equal(f.select, undefined, "고를 모델이 없는데 빈 고르기 칸이 있다");
    assert.equal(f.start.props.disabled, true);
    assert.equal(f.start.props.disabledReason, null);
    assert.doesNotMatch(text(f.tree), /골라 주세요/);
    assert.match(text(f.tree), /먼저 모델을 연결해 주세요/);
    assert.equal(nodes(f.tree).find((n) => n.type === "a")?.props.href, "#/brains");
  }
  assert.doesNotMatch(text(skillLauncher(undefined).tree), /모델을 연결해/, "아직 못 읽음은 모름");
});

test("ORB-195-UI 스킬 시험·채점 모델도 쓸 수 있는 목록에서 고르고 고른 이름을 보낸다", () => {
  const s = ui("pages/skill-draft.tsx");
  assert.match(s, /const chosenTest = pickBrain\(testBrain, usable\);/);
  assert.match(s, /\{ testBrain: chosenTest, gradeBrain: chosenGrade \}/);
  assert.match(s, /!chosenTest \|\| !chosenGrade/);
  assert.doesNotMatch(s, /brains\.data\?\.brains/);
});

function orbLook(data: unknown, agentBrain: string) {
  const mod = loadUi("pages/org.tsx", "\nexport { OrbLookEditor };", {
    "@/lib/brains": brains,
    "@/hooks/use-api": reader(data),
    "@/hooks/use-directory": { useDir: () => ({ moodOf: () => "idle" }) },
    "@/lib/api": { enc: encodeURIComponent },
  });
  const tree = mod.exports.OrbLookEditor({ agent: { id: "a", brain: agentBrain, look: null }, canManage: true, refresh() {} }) as Node;
  const all = nodes(tree);
  const select = all.find((n) => n.type === "NativeSelect" && n.props.id === "orb-brain");
  assert.ok(select);
  return { tree, options: nodes(select).filter((n) => n.type === "NativeSelectOption"), ask: all.find((n) => n.type === "Button" && /모델에게 위임/.test(text(n)))! };
}

test("ORB-195-UI 오브 꾸미기: 옛 종류는 고를 수 없고, 맞는 모델이 없으면 템플릿 제안과 같은 말로 안내한다", () => {
  const some = orbLook({ brains: [brain({ name: "old", kind: "claude-code", unsupported: true }), brain({ name: "ok", kind: "claude-code", label: "K" })] }, "ok");
  assert.deepEqual(some.options.map((o) => o.props.value), ["", "ok"]);
  assert.doesNotMatch(text(some.tree), /쓸 수 있는 모델이 없어요/);
  for (const list of [[], [brain({ name: "cx", kind: "hermes" })]]) {
    const none = orbLook({ brains: list }, "cx");
    assert.match(text(none.tree), /쓸 수 있는 모델이 없어요 - Claude Code·Codex·API 모델/);
    assert.equal(nodes(none.tree).find((n) => n.type === "a")?.props.href, "#/brains");
  }
});

test("ORB-195-UI 오브 꾸미기: 에이전트 모델이 옛 종류이거나 지워졌으면 기본 선택이 막힌다", () => {
  const list = { brains: [brain({ name: "ok", kind: "claude-code" }), brain({ name: "old", kind: "claude-code", unsupported: true })] };
  for (const agentBrain of ["old", "gone"]) assert.equal(orbLook(list, agentBrain).options[0]!.props.disabled, true, agentBrain);
  assert.equal(orbLook(list, "ok").options[0]!.props.disabled, false);
  assert.equal(orbLook(undefined, "x").options[0]!.props.disabled, false, "아직 못 읽음은 서버가 판정");
});

test("ORB-195-UI canBlockTools·pickBrain", () => {
  assert.equal(brains.canBlockTools(brain({ kind: "claude-code" })), true);
  assert.equal(brains.canBlockTools(brain({ kind: "fake" })), true);
  for (const kind of ["codex", "orbit", "모름"]) assert.equal(brains.canBlockTools(brain({ kind })), false, kind);
  assert.equal(brains.canBlockTools(brain({ kind: "claude-code", unsupported: true })), false);
  // ORB-234: 도구 없이 대화(틀 제안·진단·오브 꾸미기) 판정은 canChatWithoutTools - Codex·API 두뇌도 쓸 수 있다
  for (const kind of ["claude-code", "codex", "orbit", "fake"]) assert.equal(brains.canChatWithoutTools(brain({ kind })), true, kind);
  for (const kind of ["hermes", "모름"]) assert.equal(brains.canChatWithoutTools(brain({ kind })), false, kind);
  assert.equal(brains.canChatWithoutTools(brain({ kind: "codex", unsupported: true })), false);
  const list = [brain({ name: "a" }), brain({ name: "b" })];
  assert.equal(brains.pickBrain("b", list), "b");
  assert.equal(brains.pickBrain("", list), "a");
  assert.equal(brains.pickBrain("gone", list), "a");
  assert.equal(brains.pickBrain("a", []), "");
});

test("ORB-195-UI 모델 이름을 ui/src 에 박아 두지 않고 종류 조건은 lib/brains.ts 한 곳에만 있다", () => {
  for (const f of walkFiles(uiDir)) {
    if (!/\.tsx?$/.test(f)) continue;
    const s = readFileSync(f, "utf8");
    assert.doesNotMatch(s, /claude-review|codex-review/, f);
    assert.doesNotMatch(s, /\.name\s*===\s*["'](fake|claude|codex)/, f);
    if (!f.endsWith("brains.ts")) assert.doesNotMatch(s, /\["claude-code",\s*"fake"\]/, f);
  }
});

function orgOf() {
  return loadUi("pages/org.tsx", "\nexport { NodeCard };", {
    "@/lib/brains": brains,
    "@/hooks/use-directory": { useDir: () => ({ moodOf: () => "idle", projectOf: () => null }), MOOD_TEXT: { idle: "대기" } },
    "@/components/mascot": { Mascot: "Mascot", paletteOf: () => ({}) },
    // ORB-510 R10: org.tsx 가 모듈 첫 줄에서 공용 상태 표(SHARED_STATUS)를 펼친다
    "@/lib/labels": { roleName: labels.roleName, SHARED_STATUS: labels.SHARED_STATUS },
    "@/lib/api": { enc: encodeURIComponent },
    "@/lib/store": {},
    "@/hooks/use-api": {},
  }).exports;
}

test("ORB-195-UI 에이전트 줄: 목록을 제대로 읽었을 때만 다시 고르라고 한다", () => {
  const { brainGone } = brains;
  assert.equal(brainGone({ brains: [{ name: "a" }] }, "a"), false);
  assert.equal(brainGone({ brains: [{ name: "a" }] }, "b"), true, "지워짐");
  assert.equal(brainGone({ brains: [] }, "b"), true);
  assert.equal(brainGone({ brains: [{ name: "a", unsupported: true }] }, "a"), true, "옛 모델");
  assert.equal(brainGone(undefined, "a"), false, "아직 못 읽음은 모름");
  assert.equal(brainGone({}, "a"), false, "깨진 응답은 모름");
  assert.equal(brainGone({ brains: "x" }, "a"), false);
});

test("ORB-195-UI 에이전트 줄과 상세에 안내가 그려진다", () => {
  const { NodeCard } = orgOf();
  const n = { id: "1", name: "담당", role: "lead", title: null, projectId: null, brain: "gone", holds: [], status: "active", reports: [], look: null };
  const activity = { activityByAgent: new Map(), connected: false };
  assert.match(NodeCard({ n, brains: { brains: [{ name: "x" }] }, ...activity }).props.meta, /모델을 다시 골라 주세요/);
  assert.doesNotMatch(NodeCard({ n, brains: undefined, ...activity }).props.meta, /모델을 다시 골라 주세요/);
  assert.match(ui("pages/org.tsx"), /brainGone\(brainList\.data, a\.brain\) && /);
});

test("ORB-195-UI 모델 바꾸기 목록에서 unsupported 는 빠진다", () => {
  assert.match(ui("pages/org.tsx"), /const brains = pickableBrains\(list\.data\);/);
});

test("ORB-195-UI 모델 응답 판정은 lib/brains.ts 한 곳에서만 - 화면 파일이 칸을 직접 읽지 않는다", () => {
  for (const f of ["components/create-dialogs.tsx", "pages/org.tsx", "pages/brains.tsx", "components/brain-dialog.tsx"]) assert.doesNotMatch(ui(f), /\.unsupported|\.retired !==|login\.status|login\.authMethod|\.keyEnv\b|\.auth\b|\.keyPresent\b/, f);
});
