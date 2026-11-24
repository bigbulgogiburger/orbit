import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as pasteConnect from "../../ui/src/lib/paste-connect.ts";

/** Load the actual paste hook with the same React instance as the test renderer. */
export function connectPasteForTest(req: NodeRequire): Record<string, unknown> {
  const source = readFileSync(new URL("../../ui/src/components/connect-paste.tsx", import.meta.url), "utf8");
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
    module, exports: module.exports,
    require(key: string) {
      if (key === "@/components/ui/button") return { Button: "button" };
      if (key === "@/lib/paste-connect") return pasteConnect;
      return req(key);
    },
  });
  return module.exports;
}
