// 상주 도구 - 로그인 중계와 브라우저 드라이버를 한 프로세스에서 띄운다.
import { ROOT } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync(`${ROOT}/runtime`, { recursive: true });
writeFileSync(`${ROOT}/runtime/services.pid`, String(process.pid));
await import("./login-broker.mjs");
await import("./web-driver.mjs");
