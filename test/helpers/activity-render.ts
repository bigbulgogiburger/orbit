import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";

const ui = (path: string) => fileURLToPath(new URL(`../../ui/${path}`, import.meta.url));
const requireUi = createRequire(ui("package.json"));

// Keep the TSX harness in a VM as in settings-frame. Use the UI's installed React
// for HTML and ARIA assertions, and stub only the app's network/SSE boundary.
export function activityRender(now: number, options: {
  components?: readonly string[];
  wrapper?: string;
  mocks?: Record<string, unknown>;
  /** 들머리 글을 직접 준다(내보내지 않은 화면 부품을 그릴 때 - 소스 끝에 export 를 붙여서). */
  source?: string;
} = {}) {
  const { outputFiles } = buildSync({
    absWorkingDir: ui(""), tsconfig: ui("tsconfig.json"),
    stdin: {
      contents: options.source ?? (options.components ?? ["run-line", "live-band", "live-pulse", "orbit-track"])
        .map(name => `export * from "./src/components/${name}.tsx";`).join("\n"),
      resolveDir: ui(""), ...(options.source === undefined ? {} : { loader: "tsx" as const }),
    },
    bundle: true, write: false, platform: "node", format: "cjs",
    external: ["react", "cn", "lucide-react", "radix-ui", "class-variance-authority", "@/hooks/use-api", "@/lib/store", ...Object.keys(options.mocks ?? {})],
    loader: { ".css": "empty" },
  });
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(outputFiles[0]!.text, {
    module, exports: module.exports, Date: class extends Date { static override now() { return now; } },
    document: { addEventListener() {} }, setInterval() {}, URLSearchParams,
    require(name: string) {
      if (Object.hasOwn(options.mocks ?? {}, name)) return options.mocks![name];
      if (name === "@/hooks/use-api" || name === "@/lib/store") return {};
      return requireUi(name);
    },
  });
  const { createElement } = requireUi("react");
  const { renderToStaticMarkup } = requireUi("react-dom/server");
  return (name: string, props: object): string => {
    const element = createElement(module.exports[name], props);
    return renderToStaticMarkup(options.wrapper ? createElement(module.exports[options.wrapper], null, element) : element);
  };
}
