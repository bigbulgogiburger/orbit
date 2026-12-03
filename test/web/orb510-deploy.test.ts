import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";
import * as api from "../../ui/src/lib/api.ts";

const deploySrc = readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");
const requireUi = createRequire(fileURLToPath(new URL("../../ui/package.json", import.meta.url)));
const received = "2026-12-03T03:04:05.000Z";
const applied = "2026-12-03T03:04:15.000Z";

test("원격에 없는 커밋 오류는 안내와 명령 표지를 보여요", () => {
  const raw = "COMMIT_NOT_ON_REMOTE: 원격에 올라가지 않은 커밋일 수 있어요 - 원격에 올렸는데도 이 말이 나오면 터미널에서 `git fetch upstream` 한 뒤 다시 해 주세요";
  const error = new api.ApiError(409, { message: raw, code: "HOLD" });
  assert.doesNotMatch(error.message, /`|git fetch/);
  assert.match(error.message, /원격에 올라가지 않은 커밋/);
  assert.equal(error.raw, raw);
  assert.equal(error.hint, "COMMIT_NOT_ON_REMOTE");
  const draw = activityRender(Date.parse(applied), {
    source: deploySrc + "\nexport { FixedFollowCard };",
    mocks: {
      "@/lib/api": api,
      "@/hooks/use-api": { useApi: () => ({ error }) },
      "@/lib/store": { useStore: () => null },
      react: { ...requireUi("react"), useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot() },
    },
  });
  const html = draw("FixedFollowCard", { target: { id: "t", name: "대상" }, targets: [], projectId: "p", root: "r", branch: "main", remote: "upstream", commit: "a".repeat(40) });
  assert.match(html, /<code[^>]*>git fetch upstream<\/code>/);
  assert.doesNotMatch(html, /`/);
});

test("배포 양식은 공용 NativeSelect와 목록 주 버튼을 써요", () => {
  assert.doesNotMatch(deploySrc, /<select\b|className=\{SELECT_CLASS\}/);
  assert.match(deploySrc, /<NativeSelect [^\n]*onChange=\{e=>chooseTarget\(e\.target\.value\)\}/);
  assert.match(deploySrc, /<Button asChild><a id=\{deployAddId\(projectId\)\} href=\{deployWizardHref\(projectId\)\}><Plus\/> 배포 대상 추가/);
});

test("접수와 적용 시각은 날짜 풍선을 쓰고 빈 시각은 표시하지 않아요", () => {
  const now = Date.parse(applied) + 60_000;
  const draw = activityRender(now, {
    source: "export { DecisionTimes } from './src/components/approval-decision.tsx'; export { TooltipProvider } from './src/components/ui/tooltip.tsx';",
    wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useNow: () => now } },
  });
  const html = draw("DecisionTimes", { received, applied });
  assert.match(html, /<time(?=[^>]*datetime="2026-12-03T03:04:05\.000Z")(?=[^>]*title="[^"]+")[^>]*>접수 /i);
  assert.match(html, /<time(?=[^>]*datetime="2026-12-03T03:04:15\.000Z")(?=[^>]*title="[^"]+")[^>]*>적용 /i);
  assert.doesNotMatch(draw("DecisionTimes", { received }), /적용/);
  assert.equal(draw("DecisionTimes", {}), "");
});

test("끝난 배포는 앱 확인을 건너뛰어도 막대가 차요", () => {
  const draw = activityRender(Date.parse(applied), {
    components: ["deploy"],
    mocks: { "@/lib/store": { useStore: () => null }, "@/hooks/use-directory": { useDir: () => ({}) } },
  });
  const progress = (status: string, appVerification: string) => draw("DeploymentStatus", { d: { status, reason: "", appVerification } }).match(/<progress\b[^>]*>/)?.[0] ?? "";
  const done = progress("succeeded", "not_configured");
  assert.match(done, /max="6" value="6"/);
  assert.match(done, /::-webkit-progress-value/);
  assert.match(done, /::-moz-progress-bar/);
  assert.match(progress("running", ""), /max="6" value="3"/);
  assert.doesNotMatch(progress("succeeded", "pending"), /value="6"/);
  assert.doesNotMatch(progress("unknown", ""), /\bvalue=/);
});
