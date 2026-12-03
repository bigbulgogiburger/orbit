import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test, { after } from "node:test";
import * as confirmLib from "../../ui/src/lib/confirm.ts";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as brainsLib from "../../ui/src/lib/brains.ts";
import * as setupLib from "../../ui/src/lib/setup.ts";
import { roleName, SHARED_STATUS } from "../../ui/src/lib/labels.ts";
import { permissions, permitMock } from "../helpers/permit-mock.ts";
import { connectPasteMock } from "../helpers/connect-paste-mock.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import type { Agent } from "../../src/org/agents.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);
const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");

// Same esbuild + actual JSX rendering pattern as template-ui.test.ts.
// Data hooks and shared visual components are fixtures; the page conditions remain real.
function screen(file: string, name: string, props: Record<string, unknown>, data: Record<string, unknown> = {}, states: unknown[] = []) {
  const raw = readFileSync(new URL(`../../ui/src/${file}`, import.meta.url), "utf8");
  const extras = file === "components/create-dialogs.tsx" ? "\nexport { CreateBody };" : "";
  const module = { exports: {} as Record<string, any> };
  let stateIndex = 0;
  const part = ({ children, title, description }: any) => React.createElement("div", {}, title, description, children);
  const parts = new Proxy({
    KV: ({ rows }: any) => React.createElement("dl", {}, rows.map(([key, value]: any) => React.createElement("div", { key }, React.createElement("dt", {}, key), React.createElement("dd", {}, value)))),
    // ORB-367 공용 칸 - 이름 · 칸 · (오류 또는 도움말) 차례로
    Field: ({ label, help, error, children }: any) => React.createElement("div", {}, React.createElement("label", {}, label), children, error ?? help),
  } as Record<string, unknown>, { get: (o, key: string) => o[key] ?? part });
  const dir = { ready: true, projects: [], agents: [], moodOf: () => "idle", projectOf: () => null };
  const noOp = () => {};
  runInNewContext(transformSync(raw + extras, { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
    module, exports: module.exports,
    require(key: string) {
      if (key === "react") return { ...React, useState: (init: any) => {
        const index = stateIndex++;
        return [index in states ? states[index] : typeof init === "function" ? init() : init, noOp];
      } };
      if (key === "@/components/common" || key.startsWith("@/components/ui/")) return parts;
      // 칸 이름과 칸 아래 도움말(hint)까지 - 체크 상자 두 개의 '담당 에이전트만' 말이 도움말에 있다(ORB-363)
      if (key === "@/components/spec-form") return { SpecForm: ({ fields }: any) => React.createElement("form", {}, fields.map((f: any) => React.createElement("label", { key: f.name }, f.label, f.hint ? ` (${f.hint})` : null))) };
      if (key === "@/lib/setup") return setupLib; // 순수 함수·문구 표 - 진짜를 쓴다
      if (key === "@/components/mascot") return { Mascot: () => null, paletteOf: () => ({ deep: "blue" }) };
      if (key === "@/hooks/use-directory") return { useDir: () => dir, MOOD_TEXT: { idle: "대기" } };
      if (key === "@/hooks/use-api") return { useNow: () => Date.now(), useApi: (path: string) => ({ data: data[path] ?? (path === "/api/brains" ? { brains: [] } : undefined), reload: noOp }) };
      if (key === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (key === "@/lib/store") return { useStore: () => ({ person: { role: "owner" } }), sessionStore: {}, bumpChange: noOp };
      if (key === "@/lib/permissions") return permissions;
      if (key === "@/hooks/use-permit") return permitMock({ useStore: () => ({ person: { role: "owner" } }) }, { useDir: () => dir });
      if (key === "@/lib/api") return { enc: encodeURIComponent };
      if (key === "@/lib/brains") return brainsLib;
      if (key === "@/lib/confirm") return confirmLib; // 확인창 문구는 순수 함수 - 진짜를 쓴다(ORB-251)
      if (key === "@/lib/labels") return { ROLE: {}, MODE: {}, WORK_KIND: {}, BRAIN_KIND: {}, roleName, SHARED_STATUS }; // ORB-510 R10: org.tsx 가 모듈 첫 줄에서 공용 상태 표를 펼친다
      if (key === "cn") return { cn: () => "" };
      if (key === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (key === "@/pages/observe-template") return { CLOUD_CLI: {}, CLOUD_NAMES: {} };
      if (key === "@/components/observe-metrics") return new Proxy({ // 수치 감시 칸(ORB-346)은 대역, 기본값은 진짜와 같은 모양
        defaultMetrics: () => ({ enabled: true, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 }),
      } as Record<string, unknown>, { get: (o, k: string) => o[k] ?? part });
      if (key === "@/components/connect-paste") return connectPasteMock;
      if (key.startsWith("@/")) return parts;
      if (key.endsWith("orb-look.ts")) return { parseOrbLook: () => null };
      return req(key);
    },
  });
  return renderToStaticMarkup(React.createElement(module.exports[name], props));
}

const notice = /진단하면 가린 로그 일부가 모델\(Claude Code·Codex 등\)을 거쳐 그 모델 제공자에게 가요/;

test("ORB-152 manual diagnosis shows provider disclosure next to actual diagnostic action", () => {
  const html = screen("pages/observe.tsx", "ObservationNote", { workId: "work" }, {
    "/api/observe/work/work": { incident: { count: 1, routeReason: "담당", firstAt: "처음", lastAt: "마지막", snippet: "가린 로그" },
      sources: [{ id: "source", name: "소스" }], diagnoses: [], actions: [], executions: [] },
  });
  assert.match(html, notice);
  assert.match(html, /소스<!-- --> 진단|소스 진단/);
});

test("ORB-152 auto diagnosis choice shows provider disclosure in the source form", () => {
  const src = (file: string) => readFileSync(new URL(`../../ui/src/pages/${file}`, import.meta.url), "utf8");
  for (const [file, field] of [["observe-wizard.tsx", "select"], ["observe-cloud-add.tsx", "choice"]] as const) {
    const form = src(file);
    const choice = form.slice(form.indexOf(`{${field}("auto", "진단 시작"`));
    assert.ok(choice.startsWith(`{${field}("auto", "진단 시작"`));
    assert.match(choice, /\["on", "무인 실행 조건이 있으면 새 에러를 볼 때 자동 진단"\]/);
    const end = choice.indexOf(notice.exec(choice)?.[0] ?? "missing");
    assert.ok(end !== -1 && end < 250, "공개 안내가 자동 진단 칸에 보여요");
  }
});

test("ORB-160 source form keeps visible server guidance readable and folds the optional comparison", () => {
  const src = (file: string) => readFileSync(new URL(`../../ui/src/${file}`, import.meta.url), "utf8");
  assert.match(src("lib/connect-steps.ts"), /처음 붙는 서버라서 맞는 서버인지 한 번만 확인해요\. 다음부터는 묻지 않아요\./);
  const wizard = src("pages/observe-wizard.tsx");
  assert.match(wizard, /detail: mismatch \? "[^"]+" : row\.next,[\s\S]*<FingerprintMatch/);
  assert.match(wizard, /needsVault && !vault\?\.ok \?/);
  assert.match(src("components/fingerprint-match.tsx"), /<details className="space-y-2">\s*<summary[^>]*>더 확실히 확인하기 \(선택\)/);
});

test("ORB-153 create labels automatic pickup as project lead only and start as the assignee's setting", () => {
  const html = screen("components/create-dialogs.tsx", "CreateBody", { kind: "agent", preset: {} });
  // ORB-363 덧붙임: 말을 쉽게 바꿨다(첫째는 시작 전에 승인을 묻고, 둘째는 승인을 건너뛴다 · 실행 조건·예산은 그대로).
  assert.match(html, /새 이슈를 스스로 가져와요 - 시작하기 전에 승인을 물어요/);
  assert.match(html, /승인 없이 바로 시작해요 - 실행 조건과 예산은 그대로 지켜요/);
  // 리뷰 H-1·PINT-3: 서버 사실대로 - 스스로 가져오기만 담당 에이전트만 효과가 있고(pickupProject 는 리드만),
  // 바로 시작은 담당이 가져온 이슈를 맡은 에이전트의 설정으로 정한다(start-card 일꾼이 pickupWorker 의 autoStart 를 읽는다).
  assert.equal(html.split("담당 에이전트만").length - 1, 1, "스스로 가져오기에만 '담당 에이전트만'이 붙어야 한다");
  assert.match(html, /새 이슈를 스스로 가져와요[^(]*\(담당 에이전트만 작동하는 설정이에요\.\)/); // ORB-432: '효과' → '작동'
  assert.match(html, /그 이슈를 맡은 에이전트\(담당 자신이나 담당의 직속\)의 이 설정으로 정해요/);
  // 바로 시작은 결정 권한(approver·owner)이 있는 사람이 Orbit 에서 만든 이슈만 - 그 밖(트래커 포함)은 승인을 묻는다(autoStartSource)
  assert.match(html, /Orbit 에서 결정 권한이 있는 사람이 만든 이슈만 바로 시작하고, 그 밖의 이슈\(트래커에서 가져온 것 포함\)는 승인을 물어요/);
});

function agentScreen(role: string, enabled: boolean, reviewBrainKnown: boolean | null = null, reviewBrain: string | null = null) {
  return screen("pages/org.tsx", "AgentPage", { id: "agent" }, { "/api/agents/agent": {
    agent: { id: "agent", name: "담당", role, brain: "fake", reviewBrain, autoPickup: enabled, autoStart: enabled, holds: [], status: "active" },
    runs: [], canManageLook: false, reviewBrainKnown,
  } });
}

test("ORB-153 detail preserves switches, explains ineffective non-lead pickup and keeps the effective non-lead start switch", () => {
  // 서버 사실(리뷰 H-1): 스스로 가져오기는 담당만 효과가 있지만, 바로 시작은 담당이 가져온 이슈를 '맡은 에이전트'의 설정으로 정한다
  // (pickup-scope.ts pickupWorker · start-card.ts 일꾼의 agent.autoStart). 그래서 담당이 아니어도 바로 시작은 '효과 없음'이 아니고, 끄고 켤 스위치가 있다.
  for (const role of ["builder", "qa", "reviewer", "ops"]) for (const enabled of [true, false]) {
    const html = agentScreen(role, enabled).replaceAll("&#x27;", "'");
    assert.equal((html.match(/담당 에이전트만 쓸 수 있는 설정이에요/g) ?? []).length, 1, role);
    assert.equal((html.match(/새 이슈를 스스로 가져오지 않아요/g) ?? []).length, 1, role);
    assert.match(html, /data-testid="pickup-switches">(?:(?!<\/div>)[\s\S])*?<p[^>]*>새 이슈를 스스로 가져오지 않아요\. 담당 에이전트만 쓸 수 있는 설정이에요\.<\/p>/, role);
    assert.doesNotMatch(html, /가져온 이슈를 바로 시작하지 않아요/, "바로 시작이 효과 없다고 말한다");
    assert.match(html, /그 이슈를 맡은 에이전트\(담당 자신이나 담당의 직속\)의 이 설정으로 정해요/);
    assert.match(html, enabled ? /켬\(착수 카드 없이\)/ : /끔\(착수는 카드로\)/);
    assert.equal((html.match(/for="agent-auto-start"/g) ?? []).length, 1, "바로 시작 스위치가 하나 있어야 한다");
    assert.doesNotMatch(html, /for="agent-auto-pickup"/, "담당이 아닌데 스스로 가져오기 스위치가 있다");
  }
  for (const enabled of [true, false]) {
    const html = agentScreen("lead", enabled);
    assert.doesNotMatch(html, /담당 에이전트만 쓸 수 있는 설정이에요/);
    assert.match(html, enabled ? /켬\(착수 카드 없이\)/ : /끔\(착수는 카드로\)/);
  }
});

test("ORB-154 missing profile from actual detail API renders warning and keeps stored name", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "화면 확인" }, "test");
  writeFileSync(join(app.home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { custom: { cli: "reviewer" } } }));
  const ws = await serve(app);
  const connected = client(ws, await login(app, ws, owner.id));
  const created = await connected.post("/api/agents", { name: "custom-agent", role: "builder", projectId: project.id, reviewBrain: "custom" });
  assert.equal(created.status, 200, created.text);
  const a = created.json as Agent;
  const read = async () => {
    const response = await connected.get(`/api/agents/${a.id}`);
    assert.equal(response.status, 200, response.text);
    return screen("pages/org.tsx", "AgentPage", { id: a.id }, { [`/api/agents/${a.id}`]: response.json });
  };
  assert.doesNotMatch(await read(), /찾지 못함/);
  writeFileSync(join(app.home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { another: { cli: "reviewer" } } }));
  const html = await read();
  assert.match(html, /리뷰 custom/);
  assert.match(html, /\(찾지 못함\)/);
  assert.doesNotMatch(agentScreen("builder", true, null, null), /찾지 못함/);
});
