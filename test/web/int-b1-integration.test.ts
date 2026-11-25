// 묶음 1(ORB-233·236·244·245)을 합친 뒤에만 생긴 빈틈 - 각 가지 시험이 서로의 규칙을 몰라 놓친 것.
// ① ORB-236 '새 일감을 트래커에도 만들기' 스위치도 ORB-244 권한 판단(전체 owner 만)으로 끄고 이유를 보인다.
// ② ORB-245 다른 탭 로그인이 바뀐 옛 탭에서는 ORB-244 usePermit 이 옛 사람 + 새 쿠키의 프로젝트 역할을 섞지 않고 모두 끈다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as permissions from "../../ui/src/lib/permissions.ts";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("INT-B1 ② 옛 탭: 내 역할은 이 탭 사람 것일 때만 받는다 - 띠 전이든 뒤든(응답 순서 무관) 새 사람의 역할을 섞지 않고, 주인이 다르면 세션을 다시 확인한다", async () => {
  const { rolesForMe } = await import("../../ui/src/lib/session-change.ts");
  // Codex 재현: 옛 계정 A(전체 approver, P 구성원 아님) + 새 쿠키로 읽은 역할 {P: owner} → 섞으면 관리가 열린다
  const A = { id: "a", role: "approver" };
  assert.equal(permissions.whyNot("manage", A, { P: "owner" }, "P"), null, "전제: 섞인 입력이면 순수 판단은 허용한다");
  const held = { current: null as Record<string, string> | null };
  assert.deepEqual(rolesForMe("a", undefined, held), { roles: null, foreign: false }, "아직 못 읽었으면 모름");
  assert.deepEqual(rolesForMe("a", { rolesFor: "a", myRoles: {} }, held), { roles: {}, foreign: false });
  // 띠가 뜨기 **전에** 새 쿠키(B)의 응답이 먼저 와도(R4 재현) 받지 않는다
  const raced = rolesForMe("a", { rolesFor: "b", myRoles: { P: "owner" } }, held);
  assert.deepEqual(raced, { roles: {}, foreign: true }, "옛 탭이 다른 사람의 역할을 받았다");
  assert.equal(permissions.whyNot("manage", A, raced.roles, "P"), permissions.WHY_MANAGE, "옛 사람 + 새 역할로 관리가 열렸다");
  // 반대 조합(A 는 owner 였고 B 는 구성원 아님)도 갑자기 닫혀 열린 창의 적던 값이 사라지지 않는다 - 이전 값 그대로
  const h2 = { current: null as Record<string, string> | null };
  rolesForMe("a", { rolesFor: "a", myRoles: { P: "owner" } }, h2);
  assert.deepEqual(rolesForMe("a", { rolesFor: "b", myRoles: {} }, h2).roles, { P: "owner" });
  // 주인을 모르는 응답은 받지 않는다(fail-closed) - 세션 확인 신호는 주인이 분명히 다를 때만
  assert.deepEqual(rolesForMe("a", { myRoles: { P: "owner" } }, { current: null }), { roles: null, foreign: false });
  // 연결: 서버가 주인을 싣고, 목록이 이 판단을 쓰고, 주인이 다르면 세션을 다시 확인한다
  assert.match(readFileSync(new URL("../../src/web/api/core.ts", import.meta.url), "utf8"), /myRoles: myRolesOf\(app, person\.id\), rolesFor: person\.id \}/);
  const dir = ui("hooks/use-directory.tsx");
  assert.match(dir, /const \{ roles: myRoles, foreign \} = rolesForMe\(me, projects\.data, heldRoles\);/);
  assert.match(dir, /if \(foreign\) recheckSession\(\);/);
  assert.match(dir, /^\s+myRoles,$/m);
  // 권한 판단 자체는 띠로 바꾸지 않는다 - 열린 만들기 창이 '할 수 없음' 으로 바뀌어 적던 값을 잃지 않게(ORB-245 인수조건)
  assert.doesNotMatch(ui("hooks/use-permit.ts"), /sessionChangeStore/);
});

test("INT-B1 ① 트래커 '새 이슈를 트래커에도 만들기' 켜기·끄기: 전체 owner 가 아니면 끄고 이유를 보인다(ORB-244 판단 그대로)", () => {
  const s = ui("pages/trackers.tsx");
  const fn = s.slice(s.indexOf("function ExportSwitch("), s.indexOf("export function TrackerExports("));
  assert.match(fn, /const ownerWhy = usePermit\(\)\.why\("owner"\);/);
  const off = fn.slice(fn.indexOf("{t.exportNew ? ("), fn.indexOf(") : ("));
  assert.match(off, /disabled=\{ownerWhy !== null\}/, "끄기가 권한과 무관하게 켜져 있다");
  assert.match(fn, /disabled=\{jqlOnly \|\| ownerWhy !== null\}/, "켜기가 권한과 무관하게 켜져 있다");
  assert.match(fn, /<Why why=\{ownerWhy\} className="w-full" \/>/, "꺼진 이유가 보이지 않는다");
  // 판단 자체: 전체 owner 만 null
  assert.equal(permissions.whyNot("owner", { id: "o", role: "owner" }, {}), null);
  assert.equal(permissions.whyNot("owner", { id: "a", role: "approver" }, { P: "owner" }), permissions.WHY_OWNER);
  assert.equal(permissions.whyNot("owner", { id: "v", role: "viewer" }, {}), permissions.WHY_VIEWER);
});

test("INT-B1 ③ 옛 탭: 버튼이 놓쳐도(서버 권한 값으로 켠 배포 버튼·이미 열린 확인창) 바꾸는 요청은 보내지 않는다 - 읽기는 그대로", async () => {
  const { ApiError, api, setMutationBlock } = await import("../../ui/src/lib/api.ts");
  const { SESSION_CHANGED_REASON } = await import("../../ui/src/lib/session-change.ts");
  const realFetch = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (_url: string, init?: { method?: string }) => {
    sent.push(init?.method ?? "GET");
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  let changed = true;
  setMutationBlock(() => (changed ? SESSION_CHANGED_REASON : null));
  try {
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
      await assert.rejects(api(m, "/api/deploy/default", {}), (e: unknown) => e instanceof ApiError && e.code === "SESSION_CHANGED" && e.message === SESSION_CHANGED_REASON, m);
    }
    assert.deepEqual(sent, [], "옛 탭에서 바꾸는 요청을 보냈다");
    await api("GET", "/api/session");
    assert.deepEqual(sent, ["GET"], "읽기까지 막았다");
    changed = false;
    await api("POST", "/api/x", {});
    assert.deepEqual(sent, ["GET", "POST"]);
  } finally {
    globalThis.fetch = realFetch;
    setMutationBlock(() => null);
  }
  assert.match(ui("main.tsx"), /setMutationBlock\(\(\) => \(sessionChangeStore\.get\(\) !== null \? SESSION_CHANGED_REASON : null\)\);/);
  // 모든 실행 버튼(ActionButton)도 띠를 본다 - 배포 화면처럼 usePermit 을 안 쓰는 버튼까지
  const common = ui("components/common.tsx");
  assert.match(common, /const sessionChanged = useStore\(sessionChangeStore\) !== null;/);
  assert.match(common, /disabled=\{stale \|\| frozen === null \|\| off\}/);
});

/** 진짜 ui/button.tsx 를 그린다 - 세션 변경 띠 유무만 시험이 준다. */
function renderButton(props: Record<string, unknown>, changed: boolean) {
  const module = { exports: {} as Record<string, any> };
  const SC = { k: "sessionChangeStore" };
  runInNewContext(transformSync(ui("components/ui/button.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, p: Record<string, any> | null, ...children: unknown[]) => ({ type, props: p ?? {}, children }),
    require(name: string) {
      if (name === "react") return {};
      if (name === "class-variance-authority") return { cva: () => () => "" };
      if (name === "cn") return { cn: () => "" };
      if (name === "radix-ui") return { Slot: { Root: "Slot" } };
      if (name === "@/lib/session-change") return { SESSION_CHANGED_REASON: "다른 탭에서 로그인이 바뀌었어요 - 새로 고침해 주세요" };
      if (name === "@/lib/store") return { sessionChangeStore: SC, useStore: (s: unknown) => (s === SC && changed ? { name: "주인", samePerson: false } : null) };
      throw new Error(`모르는 import: ${name}`);
    },
  });
  return module.exports.Button(props).props as Record<string, unknown>;
}

test("INT-B1 ④ 옛 탭: 공통 Button 의 폼 제출 버튼(배포 카드 받기·연결 정보 저장·비밀 저장 등)은 꺼지고 이유를 보인다 - 찾기 폼·일반 버튼은 그대로", async () => {
  const on = renderButton({ type: "submit", children: "내용을 고정하고 카드 받기", disabled: false }, true);
  assert.equal(on.disabled, true, "옛 탭에서 제출 버튼이 켜져 있다");
  assert.match(String(on.title), /다른 탭에서 로그인이 바뀌었어요/);
  assert.equal(renderButton({ type: "submit", disabled: false }, false).disabled, false, "띠가 없는데 껐다");
  assert.equal(renderButton({ type: "submit", keepOnSessionChange: true }, true).disabled, undefined, "읽기만 하는 찾기 폼까지 껐다");
  assert.equal(renderButton({ type: "button", onClick() {} }, true).disabled, undefined, "읽기용 일반 버튼(탭·펼치기)까지 껐다");
  assert.equal("keepOnSessionChange" in renderButton({ type: "submit", keepOnSessionChange: true }, true), false, "DOM 에 모르는 속성을 넘긴다");
  // 실제 배포 폼의 JSX로 진행 문구와 props를 계산한 뒤 진짜 공통 Button을 그린다.
  const deploy = ui("components/deploy.tsx");
  const submits = [...deploy.matchAll(/<Button\b[^>]*\btype="submit"[^>]*>[\s\S]*?<\/Button>/g)].map(m => m[0]);
  for (const [label, pendingLabel] of [["저장", "저장 중…"], ["연결 정보 저장", "저장 중…"], ["내용을 고정하고 카드 받기", "받는 중…"]] as const) {
    const matching = submits.filter(source => source.includes(`"${label}"`));
    assert.equal(matching.length, 1, `${label}: 실제 제출 버튼이 하나여야 한다`);
    const code = transformSync(`module.exports = (${matching[0]});`, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code;
    for (const busy of [false, true]) for (const changed of [false, true]) {
      const module = { exports: {} as Record<string, unknown> };
      runInNewContext(code, {
        module, busy, blocked: false, saveWhy: null, id: "save", target: {}, rootCommit: "root", actionVariant: "outline",
        needHead: false, // ORB-434: 커밋을 읽은 뒤 - 읽기 전에 꺼지는 것은 bm-da-deploy 의 ORB-434 시험이 본다
        hidden: false, followMoved: false, // 리뷰 C2: 값을 가리지 않았고 이어서 배포 409 가 아닐 때 - 그 꺼짐은 bm-da-deploy 의 리뷰 C2 시험이 본다
        Button: (props: Record<string, unknown>) => renderButton(props, changed),
        jsx: (type: (props: Record<string, unknown>) => unknown, props: Record<string, unknown>, ...children: unknown[]) => type({ ...props, children }),
      });
      assert.equal(module.exports.type, "submit", label);
      assert.equal(module.exports["data-variant"], "outline", label);
      assert.equal((module.exports.children as string[]).join(""), busy ? pendingLabel : label);
      assert.equal(module.exports.disabled, busy || changed, `${label}: busy=${busy}, changed=${changed}`);
      if (changed) assert.match(String(module.exports.title), /다른 탭에서 로그인이 바뀌었어요/, label);
    }
  }
  assert.match(ui("pages/memory.tsx"), /<Button type="submit" keepOnSessionChange/);
  // 폼 제출 자체도(Enter 포함) 화면 처리기에 닿기 전에 막는다
  const { submitBlocked } = await import("../../ui/src/lib/session-change.ts");
  const form = (role: string | null) => ({ matches: (sel: string) => role !== null && sel === `[role="${role}"]` });
  assert.equal(submitBlocked(true, form(null)), true);
  assert.equal(submitBlocked(true, form("search")), false);
  assert.equal(submitBlocked(false, form(null)), false);
  assert.equal(submitBlocked(true, null), true, "모르는 대상은 막는다(fail-closed)");
  const main = ui("main.tsx");
  assert.match(main, /document\.addEventListener\("submit", \(e\) => blockStaleSubmit\(e\), true\);/);
  assert.match(main, /if \(!submitBlocked\(sessionChangeStore\.get\(\) !== null, e\.target\)\) return;\n\s+e\.preventDefault\(\);\n\s+e\.stopPropagation\(\);/);
});
