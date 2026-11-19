import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

// Render the actual shared list and field functions, retaining the harness's
// small JSX node format. ActionButton stays mocked so callers can inspect it.
const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const frame = source.slice(source.indexOf("export function ListGroup("), source.indexOf("export function ListSkeleton("))
  + source.slice(source.indexOf("export function Field("), source.indexOf("/**\n * 숫자 하나"));
const module = { exports: {} as Record<string, any> };
runInNewContext(transformSync(frame, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
  module, exports: module.exports, Fragment: "Fragment",
  jsx: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
  Children: { toArray: (children: unknown) => [children].flat(Infinity).filter((v) => v !== undefined && v !== null && v !== false) },
  isValidElement: (value: unknown) => value !== null && typeof value === "object" && "type" in value,
});
export const settingsFrame = module.exports;
