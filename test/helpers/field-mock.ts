// 화면 하네스가 새 Field의 실제 aria 연결을 실행한다. 공용 파일 자체는 바꾸지 않는다.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
const helper = source.slice(source.indexOf("export function fieldAria"), source.indexOf("export function Stat("));
const module = { exports: {} as { fieldAria: (id: string, options?: Record<string, unknown>) => Record<string, unknown> } };
runInNewContext(transformSync(helper, { loader: "ts", format: "cjs" }).code, { module, exports: module.exports });
export const fieldAria = module.exports.fieldAria;
