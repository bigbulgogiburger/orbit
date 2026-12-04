// ORB-523 R7 - 화면에서 WORKER_STOP_UNCONFIRMED 는 "저장소를 읽는 일꾼이 멈췄어요. 잠시 뒤 다시 읽어 주세요." 로 보이고 코드는 작은 표지로만 남는다.
// 서버 글 · 코드 · 503 은 그대로다(#436) - 화면 표(plain.ts CODE_TEXT)에서만 바꾼다. 다른 코드 · 코드 없는 글은 지금처럼 서버 글을 보인다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { ApiError } from "../../ui/src/lib/api.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import { errorView, splitCode } from "../../ui/src/lib/plain.ts";

/** offload.ts:91 의 서버 글 원문 - 서버는 바꾸지 않는다. */
const SERVER_TEXT = "WORKER_STOP_UNCONFIRMED: 일꾼의 Git 프로세스 트리 종료를 확인하지 못했어요";
const SHOWN = "저장소를 읽는 일꾼이 멈췄어요. 잠시 뒤 다시 읽어 주세요.";
/** 실제 화면이 받는 꼴: 서버 응답 { code: "UNAVAILABLE", message, detail } 을 ApiError(503)로. */
const workerStop = () => new ApiError(503, { code: "UNAVAILABLE", message: SERVER_TEXT, detail: { stopConfirmed: false, forced: true } });

test("ORB-523 D8 errorView: WORKER_STOP_UNCONFIRMED 는 쉬운 글 · 제목 「읽지 못했어요」 · 코드 표지는 그대로", () => {
  const v = errorView(workerStop());
  assert.equal(v.title, "읽지 못했어요");
  assert.equal(v.text, SHOWN, "서버 글(Git 프로세스 트리)이 그대로 보인다");
  assert.equal(v.code, "WORKER_STOP_UNCONFIRMED", "코드 표지가 사라졌다");
  assert.equal(v.notFound, false);
  assert.deepEqual(v.steps, plain.nextSteps("WORKER_STOP_UNCONFIRMED"), "다음 길이 바뀌었다");
  // ApiError 가 아닌 오류(같은 서버 글)도 같은 글 - 코드 접두로 표를 찾는다.
  const raw = errorView(new Error(SERVER_TEXT));
  assert.equal(raw.text, SHOWN);
  assert.equal(raw.code, "WORKER_STOP_UNCONFIRMED");
  // 서버 쪽 값은 그대로 - 화면 표에서만 바꾼다(#436).
  const e = workerStop();
  assert.equal(e.raw, SERVER_TEXT);
  assert.equal(e.status, 503);
  assert.equal(e.code, "UNAVAILABLE");
});

test("ORB-523 D8 errorView: 다른 코드 · 코드 없는 글 · 없는 대상은 지금처럼 서버 글", () => {
  const cases: [Error, string, string | null][] = [
    [new ApiError(409, { code: "HOLD", message: "ESTOP: 비상 정지 중이에요" }), "비상 정지 중이에요", "ESTOP"],
    [new ApiError(503, { code: "UNAVAILABLE", message: "모델을 쓸 수 없어요" }), "모델을 쓸 수 없어요", null],
    [new Error("no_isolated_executor: 격리 실행 장소가 없어요"), "격리 실행 장소가 없어요", "no_isolated_executor"],
    [new ApiError(400, { code: "BAD_INPUT", message: "제목이 비었어요" }), "제목이 비었어요", null],
  ];
  for (const [e, text, code] of cases) {
    const v = errorView(e);
    assert.equal(v.text, text, `${e.message}: 서버 글이 바뀌었다`);
    assert.equal(v.code, code);
    assert.equal(v.title, "읽지 못했어요");
  }
  const nf = errorView(new ApiError(404, { code: "NOT_FOUND", message: "이슈를 찾지 못했어요" }));
  assert.equal(nf.title, "찾지 못했어요");
  assert.equal(nf.text, splitCode("이슈를 찾지 못했어요").text);
});

// ErrorState 렌더 - common.tsx 를 esbuild 로 옮겨 그린다(bm-frame-common 꼴). 오류 글은 진짜 plain.ts 로 만든다(대역 아님).
const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
const common = { exports: {} as Record<string, any> };
const Mascot = ({ size, mood }: any) => React.createElement("svg", { "data-mascot": mood, width: size, height: size });
const Button = ({ children, asChild: _a, ...props }: any) => React.createElement("button", props, children);
runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
  module: common, exports: common.exports,
  require(name: string) {
    if (name === "@/lib/labels") return labels;
    if (name === "@/lib/plain") return plain;
    if (name === "@/components/mascot") return { Mascot };
    if (name === "@/components/ui/button") return { Button };
    if (name === "@/lib/store") return { useStore: () => null };
    if (name.startsWith("@/")) return new Proxy({}, { get: () => ({ children }: any) => React.createElement("span", null, children) });
    return req(name);
  },
});

test("ORB-523 D8 ErrorState: 쉬운 글과 작은 코드 표지를 그리고 서버 글은 그리지 않는다", () => {
  const out: string = renderToStaticMarkup(React.createElement(common.exports.ErrorState, { error: workerStop() }));
  assert.match(out, /<h2[^>]*>읽지 못했어요<\/h2>/);
  assert.match(out, new RegExp(`<p[^>]*>${SHOWN.replaceAll(".", "\\.")}</p>`), "쉬운 글이 그려지지 않았다");
  assert.match(out, /font-mono[^>]*>[^<]*WORKER_STOP_UNCONFIRMED/, "코드 표지가 그려지지 않았다");
  assert.equal(out.includes("Git 프로세스 트리"), false, "서버 글이 그대로 그려졌다");
  // 다른 코드는 서버 글 그대로
  const other: string = renderToStaticMarkup(React.createElement(common.exports.ErrorState, { error: new ApiError(409, { code: "HOLD", message: "ESTOP: 비상 정지 중이에요" }) }));
  assert.match(other, /비상 정지 중이에요/);
  assert.equal(other.includes(SHOWN), false);
});
