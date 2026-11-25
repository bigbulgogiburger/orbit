// ORB-298 - 명령 틀 만들기 대화 지시문이 원천의 클라우드·데몬 OS 를 따른다: 맥 AWS 대화에 Windows 경로·workspace id 필수 문구가 없고,
// 지시문이 말하는 동사·옵션·칸·실행 파일 예가 정적 검사(template.ts)와 같은 표에서 나와 어긋나지 않는다.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test, { after } from "node:test";
import { adapterOf, registerAdapter, saveBrain } from "../../src/brains/index.ts";
import { templateInstructions } from "../../src/observe/template-draft-format.ts";
import { chatTemplateDraft } from "../../src/observe/template-draft-runs.ts";
import { createTemplateDraft, getTemplateDraft } from "../../src/observe/template-drafts.ts";
import { checkTemplate, CLOUD_CLI, EXE_EXAMPLES, FILTER_MAX, FLAGS, programProblem, READ_VERBS, SLOT_FLAGS } from "../../src/observe/template.ts";
import type { TemplateSpec } from "../../src/observe/types.ts";
import { cleanup } from "../web/helpers.ts";

const { templateWorld } = await import(new URL("./fake-cloud-cli.mjs", import.meta.url).href);
after(cleanup);
const CLOUDS = Object.keys(CLOUD_CLI) as (keyof typeof CLOUD_CLI)[];
const PLATFORMS: NodeJS.Platform[] = ["darwin", "linux", "win32"];

test("ORB-298 H-26·S51 맥·리눅스 AWS 지시문에 workspace id·Windows 경로·.exe 필수 문구가 없고, 물을 칸은 리전·로그 그룹·프로필뿐", () => {
  for (const platform of ["darwin", "linux"] as const) for (const auth of ["cli-login", "keys"] as const) {
    const text = templateInstructions("aws", auth, platform);
    assert.doesNotMatch(text, /workspace/i, `${platform}/${auth}`);
    assert.doesNotMatch(text, /Windows 실제|\.exe 경로|python\.exe|C:\\/, `${platform}/${auth}`);
    assert.match(text, /\/opt\/homebrew\/bin\/aws/);
    assert.match(text, /\.exe 나 Windows 경로를 요구하지 않는다/);
    assert.match(text, /물을 것\(이것만\): 리전\(--region\), 로그 그룹 이름\(--log-group-name\), CLI 자체 로그인이면 쓸 프로필 이름/);
  }
  // Windows 데몬은 지금처럼 실제 실행 파일 경로·.cmd 금지, Azure 만 workspace id 를 묻는다
  assert.match(templateInstructions("aws", "cli-login", "win32"), /aws\.exe.*\.cmd\/\.bat 는 금지/);
  assert.match(templateInstructions("azure", "cli-login", "darwin"), /workspace id\(--workspace\)/);
  assert.match(templateInstructions("azure", "cli-login", "win32"), /python\.exe.*azure\.cli/);
  assert.doesNotMatch(templateInstructions("gcp", "cli-login", "darwin"), /workspace|python\.exe/);
  // 키 인증이면 키 이름만, 로그인이면 env 비움
  assert.match(templateInstructions("aws", "keys", "darwin"), /AWS_ACCESS_KEY_ID\/access-id.*--profile 은 넣지 않는다/);
  assert.match(templateInstructions("aws", "cli-login", "darwin"), /env 는 \[\] 로 두고 키를 묻지 않는다/);
});

test("ORB-298 지시문과 정적 검사가 같은 표 - 동사·옵션·칸이 template.ts 표 그대로, 실행 파일 예는 모두 정적 검사 통과", () => {
  for (const cloud of CLOUDS) for (const platform of PLATFORMS) {
    const cli = CLOUD_CLI[cloud];
    const text = templateInstructions(cloud, "cli-login", platform);
    assert.match(text, new RegExp(`cli 는 "${cli}" 로 적는다`));
    if (!READ_VERBS[cli].length) { assert.match(text, /확인된 읽기 동사가 없어/); continue; }
    for (const verb of READ_VERBS[cli]) assert.ok(text.includes(`${cli} ${verb.join(" ")}`), `${cloud} ${verb}`);
    const flags = /그 뒤 옵션은 이것만: ([^\n]*)\./.exec(text)?.[1]?.split(" ");
    assert.deepEqual(flags, [...FLAGS[cli]], `${cloud}/${platform} 옵션 목록이 정적 검사와 다르다`);
    for (const [slot, f] of Object.entries(SLOT_FLAGS[cli])) assert.ok(text.includes(`${slot}=${f![0]}`), `${cloud} ${slot}`);
    if (SLOT_FLAGS[cli].filter) assert.ok(text.includes(`max 1~${FILTER_MAX} 정수`), `${cloud} 필터 상한을 말하지 않으면 모델이 정적 검사에 걸리는 템플릿을 낸다`);
  }
  for (const os of ["posix", "windows"] as const) for (const [cli, programs] of Object.entries(EXE_EXAMPLES[os])) for (const program of programs) {
    const spec = { cli, program, args: [], slots: {}, parse: { mode: "lines" }, env: [] } as unknown as TemplateSpec;
    assert.equal(programProblem(spec), null, `${os} ${cli} ${program.exe} 예가 정적 검사에 걸린다`);
  }
});

test("ORB-298 맥 경로·프로필·리전·로그 그룹으로 만든 AWS 템플릿이 정적 검사를 통과한다(--profile 은 고정 인자로만, 칸 아님)", () => {
  const spec = {
    cli: "aws", program: { exe: "/opt/homebrew/bin/aws", prefix: [] },
    args: ["logs", "filter-log-events", "--profile", "uat", "--region", "ap-southeast-2", "--log-group-name", "/orbit/app", "--start-time", { slot: "start" }, "--end-time", { slot: "end" }, "--filter-pattern", { slot: "filter" }],
    slots: { start: { format: "epoch-ms" }, end: { format: "epoch-ms" }, filter: { max: 64, fallback: "ERROR" } },
    parse: { mode: "json", items: "events", time: "timestamp", timeFormat: "epoch-ms", message: "message", id: "eventId", next: "nextToken" }, env: [],
  };
  assert.equal(checkTemplate(spec).ok, true, JSON.stringify(checkTemplate(spec).items));
  const slotted = { ...spec, args: ["logs", "filter-log-events", "--profile", { slot: "filter" }, "--filter-pattern", "ERROR"], slots: { filter: { max: 64, fallback: "x" } } };
  assert.equal(checkTemplate(slotted).ok, false, "프로필을 칸으로 두면 모델이 자격을 고를 수 있다");
});

test("ORB-298 가짜 모델: 맥 데몬 AWS 대화의 지시문에 Windows·workspace 가 없고, POSIX 경로 제안이 정적 검사까지 간다", async () => {
  const fake = adapterOf("fake")!;
  const prompts: string[] = [];
  registerAdapter({ kind: "fake", probe: fake.probe, run: async (p, task, env) => { prompts.push(task.prompt); assert.equal(readdirSync(task.cwd).length, 0); return fake.run(p, task, env); } });
  const w = await templateWorld("aws", "cli-login");
  const proposal = { ...w.spec, program: { exe: "/opt/homebrew/bin/aws", prefix: [] }, args: ["logs", "filter-log-events", "--region", "ap-southeast-2", "--log-group-name", "/orbit/app", ...w.spec.args.slice(2)] };
  saveBrain(w.app, { name: "builder", kind: "fake", options: { scenario: "ok", reply: JSON.stringify({ proposal, notes: "맥 경로로 만든 템플릿" }) } }, "test");
  const d = createTemplateDraft(w.app, w.s.id, "builder", w.owner.id);
  await chatTemplateDraft(w.app, d.id, "aws 는 /opt/homebrew/bin/aws, 로그 그룹 /orbit/app, 리전 ap-southeast-2, ERROR", w.owner.id);
  const prompt = prompts.at(-1)!;
  if (process.platform !== "win32") {
    assert.doesNotMatch(prompt.split("\n").filter((l) => !l.includes("untrusted_data")).join("\n"), /workspace|Windows 실제|python\.exe/);
  }
  const saved = getTemplateDraft(w.app, d.id);
  assert.equal(saved.proposal?.program.exe, "/opt/homebrew/bin/aws");
  assert.equal(saved.check?.ok, true, JSON.stringify(saved.check?.items));
});

test("ORB-298 Codex r1 시크릿 저장소 키 템플릿에는 --profile 을 못 넣는다 - AWS CLI 는 프로필이 있으면 환경 키를 버린다(정적 검사·카드 발급)", async () => {
  const w = await templateWorld("aws", "keys");
  const withProfile = { ...w.spec, args: ["logs", "filter-log-events", "--profile", "other", ...w.spec.args.slice(2)] };
  const check = checkTemplate(withProfile);
  assert.equal(check.ok, false);
  assert.match(check.items.find((x) => x.rule === "profile")?.reason ?? "", /시크릿 저장소 키 템플릿에는 --profile/);
  assert.equal(checkTemplate({ ...withProfile, args: ["logs", "filter-log-events", "--profile=other", ...w.spec.args.slice(2)] }).ok, false, "--profile=값 꼴도 같은 옵션");
  assert.throws(() => w.propose(withProfile), /--profile/);
  // env 를 비워 정적 검사를 피해도 카드 발급이 원천 인증(키)을 보고 막는다
  assert.throws(() => w.propose({ ...withProfile, env: [] }), /시크릿 저장소 키 템플릿에는 --profile/);
  assert.equal(checkTemplate(w.spec).ok, true, "프로필 없는 키 템플릿은 그대로 통과");
});
