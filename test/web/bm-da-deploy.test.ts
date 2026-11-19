import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as deployText from "../../ui/src/lib/deploy-text.ts";

const source = () => readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");
const view = (fields: Record<string, unknown>) => (deployText as any).deploymentView({ status: "succeeded", reason: "JENKINS_SUCCESS_APP_PENDING", appVerification: "앱 검증 미설정", queueId: 1, buildNumber: 2, ...fields });

test("DA-3 앱 미설정은 건너뜀으로 닫고 앱을 확인하거나 끝났다고 칠하지 않는다", () => {
  const v = view({});
  assert.equal(v.tone, "warn");
  assert.match(v.label, /앱은 확인 안 함/);
  assert.match(v.text, /확인하지 않았어요/);
  assert.equal(v.steps[4].state, "skipped");
  assert.equal(v.steps[5].state, "pending");
  const checked = view({ appVerification: "앱 자료의 커밋 일치" });
  assert.equal(checked.steps[5].state, "done");
  assert.equal(checked.tone, "ok");
});

test("DA-3 실패한 실제 단계에만 실패 표시하고 다음 단계는 비운다", () => {
  for (const [reason, index] of [["JENKINS_FAILURE", 3], ["QUEUE_CANCELLED", 2], ["TUNNEL_UNAVAILABLE", 1]] as const) {
    const v = view({ status: "failed", reason });
    assert.equal(v.steps[index].state, "failed");
    assert.ok(v.steps.slice(index + 1).every((s: any) => s.state === "pending"));
  }
  const unknown = view({ status: "unknown", reason: "POST_OUTCOME_UNKNOWN" });
  assert.notEqual(unknown.tone, "ok");
  assert.ok(unknown.steps.every((s: any) => s.state !== "done"));
});

test("DA-3 좁은 폭에 현재 단계와 막대, 원값은 상태 상자 끝 하나, 요청 전 안내 없음", () => {
  const s = source().slice(source().indexOf("export function DeploymentStatus"), source().indexOf("function useDeployReadable"));
  assert.match(s, /<DeployProgress/);
  assert.match(s, /<StatusStrip[^]*?code=\{why.code\}/);
  assert.doesNotMatch(s, /직전에|<CodeHint|appVerificationText/);
});
