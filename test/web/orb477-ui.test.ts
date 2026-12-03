import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";

const now = Date.parse("2026-11-27T00:00:00Z");
const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
const requireUi = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = requireUi("react");
const jsx = requireUi("react/jsx-runtime");
const repos = [{ rootCommit: "a", name: "결제" }, { rootCommit: "b", name: "주문" }, { rootCommit: "c", name: "화면" }];
const parent = { id: "parent", projectId: "p", status: "todo" };
const CHILDREN_PATH = "/api/work?parentId=parent";
const child = (id: string, title: string, repoRoot: string | null, status: string, dependsOn: string[] = []) =>
  ({ ...parent, id, parentId: parent.id, title, repoRoot, status, dependsOn, updatedAt: "2026-11-26T00:00:00Z" });
const first = child("first", "결제 응답 추가", "a", "done");
const second = child("second", "주문 호출 변경", "b", "in_progress", [first.id]);
const third = child("third", "화면 연결", "c", "todo", [second.id]);
const existingStage = child("existing-1", "넓히기: 결제 응답", "a", "todo");

type Props = {
  children?: unknown;
  id?: string;
  disabled?: boolean;
  disabledReason?: string;
  busyLabel?: string;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  onAct?: (value?: unknown) => Promise<unknown>;
  after?: (result: unknown) => void;
};
type Effect = () => void | (() => void);
class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = "BAD_INPUT") {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

/** 실제 React로 그리며 화면의 prop 콜백과 효과를 시험에서 실행한다. */
function screen(options: {
  repos?: typeof repos;
  items?: ReturnType<typeof child>[];
  project?: { id: string; repos: typeof repos } | null;
  reads?: Record<string, unknown>;
  rejected?: number;
  rejection?: ApiError;
  disconnected?: number;
  nullResponse?: number;
  savedTitles?: readonly (string | null)[];
  why?: string;
} = {}) {
  const slots: unknown[] = [];
  const props: Props[] = [];
  const effects: Effect[] = [];
  const gets: string[] = [];
  const posts: { path: string; body: unknown }[] = [];
  const changed = { list: 0, signal: 0 };
  const track = (p: Props) => {
    if (p?.onClick || p?.onChange || p?.onAct) props.push(p);
  };
  const children = { items: options.items ?? [] };
  const saved = [...children.items];
  let stateIndex = 0;
  let stateCount = 0;
  const draw = activityRender(now, {
    source: `${work}
      export { SubIssues, EcmProposal, WaitingNote };
      export { NoPolicyHelp } from "@/components/check-help";
      export { TooltipProvider } from "@/components/ui/tooltip";
      const { AbortController, setTimeout, clearTimeout } = require("orb477-test-globals");
    `,
    wrapper: "TooltipProvider",
    mocks: {
      "orb477-test-globals": { AbortController, setTimeout, clearTimeout },
      react: {
        ...React,
        useState(initial: unknown) {
          const index = stateIndex++;
          if (index >= stateCount) return React.useState(initial);
          const [value] = React.useState(index in slots ? slots[index] : initial);
          return [value, (next: unknown) => { slots[index] = next; }];
        },
        useEffect(effect: Effect) { effects.push(effect); },
      },
      "react/jsx-runtime": {
        ...jsx,
        jsx(type: unknown, p: Props, key?: string) { track(p); return jsx.jsx(type, p, key); },
        jsxs(type: unknown, p: Props, key?: string) { track(p); return jsx.jsxs(type, p, key); },
      },
      "@/hooks/use-directory": { useDir: () => ({ work: [], projectOf: () => options.project === null ? undefined : options.project ?? { id: parent.projectId, repos: options.repos ?? repos } }) },
      "@/hooks/use-permit": { usePermit: () => ({ why: () => options.why ?? null }) },
      "@/hooks/use-api": {
        useNow: () => now,
        useApi: (path: string) => ({ data: path === CHILDREN_PATH ? children : undefined, reload() { changed.list++; } }),
      },
      "@/lib/store": { useStore: () => null, bumpChange() { changed.signal++; } },
      "@/lib/api": {
        ApiError, enc: encodeURIComponent,
        async get(path: string) {
          gets.push(path);
          const value = options.reads && Object.hasOwn(options.reads, path) ? options.reads[path] : path === CHILDREN_PATH ? { items: saved } : undefined;
          if (value instanceof Error) throw value;
          return value;
        },
        async post(path: string, body: { title: string; repoRoot?: string; dependsOn?: string[] }) {
          posts.push({ path, body: plain(body) });
          if (posts.length === options.rejected) throw options.rejection ?? new ApiError(400, "선택한 저장소를 확인해 주세요");
          if (posts.length === options.disconnected) throw new Error("응답을 읽지 못했어요");
          if (posts.length === options.nullResponse) return null;
          const id = `made-${posts.length}`;
          const savedTitle = options.savedTitles?.[posts.length - 1];
          const authored = child(id, savedTitle ?? body.title, body.repoRoot ?? null, "todo", body.dependsOn);
          saved.push(authored);
          return savedTitle === null ? { id } : authored;
        },
      },
    },
  });
  const render = (name: string, p: object, count = 0) => {
    stateIndex = 0;
    stateCount = count;
    props.length = 0;
    effects.length = 0;
    return draw(name, p).replaceAll("<!-- -->", "");
  };
  const proposal = () => render("EcmProposal", {
    w: parent, repos: options.repos ?? repos, items: children.items, why: options.why ?? null,
    onChanged() { changed.list++; changed.signal++; },
  }, 6);
  const list = () => render("SubIssues", { w: parent }, 2);
  const click = (label: string) => props.find((p) => p.children === label && p.onClick)?.onClick?.();
  const input = (id: string, value: string) => props.find((p) => p.id === id && p.onChange)?.onChange?.({ target: { value } });
  const submit = async (label: string) => {
    const button = props.find((p) => p.children === label && p.onAct);
    assert.ok(button, label);
    assert.equal(button.disabled, false);
    const result = await button.onAct!();
    button.after?.(result);
  };
  const readExternal = async () => {
    for (const effect of effects) effect();
    await setImmediate();
  };
  const remount = () => { slots.length = 0; };
  return { render, proposal, list, click, input, submit, readExternal, remount, gets, posts, saved, changed };
}

function fill(s: ReturnType<typeof screen>, change = "결제 응답") {
  s.proposal();
  s.click("3단계로 나누기");
  assert.match(s.proposal(), /바꿀 것/);
  s.input("ecm-change", change);
  s.proposal();
  s.input("ecm-provider", "a");
  s.proposal();
  s.input("ecm-consumer", "b");
  return s.proposal();
}

test("하위 이슈 아래에 저장소별 ①②③과 기호·상태·앞 이슈 링크를 보여 준다", () => {
  const html = screen({ items: [third, first, second] }).list();
  assert.match(html, /저장소별 진행[\s\S]*① 결제[\s\S]*✓[^>]*>[\s\S]*끝남[\s\S]*② 주문[\s\S]*진행 중[\s\S]*③ 화면[\s\S]*기다림/);
  assert.match(html, /<a [^>]*href="#\/work\/second"[^>]*>먼저: 주문 호출 변경<\/a>/);
  assert.match(html, /❗/);
  assert.match(html, /●/);
});

test("하위 이슈가 없거나 저장소가 하나면 원래 목록을 유지한다", () => {
  const empty = screen().list();
  assert.match(empty, /하위 이슈가 없어요\./);
  assert.doesNotMatch(empty, /저장소별 진행/);
  const one = screen({ items: [first, second], repos: repos.slice(0, 1) }).list();
  assert.doesNotMatch(one, /저장소별 진행/);
  assert.match(one, /❗ 먼저: 결제 응답 추가|주문 호출 변경/);
});

test("앞 이슈를 찾지 못하면 확인 못 함과 다음 행동 링크를 그린다", async () => {
  const s = screen({ items: [child("child", "후속 작업", "a", "todo", ["missing"])], reads: { "/api/work/missing": new ApiError(404, "못 찾음") } });
  s.list();
  await s.readExternal();
  const html = s.list();
  assert.deepEqual(s.gets, ["/api/work/missing"]);
  assert.match(html, /확인 못 함[\s\S]*앞 이슈를 확인하지 못했어요/);
  assert.match(html, /href="#\/work\/missing"[^>]*>앞 이슈를 열어 상태를 확인해 주세요/);
});

test("형제 밖 같은 프로젝트 이슈를 실제 읽기 경로로 확인하고 상세 기다림과 같은 결과를 그린다", async () => {
  const w = child("child", "후속 작업", "a", "todo", ["outside"]);
  for (const status of ["done", "cancelled"]) {
    const outside = child("outside", "밖에서 바꾸기", "b", status);
    const s = screen({ items: [w], reads: { "/api/work/outside": outside } });
    const reading = s.list();
    assert.match(reading, /읽는 중/);
    assert.doesNotMatch(reading, /확인 못 함|진행 중|기다림/);
    await s.readExternal();
    assert.deepEqual(s.gets, ["/api/work/outside"]);
    const summary = s.list();
    const detail = s.render("WaitingNote", { w: { ...w, waitingOn: status === "done" ? [] : [outside] } });
    if (status === "done") {
      assert.match(summary, /진행 중/);
      assert.doesNotMatch(summary, /확인 못 함|기다림/);
      assert.equal(detail, "");
    } else {
      assert.match(summary, /기다림[\s\S]*밖에서 바꾸기/);
      assert.match(detail, /밖에서 바꾸기/);
    }
  }
});

test("다른 프로젝트 응답과 20개를 넘긴 형제 밖 조회는 확인 못 함으로 남는다", async () => {
  const outside = { ...child("outside", "다른 프로젝트 제목", "b", "done"), projectId: "other" };
  const s = screen({ items: [child("k", "하위 이슈", "a", "todo", [outside.id])], reads: { "/api/work/outside": outside } });
  s.list();
  await s.readExternal();
  assert.match(s.list(), /확인 못 함/);
  assert.doesNotMatch(s.list(), /다른 프로젝트 제목/);
  const many = screen({ items: [child("k", "하위 이슈", "a", "todo", Array.from({ length: 21 }, (_, i) => `external-${i}`))] });
  many.list();
  await many.readExternal();
  assert.deepEqual(many.gets, []);
  assert.match(many.list(), /확인 못 함/);
});

test("저장소를 골라야 하는 하위 이슈에 이유와 상세 링크를 준다", () => {
  const html = screen({ items: [child("unpicked", "저장소 필요한 이슈", null, "todo")] }).list();
  assert.match(html, /href="#\/work\/unpicked"[^>]*>저장소를 골라 주세요<\/a> - 고르기 전에는 위임할 수 없어요/);
});

test("막힘과 취소는 끝나지 않은 앞 이슈 링크를 진행 표에서도 보여 준다", () => {
  const prior = child("prior", "먼저 해야 하는 작업", "a", "todo");
  const blocked = child("blocked", "막힌 하위 이슈", "b", "blocked", [prior.id]);
  const cancelled = child("cancelled", "취소한 하위 이슈", "c", "cancelled", [prior.id]);
  const html = screen({ items: [prior, blocked, cancelled] }).list();
  for (const [title, label] of [[blocked.title, "막힘"], [cancelled.title, "취소됨"]] as const) {
    const row = html.split(`${title}</a>`)[1]?.split("</li>")[0] ?? "";
    assert.match(row, new RegExp(label));
    assert.match(row, /href="#\/work\/prior"[^>]*>먼저 해야 하는 작업/);
  }
});

test("앞 이슈를 못 읽으면 막힘·취소는 안내를 덧붙이고 진행 중은 확인 못 함으로 그린다", async () => {
  const blocked = child("blocked", "막힌 하위 이슈", "a", "blocked", ["missing"]);
  const cancelled = child("cancelled", "취소한 하위 이슈", "b", "cancelled", ["missing"]);
  const active = child("active", "진행 중인 하위 이슈", "c", "in_progress", ["missing"]);
  const s = screen({ items: [blocked, cancelled, active], reads: { "/api/work/missing": new ApiError(404, "이슈가 없어요") } });
  s.list();
  await s.readExternal();
  const html = s.list();
  for (const [issue, label] of [[blocked, "막힘"], [cancelled, "취소됨"]] as const) {
    const row = html.split(`${issue.title}</a>`)[1]?.split("</li>")[0] ?? "";
    assert.match(row, new RegExp(label));
    assert.match(row, /앞 이슈는 확인하지 못했어요/);
    assert.doesNotMatch(row, /확인 못 함/);
  }
  const activeRow = html.split(`${active.title}</a>`)[1]?.split("</li>")[0] ?? "";
  assert.match(activeRow, /확인 못 함/);
  assert.doesNotMatch(activeRow, /진행 중/);
});

test("3단계 버튼을 열고 입력하면 세 줄을 미리 보며 확인 전 POST는 0건이다", () => {
  const s = screen();
  assert.match(s.list(), /하위 이슈 더하기[\s\S]*3단계로 나누기/);
  assert.doesNotMatch(s.proposal(), /바꿀 것/);
  const preview = fill(s);
  assert.match(preview, /① 넓히기: 결제 응답[\s\S]*② 쓰는 쪽 옮기기: 결제 응답[\s\S]*③ 옛 것 지우기: 결제 응답/);
  assert.match(preview, /저장소 주문[\s\S]*먼저 넓히기: 결제 응답/);
  assert.match(preview, /사람이 정해요[\s\S]*계약 검사 예시/);
  assert.equal(s.posts.length, 0);
});

test("바꿀 것 칸은 191자를 잘라내지 않고 거절하고 190자에서 버튼을 켠다", () => {
  const s = screen();
  const preview = fill(s);
  const field = preview.match(/<input\b[^>]*\bid="ecm-change"[^>]*>/)?.[0];
  assert.ok(field);
  const limit = field.match(/\bmaxlength="(\d+)"/i)?.[1];
  assert.ok(limit === undefined || Number(limit) >= 191, "브라우저가 191번째 글자를 입력에서 잘라내지 않는다");

  s.input("ecm-change", "가".repeat(191));
  const rejected = s.proposal();
  assert.match(rejected, /바꿀 것은 190자까지 적을 수 있어요/);
  assert.match(rejected, /<button[^>]*\bdisabled=""[^>]*>3개 만들기<\/button>/);
  s.input("ecm-change", "가".repeat(190));
  const accepted = s.proposal();
  assert.doesNotMatch(accepted, /바꿀 것은 190자까지 적을 수 있어요/);
  assert.match(accepted, /<button(?![^>]*\bdisabled=)[^>]*>3개 만들기<\/button>/);
  assert.equal(s.posts.length, 0);
});

test("한 저장소에서는 바꿀 것만 묻고, 결정 권한이 없으면 버튼과 이유를 보인다", () => {
  const one = screen({ repos: repos.slice(0, 1) });
  one.proposal();
  one.click("3단계로 나누기");
  assert.match(one.proposal(), /바꿀 것/);
  assert.doesNotMatch(one.proposal(), /만드는 쪽 저장소|쓰는 쪽 저장소/);
  const viewer = screen({ why: "보기만 할 수 있는 계정이에요" });
  const html = viewer.proposal();
  assert.match(html, /<button[^>]*disabled=""[^>]*>3단계로 나누기<\/button>/);
  assert.match(html, /보기만 할 수 있는 계정이에요/);
  assert.equal(viewer.posts.length, 0);
});

test("확인 버튼에서 기존 POST 세 건과 다시 읽기 신호가 이어진다", async () => {
  const s = screen();
  fill(s);
  await s.submit("3개 만들기");
  const html = s.proposal();
  assert.equal(s.posts.length, 3);
  assert.ok(s.posts.every((p) => p.path === "/api/work"));
  assert.deepEqual(s.posts.map((p) => p.body), [
    { projectId: "p", parentId: "parent", title: "넓히기: 결제 응답", repoRoot: "a" },
    { projectId: "p", parentId: "parent", title: "쓰는 쪽 옮기기: 결제 응답", repoRoot: "b", dependsOn: ["made-1"] },
    { projectId: "p", parentId: "parent", title: "옛 것 지우기: 결제 응답", repoRoot: "a", dependsOn: ["made-2"] },
  ]);
  assert.match(html, /하위 이슈 3개를 만들었어요/);
  assert.deepEqual(s.changed, { list: 1, signal: 1 });
});

test("가운데 요청 거절을 알리고, 남은 것만 기존 id를 이어 만들어 중복을 피한다", async () => {
  const s = screen({ rejected: 2 });
  fill(s);
  await s.submit("3개 만들기");
  const partial = s.proposal();
  assert.equal(s.posts.length, 2);
  assert.match(partial, /role="status"[\s\S]*만든 것[\s\S]*href="#\/work\/made-1"[^>]*>넓히기: 결제 응답<\/a>[\s\S]*못 만든 것<\/p><p>2단계 쓰는 쪽 옮기기<\/p>[\s\S]*입력과 만들기 권한을 확인해 주세요[\s\S]*만들지 않은 것<\/p><ul><li>3단계 옛 것 지우기<\/li>/);
  await s.submit("남은 것 만들기");
  assert.deepEqual(s.posts.slice(2).map((p) => (p.body as { dependsOn: string[] }).dependsOn), [["made-1"], ["made-3"]]);
  assert.deepEqual(s.gets, [CHILDREN_PATH, CHILDREN_PATH], "첫 요청과 이어 만들기 모두 새 목록을 읽는다");
  assert.match(s.proposal(), /하위 이슈 3개가 준비됐어요/);
});

const fakeLoginValue = "FAKE-ORBIT-LOGIN-VALUE";

for (const [label, options] of [["예외", { disconnected: 1 }], ["null", { nullResponse: 1 }]] as const) {
  test(`첫 POST 응답을 읽지 못해도 단계 이름만 보인다 / ${label}`, async () => {
    const s = screen(options);
    assert.match(fill(s, fakeLoginValue), new RegExp(`① 넓히기: ${fakeLoginValue}`));
    await s.submit("3개 만들기");
    const html = s.proposal();
    assert.equal(s.posts.length, 1);
    assert.doesNotMatch(html, new RegExp(fakeLoginValue));
    assert.match(html, /생성 결과를 확인하지 못했어요<\/p><p>1단계 넓히기<\/p>/);
    assert.match(html, /만들지 않은 것<\/p><ul><li>2단계 쓰는 쪽 옮기기<\/li><li>3단계 옛 것 지우기<\/li>/);
    assert.match(html, /하위 이슈 다시 읽기/);
    assert.doesNotMatch(html, /남은 것 만들기/);
  });
}

test("서버가 가린 제목만 세 링크에 보이고 생성 결과 어디에도 원문 값이 없다", async () => {
  const s = screen({ savedTitles: ["넓히기: [가린 제목]", "쓰는 쪽 옮기기: [가린 제목]", "옛 것 지우기: [가린 제목]"] });
  fill(s, fakeLoginValue);
  await s.submit("3개 만들기");
  const html = s.proposal();
  assert.equal(s.posts.length, 3);
  assert.doesNotMatch(html, new RegExp(fakeLoginValue));
  assert.match(html, /href="#\/work\/made-1"[^>]*>넓히기: \[가린 제목\]<\/a>/);
  assert.match(html, /href="#\/work\/made-2"[^>]*>쓰는 쪽 옮기기: \[가린 제목\]<\/a>/);
  assert.match(html, /href="#\/work\/made-3"[^>]*>옛 것 지우기: \[가린 제목\]<\/a>/);
});

test("서버 응답에 제목이 없으면 만든 이슈 링크에는 단계 이름만 보인다", async () => {
  const s = screen({ savedTitles: [null, null, null] });
  fill(s, fakeLoginValue);
  await s.submit("3개 만들기");
  const html = s.proposal();
  assert.doesNotMatch(html, new RegExp(fakeLoginValue));
  assert.match(html, /href="#\/work\/made-1"[^>]*>1단계 넓히기<\/a>/);
  assert.match(html, /href="#\/work\/made-2"[^>]*>2단계 쓰는 쪽 옮기기<\/a>/);
  assert.match(html, /href="#\/work\/made-3"[^>]*>3단계 옛 것 지우기<\/a>/);
});

test("서버가 첫 제목을 가리면 부분 실패는 단계 이름으로 알리고 받은 id로 이어 만든다", async () => {
  const s = screen({
    rejected: 2,
    rejection: new ApiError(400, `제목을 확인해 주세요: ${fakeLoginValue}`),
    savedTitles: ["넓히기: [가린 제목]", null, "쓰는 쪽 옮기기: [가린 제목]", "옛 것 지우기: [가린 제목]"],
  });
  fill(s, fakeLoginValue);
  await s.submit("3개 만들기");
  assert.deepEqual(s.saved.map((item) => [item.id, item.title]), [["made-1", "넓히기: [가린 제목]"]]);
  const partial = s.proposal();
  assert.doesNotMatch(partial, new RegExp(fakeLoginValue));
  assert.match(partial, /href="#\/work\/made-1"[^>]*>넓히기: \[가린 제목\]<\/a>/);
  assert.match(partial, /못 만든 것<\/p><p>2단계 쓰는 쪽 옮기기<\/p>[\s\S]*만들지 않은 것<\/p><ul><li>3단계 옛 것 지우기<\/li>/);
  s.saved[0]!.title = "넓히기: [최신 제목]";
  await s.submit("남은 것 만들기");
  assert.deepEqual(s.posts.slice(2).map((p) => p.body), [
    { projectId: "p", parentId: "parent", title: `쓰는 쪽 옮기기: ${fakeLoginValue}`, repoRoot: "b", dependsOn: ["made-1"] },
    { projectId: "p", parentId: "parent", title: `옛 것 지우기: ${fakeLoginValue}`, repoRoot: "a", dependsOn: ["made-3"] },
  ]);
  assert.equal(s.saved.filter(({ title }) => title.startsWith("넓히기:")).length, 1);
  const resumed = s.proposal();
  assert.match(resumed, /하위 이슈 3개가 준비됐어요/);
  assert.match(resumed, /href="#\/work\/made-1"[^>]*>넓히기: \[최신 제목\]<\/a>/);
  assert.doesNotMatch(resumed, new RegExp(fakeLoginValue));
});

test("이어 만들기는 직전에 받은 id가 사라졌거나 취소됐으면 다시 만들지 않는다", async () => {
  for (const cancelled of [false, true]) {
    const s = screen({ rejected: 2 });
    fill(s);
    await s.submit("3개 만들기");
    if (cancelled) s.saved[0]!.status = "cancelled";
    else s.saved.pop();
    s.proposal();
    await s.submit("남은 것 만들기");
    assert.equal(s.posts.length, 2);
    const html = s.proposal();
    assert.match(html, cancelled ? /이미 취소된 이슈예요/ : /먼저 만든 이슈를 찾지 못했어요/);
    assert.doesNotMatch(html, /하위 이슈 3개가 준비됐어요/);
  }
});

test("미리보기에 이미 있는 단계는 표시하고 다시 보내기 직전 읽은 이슈의 id를 잇는다", async () => {
  const s = screen({
    items: [existingStage],
    reads: { [CHILDREN_PATH]: { items: [{ ...existingStage, id: "fresh-1" }, child("similar", "쓰는 쪽 옮기기: 결제 응답 수정", "b", "todo")] } },
  });
  const html = fill(s);
  assert.match(html, /① 넓히기: 결제 응답[\s\S]*?이미 있어요[\s\S]*?② 쓰는 쪽 옮기기: 결제 응답/);
  assert.deepEqual(s.gets, [], "미리보기는 화면에 읽힌 목록을 사용한다");
  await s.submit("3개 만들기");
  assert.deepEqual(s.gets, [CHILDREN_PATH]);
  assert.deepEqual(s.posts.map((p) => p.body), [
    { projectId: "p", parentId: "parent", title: "쓰는 쪽 옮기기: 결제 응답", repoRoot: "b", dependsOn: ["fresh-1"] },
    { projectId: "p", parentId: "parent", title: "옛 것 지우기: 결제 응답", repoRoot: "a", dependsOn: ["made-1"] },
  ]);
});

test("다시 연 화면의 최신 목록에 세 단계가 다 있으면 생성 없이 이미 있다고 알린다", async () => {
  const saved = [existingStage, child("saved-2", "쓰는 쪽 옮기기: 결제 응답", "b", "todo", [existingStage.id]), child("saved-3", "옛 것 지우기: 결제 응답", "a", "todo", ["saved-2"])];
  const s = screen({ reads: { [CHILDREN_PATH]: { items: saved } } });
  fill(s);
  await s.submit("3개 만들기");
  assert.deepEqual(s.posts, []);
  const html = s.proposal();
  assert.match(html, /하위 이슈 3개가 이미 있어요/);
  assert.match(html, /href="#\/work\/saved-3"/);
});

test("제목이 같은 2단계가 앞 이슈를 기다리지 않으면 알림과 링크를 보이고 생성을 멈춘다", async () => {
  const unlinked = child("saved-2", "쓰는 쪽 옮기기: 결제 응답", "b", "todo");
  const s = screen({ items: [existingStage, unlinked] });
  const preview = fill(s);
  assert.match(preview, /① 넓히기: 결제 응답[\s\S]*?이미 있어요/);
  assert.match(preview, /② 쓰는 쪽 옮기기: 결제 응답<\/p><p[^>]*>확인이 필요해요/);
  await s.submit("3개 만들기");
  assert.deepEqual(s.posts, []);
  const html = s.proposal();
  assert.match(html, /먼저 끝나야 할 이슈가 제안과 달라요/);
  assert.match(html, /href="#\/work\/saved-2"/);
  assert.doesNotMatch(html, /하위 이슈 3개/);
});

test("제목이 같은 1단계의 저장소가 다르면 알림과 링크를 보이고 생성을 멈춘다", async () => {
  const s = screen({ items: [{ ...existingStage, repoRoot: "c" }] });
  const preview = fill(s);
  assert.match(preview, /① 넓히기: 결제 응답<\/p><p[^>]*>확인이 필요해요/);
  await s.submit("3개 만들기");
  assert.deepEqual(s.posts, []);
  const html = s.proposal();
  assert.match(html, /저장소가 제안과 달라요/);
  assert.match(html, /href="#\/work\/existing-1"/);
  assert.doesNotMatch(html, /하위 이슈 3개/);
});

test("최신 목록에서 충돌해 멈추면 단계 이름과 링크를 보이고 미리보기 원문은 거둔다", async () => {
  const candidate = { ...existingStage, title: `넓히기: ${fakeLoginValue}`, repoRoot: "c" };
  const s = screen({ reads: { [CHILDREN_PATH]: { items: [candidate] } } });
  assert.match(fill(s, fakeLoginValue), new RegExp(`① 넓히기: ${fakeLoginValue}`));
  await s.submit("3개 만들기");
  const html = s.proposal();
  assert.deepEqual(s.posts, []);
  assert.doesNotMatch(html.replace(/<[^>]*>/g, ""), new RegExp(fakeLoginValue));
  assert.match(html, /role="status"[^>]*><p[^>]*>1단계 넓히기<\/p>[\s\S]*저장소가 제안과 달라요[\s\S]*href="#\/work\/existing-1"[^>]*>이슈 열기/);
  s.input("ecm-change", "새 변경");
  assert.match(s.proposal(), /① 넓히기: 새 변경/);
});

test("충돌 뒤 다시 실행하다 목록 읽기가 실패해도 충돌과 링크를 유지한다", async () => {
  const candidate = { ...existingStage, title: `넓히기: ${fakeLoginValue}`, repoRoot: "c" };
  const reads: Record<string, unknown> = { [CHILDREN_PATH]: { items: [candidate] } };
  const s = screen({ reads });
  fill(s, fakeLoginValue);
  await s.submit("3개 만들기");
  assert.match(s.proposal(), /저장소가 제안과 달라요[\s\S]*href="#\/work\/existing-1"[^>]*>이슈 열기/);

  let failRead!: (reason: Error) => void;
  reads[CHILDREN_PATH] = new Promise((_, reject) => { failRead = reject; });
  const retry = s.submit("3개 만들기");
  const pending = s.proposal();
  failRead(new ApiError(503, "읽지 못했어요"));
  const [outcome] = await Promise.allSettled([retry]);
  const failed = s.proposal();
  assert.match(pending, /저장소가 제안과 달라요[\s\S]*href="#\/work\/existing-1"[^>]*>이슈 열기/);
  assert.match(failed, /지금 만들어진 이슈를 확인하지 못했어요 - 다시 눌러 주세요[\s\S]*저장소가 제안과 달라요[\s\S]*href="#\/work\/existing-1"[^>]*>이슈 열기/);
  for (const html of [pending, failed]) assert.doesNotMatch(html.replace(/<[^>]*>/g, ""), new RegExp(fakeLoginValue));
  assert.equal(outcome?.status, "fulfilled");
  assert.deepEqual(s.gets, [CHILDREN_PATH, CHILDREN_PATH]);
  assert.deepEqual(s.posts, []);

  reads[CHILDREN_PATH] = { items: [{ ...candidate, status: "cancelled" }] };
  await s.submit("3개 만들기");
  const checked = s.proposal();
  assert.match(checked, /이미 취소된 이슈예요/);
  assert.doesNotMatch(checked, /지금 만들어진 이슈를 확인하지 못했어요|저장소가 제안과 달라요/);
  s.input("ecm-change", "새 변경");
  assert.match(s.proposal(), /① 넓히기: 새 변경/);
  assert.deepEqual(s.posts, []);
});

test("H1 3단계 실패 후 저장소나 먼저 관계가 바뀐 2단계는 이어 쓰지 않는다", async () => {
  for (const change of [{ repoRoot: "c" }, { dependsOn: [] }]) {
    const s = screen({ rejected: 3 });
    fill(s);
    await s.submit("3개 만들기");
    assert.equal(s.posts.length, 3);
    assert.equal(s.saved.length, 2);
    Object.assign(s.saved[1]!, change);
    s.proposal();
    await s.submit("남은 것 만들기");
    assert.equal(s.posts.length, 3);
    const html = s.proposal();
    assert.match(html, "repoRoot" in change ? /저장소가 제안과 달라요/ : /먼저 끝나야 할 이슈가 제안과 달라요/);
    assert.match(html, /href="#\/work\/made-2"[^>]*>이슈 열기/);
    assert.doesNotMatch(html, /하위 이슈 3개가 준비됐어요/);
  }
});

test("H1 새 화면에서 제목이 같은 취소된 1단계만 있으면 선행으로 쓰지 않는다", async () => {
  const s = screen({ items: [{ ...existingStage, status: "cancelled" }] });
  const preview = fill(s);
  await s.submit("3개 만들기");
  assert.deepEqual(s.posts, []);
  assert.match(preview, /① 넓히기: 결제 응답<\/p><p[^>]*>확인이 필요해요/);
  const html = s.proposal();
  assert.match(html, /이미 취소된 이슈예요/);
  assert.match(html, /href="#\/work\/existing-1"[^>]*>이슈 열기/);
  assert.doesNotMatch(html, /하위 이슈 3개/);
});

test("최신 목록에서 1단계의 선행 목록을 읽지 못하면 이유와 링크를 보이고 생성을 멈춘다", async () => {
  const { dependsOn: _deps, ...existing } = existingStage;
  const s = screen({ reads: { [CHILDREN_PATH]: { items: [existing] } } });
  fill(s);
  await s.submit("3개 만들기");
  assert.deepEqual(s.posts, []);
  const html = s.proposal();
  assert.match(html, /먼저 끝나야 할 이슈를 확인하지 못했어요/);
  assert.match(html, /href="#\/work\/existing-1"[^>]*>이슈 열기/);
  assert.doesNotMatch(html, /하위 이슈 3개/);
});

test("H1 조건이 맞는 같은 제목의 이슈가 여럿이면 까닭과 링크를 보인다", async () => {
  const s = screen({ items: [existingStage, { ...existingStage, id: "another-1" }] });
  const preview = fill(s);
  assert.match(preview, /① 넓히기: 결제 응답<\/p><p[^>]*>확인이 필요해요/);
  await s.submit("3개 만들기");
  const html = s.proposal();
  assert.deepEqual(s.posts, []);
  assert.match(html, /같은 제목으로 조건에 맞는 이슈가 여럿 있어요\. 이슈를 열어 확인해 주세요\./);
  assert.match(html, /href="#\/work\/another-1"[^>]*>이슈 열기/);
  assert.doesNotMatch(html, /하위 이슈 3개/);
});

for (const unknownFirst of [false, true]) {
  test(`H1 같은 제목에서 선행 관계를 확인 못 한 이슈의 안내와 링크를 보인다 / ${unknownFirst ? "확인 못 한 후보 먼저" : "맞는 후보 먼저"}`, async () => {
    const { dependsOn: _deps, ...unknown } = { ...existingStage, id: "unread-1" };
    const items = unknownFirst ? [unknown, existingStage] : [existingStage, unknown];
    const s = screen({ reads: { [CHILDREN_PATH]: { items } } });
    fill(s);
    await s.submit("3개 만들기");
    assert.deepEqual(s.posts, []);
    const html = s.proposal();
    const conflict = html.match(/<p>(같은 제목[^<]*)<\/p><a href="#\/work\/([^"]+)"[^>]*>이슈 열기<\/a>/);
    assert.deepEqual(conflict?.slice(1), [
      "같은 제목의 이슈 가운데 먼저 끝나야 할 이슈를 확인하지 못한 것이 있어요. 그 이슈를 열어 확인해 주세요.",
      unknown.id,
    ]);
  });
}

test("목록을 읽지 못하거나 전체를 확인하지 못하면 생성 없이 다시 누르라고 알린다", async () => {
  for (const response of [
    new ApiError(503, "읽지 못했어요"),
    { items: [{ title: existingStage.title }] },
    { items: Array.from({ length: 500 }, (_, i) => child(String(i), `기존 이슈 ${i}`, "a", "todo")) },
  ]) {
    const s = screen({ reads: { [CHILDREN_PATH]: response } });
    fill(s);
    await s.submit("3개 만들기");
    assert.match(s.proposal(), /<p role="alert"[^>]*>지금 만들어진 이슈를 확인하지 못했어요 - 다시 눌러 주세요<\/p>/);
    assert.deepEqual(s.posts, []);
  }
});

test("같은 탭에서 생성 중 다시 열어도 앞 요청을 확인할 때까지 새 생성을 막는다", async () => {
  let release!: (value: { items: [] }) => void;
  const read = new Promise<{ items: [] }>((resolve) => { release = resolve; });
  const s = screen({ reads: { [CHILDREN_PATH]: read } });
  fill(s);
  const firstAttempt = s.submit("3개 만들기");
  s.remount();
  fill(s);
  try {
    await assert.rejects(s.submit("3개 만들기"), /이 이슈의 3단계를 만들고 있어요/);
    assert.deepEqual(s.gets, [CHILDREN_PATH]);
    assert.deepEqual(s.posts, []);
  } finally {
    release({ items: [] });
    await firstAttempt;
  }
  assert.equal(s.posts.length, 3);
});

test("가운데 요청의 응답을 잃으면 다시 보내지 않고 하위 이슈를 확인하는 길을 준다", async () => {
  const s = screen({ disconnected: 2 });
  fill(s);
  await s.submit("3개 만들기");
  const html = s.proposal();
  assert.equal(s.posts.length, 2);
  assert.match(html, /생성 결과를 확인하지 못했어요[\s\S]*하위 이슈 다시 읽기/);
  assert.doesNotMatch(html, /남은 것 만들기/);
});

test("필요한 프로젝트나 이슈가 사라지면 내부 번호 없이 다시 읽을 길을 준다", async () => {
  const s = screen({ rejected: 1, rejection: new ApiError(404, "상위 이슈가 없어요: work-missing-secret", "NOT_FOUND") });
  fill(s);
  await s.submit("3개 만들기");
  const html = s.proposal();
  assert.match(html, /필요한 프로젝트나 이슈를 찾지 못했어요[\s\S]*하위 이슈 다시 읽기/);
  assert.doesNotMatch(html, /work-missing-secret/);
  assert.equal(s.posts.length, 1);
});

test("검사 규칙표 도움말에서 기존 TAP 예시와 선택형 계약 명령을 복사할 수 있다", () => {
  const html = screen().render("NoPolicyHelp", {});
  assert.match(html, /검사 정책 예시[\s\S]*test-reporter=tap/);
  assert.match(html, /계약 검사 예시[\s\S]*Orbit 은 깔지 않아요[\s\S]*복사/);
  assert.match(html, /&quot;report&quot;: &quot;none&quot;/);
});
