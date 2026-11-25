// Orbit 웹 화면 빌드 - 결과는 ../web 으로(데몬이 그 폴더를 정적으로 내준다).
// CSP(font-src 'self')에 막히지 않게 자원을 data: 로 인라인하지 않는다.
// react-style-singleton 은 런타임에 <style> 을 꽂아 CSP(style-src 'self')에 막히므로 생성자 스타일시트 판으로 바꿔 끼운다.
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^react-style-singleton$/, replacement: here("./src/lib/csp-style-singleton.ts") },
      { find: "@", replacement: here("./src") },
    ],
  },
  build: {
    outDir: here("../web"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    sourcemap: false,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 900,
  },
});
