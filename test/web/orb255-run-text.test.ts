// ORB-255 - 실행 기록·배포 기록의 원문 코드·종류·기호. 서버 코드(JENKINS_FAILURE·unreadable…)는 본문이 아니라 작은 보조 표지(CodeHint)로만,
// 실행 종류는 배포·관측 읽기 등 이름으로, 상태 표지는 기호 + 글자, 화면 글은 '맡기기' 한 낱말.
// 순수 판정(ui/src/lib/run-text.ts)은 직접 부르고, 실행 줄은 runs.tsx 를 실제로 그려 본다(React 없이 - run-error.test.ts 와 같은 방식).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as clarify from "../../ui/src/lib/clarify.ts";
import { cardTitleText, DEPLOY_STATE, noticeText, STATE, TARGET_STATE } from "../../ui/src/lib/labels.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import { sshStepRows, type SshProbeStep } from "../../ui/src/lib/connect-steps.ts";

const { deployReasonLine, deployRetryable, isCode, outcomeLabel, runKindLabel, runLine } = runText;

test("S4 fix3 timeout in a connection test describes the test, while a model timeout stays model-specific", () => {
  for (const error of ["timeout", "hostkey-timeout"]) {
    const row = runLine({ kind: "manual", status: "failed", outcome: "unreadable", error, refs: { observe: true, operation: "probe" } });
    assert.match(row.reason ?? "", /서버.*시간/);
    assert.doesNotMatch(row.reason ?? "", /모델/);
  }
  assert.match(runLine({ kind: "delegate", status: "failed", error: "timeout" }).reason ?? "", /모델/);
});

test("S4 fix5 recent connection failures use the wizard's SSH reasons", () => {
  const explain = (error: string) => runLine({ kind: "manual", status: "failed", outcome: "unreadable", error, refs: { observe: true, operation: "probe" } });
  for (const [step, reason] of [["resolve", "dns-failed"], ["tcp", "tcp-failed"], ["hostkey", "hostkey-timeout"],
    ["hostkey", "host-unconfirmed"], ["hostkey", "host-changed"], ["hostkey", "fingerprint-mismatch"],
    ["auth", "auth-rejected"], ["auth", "key-missing"], ["read", "read-rejected"], ["read", "timeout"]] as const) {
    const row: SshProbeStep = { step, state: "blocked", reason, ms: 0, problemNext: null };
    assert.equal(explain(reason).reason, sshStepRows([row])[0]?.text, reason);
  }
  assert.equal(explain("tcp-failed").reason, "SSH 포트에 닿지 않았어요.");
  assert.equal(explain("unknown-ssh-code").reason, "이유를 코드로만 남겼어요");
  assert.equal(explain("unknown-ssh-code").reasonCode, "unknown-ssh-code");
  assert.match(sshStepRows([{ step: "hostkey", state: "blocked", reason: "hostkey-timeout", ms: 0, problemNext: "retry" }])[0]?.next ?? "", /1분쯤 뒤/);
});
const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
/** 사람에게 보이는 본문에 남으면 안 되는 영어 코드 모양 - 대문자_대문자, 또는 띄어쓰기 없는 소문자 결과 코드. */
const ENGLISH_CODE = /\b[A-Z]{2,}_[A-Z_]+\b|\b(unreadable|deploy-[a-z]+|observe-[a-z]+|lease-expired|check-refused|weird_thing)\b/;

const deployRun = (status: string, outcome: string, summary: string) => ({ kind: "manual", status, outcome, summary, error: null, refs: { deploy: true, deploymentId: "dep-1" } });
const FIXED = [
  deployRun("failed", "deploy-failed", "JENKINS_FAILURE"),
  deployRun("succeeded", "deploy-succeeded", "JENKINS_SUCCESS_APP_PENDING"),
  deployRun("held", "deploy-unknown", "TRANSPORT_OUTCOME_UNKNOWN"),
  { kind: "manual", status: "failed", outcome: "unreadable", summary: "", error: "SSH 연결이 끊겼다", refs: { observe: true, sourceId: "s1", operation: "read" } },
  { kind: "review", status: "held", outcome: "refused", summary: "", error: "BUDGET_UNSET", refs: {} },
  { kind: "review", status: "succeeded", outcome: "weird_thing", summary: "", error: null, refs: {} },
  { kind: "delegate", status: "failed", outcome: "lease-expired", summary: "", error: "실행이 끝을 알리지 못하고 사라졌다", refs: {} },
];

test("ORB-255 runLine: 고정 run 의 본문(text·reason)에 영어 사유 코드가 없고, 원래 코드는 code·reasonCode 로만", () => {
  for (const r of FIXED) {
    const l = runLine(r);
    assert.doesNotMatch(l.text, ENGLISH_CODE, `${r.outcome}: ${l.text}`);
    assert.doesNotMatch(l.reason ?? "", ENGLISH_CODE, `${r.outcome}: ${l.reason}`);
    assert.ok(l.text.length > 0);
  }
  assert.equal(runLine(FIXED[0]!).code, "JENKINS_FAILURE");
  assert.match(runLine(FIXED[0]!).text, /^실패$|Jenkins 빌드가 실패/);
  assert.match(runLine(FIXED[1]!).text, /Jenkins 빌드 성공|Jenkins 빌드가 성공/);
  assert.deepEqual(runLine(FIXED[3]!), { text: "서버를 읽지 못했어요", code: "unreadable", reason: "SSH 연결이 끊겼다", reasonCode: null });
  const budget = runLine(FIXED[4]!);
  assert.equal(budget.reasonCode, "BUDGET_UNSET");
  assert.match(budget.reason ?? "", /예산이 정해지지 않아 시작하지 않았어요/);
  assert.doesNotMatch(budget.reason ?? "", /배포/, "배포가 아닌 실행에 배포 문장을 빌려 썼다");
  // 배포 run 의 입장 막힘은 배포 문장(deployErrorText) 그대로
  assert.match(runLine({ kind: "manual", status: "held", outcome: "deploy-held", summary: "ESTOP", error: null, refs: { deploy: true } }).text, /배포하지 않았어요/);
  assert.deepEqual(runLine(FIXED[5]!), { text: "끝났어요", code: "weird_thing", reason: null, reasonCode: null }, "모르는 코드는 상태 문장 + 코드 표지");
  // 사람이 쓴 문장 요약은 그대로(코드 표지 없음)
  assert.deepEqual(runLine({ kind: "watch", status: "succeeded", outcome: "ok", summary: "새 변경 2개를 봤다", error: null }), { text: "새 변경 2개를 봤다", code: null, reason: null, reasonCode: null });
});

type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
function renderRuns(runs: unknown[]): { body: string; hints: string[] } {
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(ui("pages/runs.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, {
    module, exports: module.exports,
    jsx(type: unknown, props: Node["props"] | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    require(name: string) {
      if (name === "@/lib/run-text") return runText;
      if (name === "@/lib/clarify") return clarify;
      if (name === "@/lib/format") return { usd: String, num: String };
      if (name === "@/lib/labels") return { COST_STATUS: {} };
      if (name === "@/components/common") return new Proxy({}, { get: (_, key) => String(key) });
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  const tree = module.exports.RunRows({ runs: runs.map((r, i) => ({ id: `run-${i}`, agentId: null, brain: null, usage: null, costUsd: 0, costStatus: "reported", startedAt: "2026-11-15T00:00:00Z", ...(r as object) })) });
  const hints: string[] = [];
  const text = (node: unknown): string => {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (Array.isArray(node)) return node.map(text).join("");
    if (typeof node === "object") {
      const n = node as Node;
      if (n.type === "CodeHint") { if (typeof n.props.code === "string") hints.push(n.props.code); return ""; }
      if (n.type === "IdChip" || n.type === "When" || n.type === "StateBadge") return ""; // id·시각·상태 표지는 본문이 아니다
      return [...n.children, ...(n.type === "ListRow" ? [n.props.title, n.props.meta, n.props.badges, n.props.time, n.props.action] : [])].map(text).join(" ");
    }
    return String(node);
  };
  return { body: text(tree), hints };
}

test("ORB-255 실행 기록 화면(고정 run 을 실제로 그림): 본문에 영어 사유 코드가 없고 종류는 배포·모니터링 읽기, 코드는 보조 표지에만", () => {
  const r = renderRuns(FIXED);
  assert.doesNotMatch(r.body, ENGLISH_CODE, r.body);
  assert.doesNotMatch(r.body, /사람이 시작/, "배포·모니터링 실행에 시작 방식만 보인다");
  assert.match(r.body, /배포/);
  assert.match(r.body, /모니터링 읽기/);
  assert.match(r.body, /위임/);
  for (const c of ["JENKINS_FAILURE", "JENKINS_SUCCESS_APP_PENDING", "unreadable", "BUDGET_UNSET", "weird_thing"]) assert.ok(r.hints.includes(c), `보조 표지에 ${c} 없음`);
});

test("ORB-255 runKindLabel: 'manual' 을 refs 로 나눈다 - 배포·모니터링 읽기·연결 확인·장애 진단·명령 템플릿 시험·서버 행동, 되묻기 대화, 위임", () => {
  assert.equal(runKindLabel({ kind: "manual", refs: { deploy: true } }), "배포");
  assert.equal(runKindLabel({ kind: "manual", refs: { observe: true, operation: "read" } }), "모니터링 읽기");
  assert.equal(runKindLabel({ kind: "manual", refs: { observe: true, operation: "probe" } }), "연결 확인");
  assert.equal(runKindLabel({ kind: "manual", refs: { observe: true, operation: "diagnosis" } }), "장애 진단");
  assert.equal(runKindLabel({ kind: "manual", refs: { observe: true, operation: "template-test" } }), "명령 템플릿 시험");
  assert.equal(runKindLabel({ kind: "manual", refs: { observe: true, approvalId: "a1" } }), "서버 행동");
  assert.equal(runKindLabel({ kind: "manual", refs: { clarify: { id: "c", purpose: "work" } } }), "이슈 대화");
  assert.equal(runKindLabel({ kind: "manual", refs: { clarify: { id: "c" } } }), "에이전트 만들기 대화");
  assert.equal(runKindLabel({ kind: "delegate", refs: {} }), "위임");
  assert.equal(runKindLabel({ kind: "observe-template" }), "명령 템플릿 만들기");
  assert.equal(runKindLabel({ kind: "manual", refs: {} }), "사람이 시작");
  // 서버가 남기는 관측 run 의 operation 이 표와 맞는지(서버 소스 글자)
  const obs = readFileSync(new URL("../../src/observe/index.ts", import.meta.url), "utf8");
  assert.match(obs, /refs: \{ observe: true, sourceId: id, operation: probe \? "probe" : "read"/);
  assert.match(readFileSync(new URL("../../src/deploy/operations.ts", import.meta.url), "utf8"), /startRun\(app, \{ kind: "manual",[^\n]*refs: \{ deploy: true/);
});

test("ORB-255 배포 기록: 상태 표지는 기호 + 글자, 이유는 문장 + 코드 표지, 실패·중단은 새 카드 받으러 가는 길", () => {
  for (const t of [DEPLOY_STATE, TARGET_STATE]) for (const [k, s] of Object.entries(t)) assert.ok(s.sym.trim() !== "" && s.text !== "", k);
  assert.deepEqual(Object.keys(DEPLOY_STATE).sort(), ["aborted", "failed", "held", "queued", "reserved", "running", "succeeded", "unknown"]);
  assert.equal(DEPLOY_STATE.failed!.sym, "✕");
  const fail = deployReasonLine({ status: "failed", reason: "JENKINS_FAILURE" });
  assert.equal(fail.code, "JENKINS_FAILURE");
  assert.doesNotMatch(fail.text, ENGLISH_CODE);
  assert.match(deployReasonLine({ status: "held", reason: "ESTOP" }).text, /모두 멈춤/);
  assert.deepEqual(deployReasonLine({ status: "failed", reason: "Jenkins 가 404 로 답했다" }), { text: "Jenkins 가 404 로 답했다", code: null });
  assert.match(deployReasonLine({ status: "unknown", reason: "OWNER_ACKNOWLEDGED_UNKNOWN", lockReleased: { by: "p", at: "t" } }).text, /잠금을 풀었어요/);
  assert.equal(deployRetryable("failed"), true);
  assert.equal(deployRetryable("aborted"), true);
  assert.equal(deployRetryable("unknown"), false, "결과 모름은 다시 받으면 겹칠 수 있다 - 상태 다시 확인이 먼저");
  const d = ui("components/deploy.tsx");
  assert.equal(/const states: Record/.test(d), false);
  assert.match(d, /<StatusStrip tone=\{view\.tone\} label=\{view\.label\} icon=\{<span aria-hidden="true">\{view\.symbol\}/);
  assert.match(d, /code=\{view\.calm\?undefined:why\.code\}/);
  assert.match(d, /deployRetryable\(d\.status\)&&[^\n]*href=\{deployFormHref\(d\.projectId,d\.targetId\)\}>새 배포 카드 받기<\/a>/);
  assert.match(d, /<StateBadge k=\{confirmed\?"enabled":"unverified"\} table=\{TARGET_STATE\}\/>/);
  assert.match(d, /<StateBadge k="archived" table=\{TARGET_STATE\}\/>/);
  assert.match(d, /sym=\{ok:"✓",bad:"✕",warn:"!",muted:"○"\}/, "대상 확인 체크리스트 표지에 기호가 없다");
});

test("ORB-255 이슈 상세의 배포 칸은 지난 배포 기록을 그리지 않는다(이슈와 이어진 기록이 없다) - 프로젝트 화면으로 가는 링크", () => {
  assert.match(ui("pages/work.tsx"), /<DeployPanel projectId=\{w\.projectId\} history=\{false\} actionVariant="outline" \/>/);
  const d = ui("components/deploy.tsx");
  assert.match(d, /readable===true&&history\?"\/api\/deploy\/deployments/);
  assert.match(d, /!history&&<p[^\n]*프로젝트 화면<\/a>에서 봐요/);
  assert.equal(/history=\{false\}/.test(ui("pages/repo.tsx")) || /history=\{false\}/.test(ui("pages/projects.tsx")), false);
});

test("ORB-255 상태 표지: 표에 없는 키는 '?' 없이 글자만 · 지난 대화 '위임'은 이슈 상태표(✓) · 게이트 코드는 같은 보조 표지", () => {
  const c = ui("components/common.tsx");
  assert.match(c, /const s = table\[k\] \?\? \{ sym: "", text: k, tone: "muted" as const \};/);
  assert.match(c, /s\.sym !== "" && <span aria-hidden="true">\{s\.sym\}<\/span>/);
  assert.match(ui("components/work-chat.tsx"), /<StateBadge k=\{s\.status === "saved" \? "done" : "cancelled"\} table=\{WORK\}/);
  assert.equal(STATE.done, undefined, "STATE 에 done 을 추가한 게 아니라 WORK 표를 쓴다");
  const g = ui("components/merge-gate.tsx");
  // #436: 보류 이유 옆이 아니라 접힌 「문의할 때 알려 줄 코드」 한 줄에 같은 보조 표지(CodeHint)로 모은다 - 사람 말이 먼저
  assert.match(g, /<details[^>]*data-testid="gate-codes">\s*<summary[^>]*>문의할 때 알려 줄 코드<\/summary>[\s\S]*?<CodeHint key=\{code\} code=\{code\} \/>/);
  assert.doesNotMatch(g, /<CodeHint code=\{x\.code\}/);
  assert.equal(/font-mono text-\[11px\] text-muted-foreground[^\n]*\{x\.code\}/.test(g), false);
  // 하트비트 깨우기 결과도 문장 + 코드 표지
  assert.equal(outcomeLabel("no-repo"), "점검할 저장소·브랜치가 없었어요");
  assert.equal(outcomeLabel("zzz_unknown"), "다른 결과");
  assert.equal(outcomeLabel("사람이 쓴 결과"), "사람이 쓴 결과");
  assert.equal(isCode("사람이 쓴 결과"), false);
  // ORB-288: 깨우기 결과 문장은 wakeLine(lib/pickup.ts) 이 outcomeLabel 로 만들고, 원값은 CodeHint 로만
  assert.match(ui("pages/heartbeat.tsx"), /line\.text && <span title=\{code === "proposed" \? code : undefined\}>\{line\.text\}<\/span>/);
  assert.match(ui("lib/pickup.ts"), /else line\.text = outcomeLabel\(outcome\);/);
});

/** ui/src 의 .ts·.tsx 전부(주석을 뺀 글자). */
function uiSourcesWithoutComments(): { file: string; text: string }[] {
  const root = new URL("../../ui/src/", import.meta.url);
  const out: { file: string; text: string }[] = [];
  const walk = (rel: string) => {
    for (const e of readdirSync(new URL(rel, root), { withFileTypes: true })) {
      const p = rel + e.name;
      if (e.isDirectory()) walk(p + "/");
      else if (/\.(ts|tsx)$/.test(e.name)) {
        const src = readFileSync(new URL(p, root), "utf8")
          .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
        out.push({ file: p, text: src });
      }
    }
  };
  walk("");
  return out;
}

test("ORB-255·ORB-340 서버의 시작 카드 효과 글(위임)은 화면에서도 '위임'으로 보인다(옛 '맡기기' 아님)", async () => {
  const { effectText } = await import("../../ui/src/lib/card-text.ts");
  const server = /effect: "(적용하면 착수 대기열에[^"]+)"/.exec(readFileSync(new URL("../../src/delegate/start-card.ts", import.meta.url), "utf8"))![1]!;
  const shown = effectText(server);
  assert.notEqual(shown, server, "서버 글이 번역표에 없다");
  assert.equal(shown.includes("맡기기"), false);
  assert.match(shown, /위임을 시작해요\.$/);
});

test("ORB-255·ORB-340 화면 글은 '위임' 한 낱말 - 옛 '맡기기'·한국어 문장 속 'delegate' 없음(CLI 명령 'orbit work delegate' 는 명령이라 그대로)", () => {
  const files = uiSourcesWithoutComments();
  assert.ok(files.length > 30);
  for (const { file, text: raw } of files) {
    // card-text.ts 표의 왼쪽(열쇠)은 서버 카드 글을 찾는 값이라 화면에 안 보인다 - 오른쪽(보이는 글)만 본다(Codex C3 r3)
    const text = file === "lib/card-text.ts" ? raw.replace(/^\s*"[^"\n]*":/gm, "") : raw;
    assert.equal(text.includes("맡기기"), false, `${file}: '맡기기'`);
    for (const m of text.matchAll(/"[^"\n]*"|`[^`]*`|>[^<>{}\n]*</g)) {
      const s = m[0].replace(/orbit work delegate/g, "").replace(/\$\{[^}]*\}/g, ""); // 끼워 넣는 코드 식(${r.delegate…})은 글이 아니다
      if (/[가-힣]/.test(s)) assert.equal(/delegate/.test(s), false, `${file}: ${s.slice(0, 80)}`);
    }
  }
  assert.match(ui("pages/projects.tsx"), /<RunRows runs=\{d\.runs\.slice\(0, 5\)\} estop=\{permit\.estop\} \/>/, "프로젝트 상세의 최근 실행도 공용 위임 이름을 쓴다");
  assert.match(ui("pages/heartbeat.tsx"), /c\.currentRun \? `\$\{runKindLabel\(c\.currentRun\)\} 도는 중/); // 뒤에 연속 실패 수가 붙을 수 있다(리뷰 3차)
});

test("ORB-255 목록 화면 머리는 같은 모양 - 하트비트·예산·SI/SM 의 아이콘 상자를 뺐다(상세 화면의 정체 표시는 그대로)", () => {
  for (const p of ["pages/heartbeat.tsx", "pages/budget.tsx", "pages/sism.tsx"]) {
    const s = ui(p);
    const header = s.slice(s.indexOf("<PageHeader"), s.indexOf("/>", s.indexOf("<PageHeader")) + 2);
    assert.equal(/\bicon=\{/.test(header), false, `${p} 머리에 아이콘 상자`);
  }
  assert.match(ui("pages/approvals.tsx"), /icon=\{/);
});

// ── Z-24(UAT43 design 레인) - 홈 피드·경보 카드·알림·승인 카드 만료 이유의 코드·내부 id, 배포 '빌드 성공 · 앱 검증 대기' 색 ──

test("ORB-255 Z-24 서버 알림: run 알림에 화면용 run 사본(종류·결과)을 붙이고, 낡음 알림은 코드를 why 대신 code 로", async () => {
  const { attention } = await import("../../src/web/attention.ts");
  const { addPerson, createProject } = await import("../../src/org/projects.ts");
  const { endRun, startRun } = await import("../../src/org/runs.ts");
  const { memApp } = await import("./helpers.ts");
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "t");
  const p = createProject(app, { name: "p" }, "t");
  const r = startRun(app, { kind: "manual", projectId: p.id, refs: { observe: true, operation: "read" } });
  endRun(app, r.id, { status: "failed", outcome: "unreadable", error: "SSH 연결이 끊겼어요" });
  const item = (await attention(app, owner)).items.find((i) => i.run !== undefined)!;
  assert.ok(item, "run 알림이 없다");
  assert.deepEqual({ kind: item.run!.kind, outcome: item.run!.outcome, op: item.run!.refs.operation }, { kind: "manual", outcome: "unreadable", op: "read" });
  const src = readFileSync(new URL("../../src/web/attention.ts", import.meta.url), "utf8");
  assert.match(src, /why: "변경이 바뀌어 옛 카드가 만료됐어요 - 새 카드가 필요해요", \.\.\.codeOf\(latest\.staleReason \?\? latest\.expiredReason\)/);
  assert.equal(/옛 카드가 만료됐다\(\$\{/.test(src), false, "코드를 why 글에 넣는다");
  // 맡기기 보류 알림 본문에 코드 앞머리를 넣지 않는다 · 공수 카드 만료 이유에 내부 id 를 붙이지 않는다
  assert.match(readFileSync(new URL("../../src/delegate/delegate.ts", import.meta.url), "utf8"), /const \{ body, code \} = splitReason\(started\.hold\)[\s\S]*`위임 보류: \$\{work\.title\}`, `시작 전 확인에서 멈췄어요\. \$\{body\}`, code/); // ORB-291: 코드는 notify 가 떼어 code 칸으로(orb291 시험이 본문을 본다)
  assert.doesNotMatch(readFileSync(new URL("../../src/sism/time.ts", import.meta.url), "utf8"), /return `[^`]*: \$\{String\(e\.id\)\}`/);
});

test("ORB-255 Z-24 hideCodes: 예전 행에 남은 '(STALE_UNKNOWN)'·'BUDGET_HARD: '·': time-…' 를 걷어 내고, 사람 글은 그대로", () => {
  const { hideCodes } = runText;
  assert.equal(hideCodes("변경이 바뀌어 옛 카드가 만료됐다(STALE_UNKNOWN) - 새 카드가 필요하다"), "변경이 바뀌어 옛 카드가 만료됐다 - 새 카드가 필요하다");
  assert.equal(hideCodes("사전 검사에서 막혔다 - BUDGET_HARD: 한도에 닿았다"), "사전 검사에서 막혔다 - 한도에 닿았다");
  assert.equal(hideCodes("카드를 낸 뒤 기록이 지워졌다: time-mwgwbyx4-1a2b3c4d"), "카드를 낸 뒤 기록이 지워졌다");
  assert.equal(hideCodes("ESTOP 중이라 멈췄어요"), "ESTOP 중이라 멈췄어요", "문장 속 낱말은 건드리지 않는다");
  assert.equal(hideCodes("새 변경 2개를 봤다"), "새 변경 2개를 봤다");
  assert.equal(hideCodes("(STALE_UNKNOWN)"), "(STALE_UNKNOWN)", "다 지우면 원문 그대로");
  // 보통 약어는 남긴다 - SLA 알림의 시간대(src/sism/sla.ts "기한: … (UTC)")를 지우면 9시간 어긋난 기한이 된다(Codex Z-24 r2)
  assert.equal(hideCodes("응답 기한: 2026-11-15 12:00 (UTC)"), "응답 기한: 2026-11-15 12:00 (UTC)");
  assert.equal(hideCodes("SSH: 연결 거부 (HTTP)"), "SSH: 연결 거부 (HTTP)");
  assert.equal(hideCodes("ESTOP: 모두 멈춤 중이다"), "모두 멈춤 중이다");
  assert.equal(runLine({ kind: "delegate", status: "held", outcome: "admission:BUDGET_HARD", summary: "", error: null }).text, "예산 한도에 닿아 시작하지 않았어요. 예산 화면에서 사용량을 보고 한도를 올리는 카드로 다시 열어 주세요.");
  assert.equal(runLine({ kind: "review", status: "failed", outcome: "rejected", summary: "", error: null }).text, "모델 답을 받아들이지 않았어요");
  // 서버가 "CODE: 이유" 꼴로 남긴 오류(src/delegate/delegate.ts) - 본문은 이유만, 코드는 보조 표지로(Codex Z-24 r1)
  const est = runLine({ kind: "delegate", status: "held", outcome: "check-refused", summary: "", error: "ESTOP: 모두 멈춤 중이다" });
  assert.equal(est.reason, "모두 멈춤 중이다");
  assert.equal(est.reasonCode, "ESTOP");
});

test("ORB-255 Z-24 홈 피드(실제로 그림): run 알림 제목은 종류 이름·본문은 문장 · 낡음 알림은 쉬운 말 · 알림 본문 코드 걷기 · 만료 이유 걷기", async () => {
  const decision = await import("../../ui/src/lib/decision.ts");
  const h = ui("pages/home.tsx");
  // attentionTitle·attentionBody 만 떼어 실제로 부른다
  const start = h.indexOf("/** 경보 카드 제목");
  const end = h.indexOf("function buildFeed(");
  const code = transformSync(`${h.slice(start, end)}\nmodule.exports = { attentionTitle, attentionBody, feedNotice };`, { loader: "tsx", format: "cjs" }).code;
  const mod = { exports: {} as { attentionTitle: (i: unknown) => string; attentionBody: (i: unknown) => string; feedNotice: (n: unknown) => { body: string } } };
  runInNewContext(code, { module: mod, runKindLabel: runText.runKindLabel, runLine: runText.runLine, appendRunReason: runText.appendRunReason, hideCodes: runText.hideCodes, staleTextKnown: decision.staleTextKnown,
    noticeText, storedReasonText: runText.storedReasonText, statusOnlyText: runText.statusOnlyText, cardTitleText });
  const base = { kind: "alert", mark: "!", projectId: null, href: "#/runs", at: null };
  const runItem = { ...base, title: "run manual · c1", why: "실패: unreadable", run: { kind: "manual", status: "failed", outcome: "unreadable", summary: "", error: "SSH 연결이 끊겼어요", brain: "c1", refs: { observe: true, operation: "read" } } };
  assert.equal(mod.exports.attentionTitle(runItem), "모니터링 읽기 실행 · c1");
  assert.equal(mod.exports.attentionBody(runItem), "실패: 서버를 읽지 못했어요. SSH 연결이 끊겼어요");
  const rejected = { ...runItem, run: { ...runItem.run, kind: "delegate", outcome: "rejected", error: null, refs: {} } };
  assert.equal(mod.exports.attentionBody(rejected), "실패: 모델 답을 받아들이지 않았어요");
  assert.equal(mod.exports.attentionTitle(rejected), "위임 실행 · c1");
  const stale = { ...base, kind: "gap", title: "저장소", why: "변경이 바뀌어 옛 카드가 만료됐어요 - 새 카드가 필요해요", code: "STALE_UNKNOWN" };
  assert.equal(mod.exports.attentionBody(stale), "지금도 최신인지 확인할 수 없어요 - 옛 카드가 만료돼 새 카드가 필요해요");
  assert.equal(mod.exports.attentionBody({ ...stale, code: "WEIRD_CODE" }), "변경이 바뀌어 옛 카드가 만료됐어요 - 새 카드가 필요해요");
  for (const i of [runItem, rejected, stale]) assert.doesNotMatch(mod.exports.attentionBody(i), ENGLISH_CODE);
  // 빈 본문에 종류 코드(heartbeat.estop)를 대신 그리지 않는다(ORB-314 재확인 6)
  assert.equal(mod.exports.feedNotice({ kind: "heartbeat.estop", title: "모두 멈춤을 켰어요.", body: "" }).body, "");
  // ORB-289: 만료·대체 이유는 endedCardView(lib/card-text.ts) 가 문장으로 - 코드 원값은 작은 표지로만
  assert.match(ui("pages/approvals.tsx"), /"이 카드는 끝났어요\. " \+ \(endedView\?\.text/);
  assert.match(ui("pages/approvals.tsx"), /code=\{endedView\?\.code\}/);
});

test("ORB-389 에이전트 멈춤은 사람 말로, 원값은 원인 코드 표지에 남긴다", async () => {
  const routes = await import("../../ui/src/lib/route.ts");
  const org = ui("pages/org.tsx");
  const h = ui("pages/home.tsx");
  const start = h.indexOf("/** 경보 카드 제목");
  const end = h.indexOf("function buildFeed(");
  const code = transformSync(`${org.slice(org.indexOf("const HOLD_TEXT"), org.indexOf("function NodeCard"))}\n${h.slice(start, end)}\nmodule.exports = { attentionBody };`, { loader: "tsx", format: "cjs" }).code;
  const mod = { exports: {} as { attentionBody: (i: unknown) => string; feedNotice: (n: unknown) => { body: string } } };
  runInNewContext(code, { module: mod, exports: mod.exports, parseHash: routes.parseHash, hideCodes: runText.hideCodes });
  const item = { kind: "blocked", href: "#/agents/a", why: "멈춤: heartbeat-stuck, OTHER_HOLD" };
  assert.match(mod.exports.attentionBody(item), /같은 일이 계속 끝나지 못해 멈췄어요/);
  assert.doesNotMatch(mod.exports.attentionBody(item), /heartbeat-stuck|OTHER_HOLD/);
  assert.match(h, /(?:const|\?\?) [^\n]*attentionHoldCodes\(i\)/);
  assert.match(org, /<CodeHint code=\{commit\} title="변경을 담은 커밋"/);
  assert.doesNotMatch(org, /멈춤 풀기: \{r\}/);
});

test("ORB-255 Z-24 배포 '빌드 성공 · 앱 검증 대기'는 아직 대기 - 성공 색(초록)이 아니라 대기 색·대기 기호", () => {
  assert.equal(DEPLOY_STATE.succeeded!.tone, "info");
  assert.equal(DEPLOY_STATE.succeeded!.sym, "◷");
  assert.equal(DEPLOY_STATE.succeeded!.text, "Jenkins 빌드 성공 · 앱 검증 대기");
});

test("ORB-255 상속 이름(__proto__·constructor·toString)이 사유·결과로 와도 글은 늘 문자열(Codex C3 r1 MAJOR)", () => {
  const names = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"];
  const codes = names.flatMap((n) => [n, `admission:${n}`, `deploy-${n}`]);
  for (const c of codes) {
    for (const r of [
      { kind: "manual", status: "succeeded", outcome: "diagnosed", summary: c },
      { kind: "delegate", status: "held", outcome: c, summary: "" },
      { kind: "manual", status: "failed", outcome: "", summary: "", error: c },
      { kind: "manual", status: c, outcome: "", summary: "" },
      { kind: "manual", status: "succeeded", outcome: "", summary: "", refs: { observe: true, operation: c } },
    ]) {
      const l = runText.runLine(r as Parameters<typeof runText.runLine>[0]);
      assert.equal(typeof l.text, "string", `${JSON.stringify(r)} → ${String(l.text)}`);
      if (l.reason !== null) assert.equal(typeof l.reason, "string");
      assert.equal(typeof runText.runKindLabel(r), "string");
    }
    assert.equal(typeof runText.outcomeLabel(c), "string", c);
  }
});
