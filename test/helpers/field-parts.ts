// 기존 VM 화면 시험도 공용 fieldAria의 실제 구현을 쓴다. JSX 부품은 기존 이름 대역 그대로다.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const fn = source.match(/export function fieldAria\([\s\S]*?^\}/m)?.[0];
if (!fn) throw new Error("공용 fieldAria 구현을 찾지 못했어요");
const module = { exports: {} as { fieldAria: (id: string, o?: Record<string, unknown>) => Record<string, unknown> } };
runInNewContext(transformSync(fn, { loader: "ts", format: "cjs" }).code, { module, exports: module.exports });
export const fieldAria = module.exports.fieldAria;
export const fieldParts = new Proxy({ fieldAria }, { get: (target, key) => key === "__esModule" ? false : Reflect.get(target, key) ?? String(key) });
