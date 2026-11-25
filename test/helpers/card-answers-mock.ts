// 화면 시험 하네스용(ORB-254) — 결정 카드·승인 카드가 함께 쓰는 진짜 ui/src/components/card-answers.tsx 를
// 하네스의 jsx 대역으로 불러 준다. 답 버튼이 그 부품 안에서 그려지므로, 이름만 돌려주는 대역을 쓰면 시험이 버튼을 못 본다.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as approvals from "../../ui/src/lib/approvals.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";

const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });

export function cardAnswers(jsx: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => unknown): Record<string, any> {
  const src = readFileSync(new URL("../../ui/src/components/card-answers.tsx", import.meta.url), "utf8");
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(src, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment", jsx,
    require(n: string) {
      if (n === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (n === "@/lib/approvals") return approvals;
      if (n === "@/lib/card-text") return cardText;
      return names;
    },
  });
  return module.exports;
}
export { cardText };
