import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";
import { templateCardClosed, templateStage } from "../../ui/src/lib/observe.ts";
import * as pickup from "../../ui/src/lib/pickup.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as setup from "../../ui/src/lib/setup.ts";

const proposal = { id: "t3", hash: "h3", status: "proposed", version: 3, test: null, approvalId: "card-3" };
const approved = { status: "applied", answer: "approve", identityVerified: true, channel: "web" } as const;
const closed = { ...approved, answer: "reject" };
const tested = (version: number) => ({
  id: `t${version}`, hash: `h${version}`, version, status: "applied", approvalId: `card-${version}`, card: approved,
  test: { templateId: `t${version}`, hash: `h${version}`, ok: true, steps: Array.from({ length: 6 }, () => ({ ok: true })) },
});

test("OFL1 닫힌 고정 카드에는 새 판 제안을 안내하고 열려 있거나 접수된 카드는 적용을 안내한다", () => {
  for (const status of ["applied", "expired", "superseded"] as const) {
    const t = { ...proposal, card: { ...closed, status } };
    assert.equal(templateCardClosed(t), true, status);
    const stage = templateStage([t]);
    assert.equal(stage.label, "카드 닫힘", status);
    assert.match(stage.text, /v3.*닫혔어요.*새 판을 제안해요/, status);
  }
  for (const status of ["open", "answered"] as const) {
    const t = { ...proposal, card: { ...closed, status } };
    assert.equal(templateCardClosed(t), false, status);
    assert.equal(templateStage([t]).label, "카드 적용 대기");
  }
  assert.equal(templateCardClosed({ ...proposal, card: null }), false);
  assert.equal(templateCardClosed(tested(2)), false);
});

test("OFL1 닫힌 최신 카드 대신 적용·시험을 마친 낮은 판 중 가장 최신 판을 켜도록 안내한다", () => {
  // API 에서는 나오지 않는 조합으로 머리 띠의 기존 낮은 판 선택을 확인한다.
  const newest = { ...proposal, approvalId: null, card: closed };
  assert.equal(templateStage([tested(1), newest, tested(2)]).label, "켜기 대기");
  assert.match(templateStage([tested(1), newest, tested(2)]).text, /v3.*닫혔어요.*v2.*켜기/);
  for (const unavailable of [
    { ...tested(2), card: closed },
    { ...tested(2), card: { ...approved, identityVerified: false } },
    { ...tested(2), card: { ...approved, channel: "messenger" } },
    { ...tested(2), test: { ...tested(2).test, hash: "stale" } },
    { ...tested(2), test: { ...tested(2).test, steps: [{ ok: true }] } },
  ]) {
    assert.equal(templateStage([newest, unavailable, tested(1)]).label, "카드 닫힘");
  }
  assert.equal(templateStage([newest, { ...tested(1), status: "enabled" }]).label, "정기 읽기 켜짐");
});

test("OFL1 더 높은 판에 고정 카드가 있으면 낮은 판이 시험을 통과했어도 새 판 제안을 안내한다", () => {
  for (const status of ["applied", "expired"] as const) {
    const stage = templateStage([tested(2), { ...proposal, card: { ...closed, status } }]);
    assert.equal(stage.label, "카드 닫힘");
    assert.match(stage.text, /새 판을 제안해요/);
    assert.doesNotMatch(stage.text, /켜기/);
  }
});

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const isNode = (value: unknown): value is Node => !!value && typeof value === "object" && "children" in value;
const nodes = (value: unknown): Node[] => Array.isArray(value) ? value.flatMap(nodes) : isNode(value) ? [value, ...nodes(value.children)] : [];
const text = (value: unknown): string => Array.isArray(value) ? value.map(text).join("") : isNode(value) ? text(value.children) : typeof value === "string" || typeof value === "number" ? String(value) : "";

function screen(file: string, exported: string, props: object, useApi: (path: string) => object) {
  const source = readFileSync(new URL(`../../ui/src/${file}`, import.meta.url), "utf8");
  const module = { exports: {} as Record<string, (props: object) => Node> };
  const names = new Proxy({}, { get: (_, name) => String(name) });
  const imports: Record<string, unknown> = {
    react: { useState: (value: unknown) => [value, () => {}] },
    "@/hooks/use-api": { useApi },
    "@/hooks/use-activity": { useActivity: () => ({ runs: [], connected: false }) },
    "@/hooks/use-directory": { useDir: () => ({}) },
    "@/hooks/use-permit": { usePermit: () => ({ why: () => null }) },
    "@/lib/api": { enc: encodeURIComponent },
    "@/lib/labels": labels,
    "@/lib/pickup": pickup,
    "@/lib/plain": plain,
    "@/lib/setup": setup,
    "@/components/provenance": { CHANGE_STATE: { open: { tone: "info", text: "열림" } }, isWebUrl: () => false },
  };
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children }),
    require: (name: string) => imports[name] ?? names,
  });
  return nodes(module.exports[exported]!(props));
}

const hostProps = { trackerId: "tr-1", projectId: "prj-1", kind: "github", onChange() {} };
const change = { id: "hc-1", display: "#7", title: "로그 점검", state: "open", status: "ok", evidence: [], bound: null };

test("OFC2 바깥 변경을 다시 읽지 못해도 받은 줄과 줄 단추를 유지하고 위에 다시 읽기를 표시한다", () => {
  let reloaded = 0;
  const reload = () => { reloaded++; };
  const components = screen("components/host-changes.tsx", "HostChanges", hostProps, () => ({ data: { changes: [change] }, error: new Error("읽기 실패"), reload }));
  const notice = components.findIndex((n) => n.type === "Notice");
  const row = components.findIndex((n) => typeof n.type === "function" && n.type.name === "ChangeRow");
  assert.ok(notice >= 0 && notice < row, "다시 읽기 알림이 기존 행 위에 있어야 한다");
  assert.equal(components.some((n) => n.type === "ErrorState"), false);
  assert.match(text(components[notice]), /다시 읽지 못했어요/);
  assert.equal(text(components[notice]!.props.action), "다시 읽기");
  components[notice]!.props.action.props.onClick();
  assert.equal(reloaded, 1);
  assert.equal(components[row]!.props.c, change);
  const rowComponent = components[row]!.type as (props: object) => Node;
  const actions = nodes(rowComponent(components[row]!.props)).filter((n) => n.type === "ActionButton");
  assert.deepEqual(actions.map((n) => text(n).trim()), ["다시 읽기", "지우기"]);
  assert.ok(actions.every((n) => n.props.disabled === false));
});

test("OFC2 바깥 변경을 처음 읽지 못하면 0건이나 목록 대신 오류 상자와 다시 읽기를 표시한다", () => {
  const error = new Error("읽기 실패");
  const reload = () => {};
  const components = screen("components/host-changes.tsx", "HostChanges", hostProps, () => ({ error, reload }));
  const failure = components.find((n) => n.type === "ErrorState");
  assert.equal(failure?.props.error, error);
  assert.equal(failure?.props.onRetry, reload);
  assert.equal(components.some((n) => n.type === "ListGroup" || n.type === "Notice"), false);
  assert.match(text(components[0]), /확인 못 함/);
  assert.doesNotMatch(text(components[0]), /아직 없음|0개/);
});

test("OFC2 지난 조회가 비어 있었어도 다시 읽지 못하면 지금 개수는 확인 못 함으로 표시한다", () => {
  const components = screen("components/host-changes.tsx", "HostChanges", hostProps, () => ({ data: { changes: [] }, error: new Error("읽기 실패") }));
  assert.ok(components.some((n) => n.type === "Notice"));
  assert.doesNotMatch(text(components[0]), /아직 없음|0개/);
  assert.match(text(components[0]), /확인 못 함/);
});

const held = { id: "run-1", status: "held", refs: {}, outcome: "admission:BUDGET_UNSET" };
const later = { ...held, id: "run-2", status: "failed", outcome: "brain:failed" };

function blockedStrip(blockedBy: { kind: "run"; runId: string } | { kind: "manual" } | null | undefined, runs: (typeof held)[]) {
  const work = { id: "w", title: "일", projectId: "prj-1", projectName: "프로젝트", status: "blocked", source: "local", createdBy: "system", blockedBy };
  return screen("pages/work.tsx", "WorkItemPage", { id: work.id }, (path) => ({
    data: path.endsWith("/runs") ? { runs, startCards: [], queue: [] } : work,
  })).find((n) => n.type === "StatusStrip")!;
}

test("RV3-M2 예산 보류가 끝난 뒤 막은 이슈는 과거 예산 대신 다시 여는 길을 표시한다", () => {
  const strip = blockedStrip({ kind: "manual" }, [held]);
  assert.match(text(strip), /막힌 까닭이 기록되지 않았어요/);
  assert.doesNotMatch(text(strip), /예산|원인을 푼 뒤/);
  assert.equal(strip.props.code, null);
  assert.equal(text(strip.props.action), "할 일로 되돌리기");
});

test("RV3-M2 이슈가 막힌 뒤 위임을 시도해도 그 실행을 막힘의 원인으로 표시하지 않는다", () => {
  const strip = blockedStrip({ kind: "manual" }, [later, held]);
  assert.match(text(strip), /막힌 까닭이 기록되지 않았어요/);
  assert.equal(strip.props.code, null);
  assert.equal(text(strip.props.action), "할 일로 되돌리기");
});

test("RV3-M2 막힘 기록이 없거나 해당 실행을 찾지 못하면 이유를 최근 위임 기록으로만 표시한다", () => {
  const candidate = { ...later, status: "succeeded", outcome: "candidate" };
  for (const blockedBy of [undefined, null, { kind: "run", runId: "missing" }] as const) {
    const strip = blockedStrip(blockedBy, [candidate, held]);
    assert.match(text(strip), /최근 위임 기록.*예산이 정해지지 않아 막혔어요/);
    assert.doesNotMatch(text(strip), /원인을 푼 뒤/);
    assert.equal(strip.props.code, null);
    assert.equal(text(strip.props.action), "할 일로 되돌리기");
  }
});

test("RV3-M2 막힘을 일으킨 위임의 예산 안내를 유지한다", () => {
  const strip = blockedStrip({ kind: "run", runId: held.id }, [later, held]);
  assert.match(text(strip), /예산이 정해지지 않아 막혔어요/);
  assert.equal(strip.props.code, "BUDGET_UNSET");
  assert.ok(nodes(strip.props.action).some((n) => n.type === "a" && n.props.href === "#/budget"));
});
