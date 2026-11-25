// 임시 탐침: 승인 카드 답 접수(POST)가 서버에서 얼마나 걸리는지 직접 잰다 - node perf-probe-answer.mjs <홈>
import { login } from "./orbit-http.mjs";
const home = process.argv[2];
const s = await login(home);
const t = async (label, f) => { const a = performance.now(); let r; try { r = await f(); } catch (e) { r = { err: String(e.message).slice(0, 200) }; } const ms = Math.round(performance.now() - a); console.log(label.padEnd(34), String(ms).padStart(6) + " ms", JSON.stringify(r ?? null).slice(0, 110)); return r; };
const list = await t("GET /api/approvals", () => s.get("/api/approvals"));
const cards = list.approvals ?? list.items ?? list;
const open = cards.filter((c) => c.status === "open");
console.log("open:", open.map((c) => c.kind).join(","));
const c = open.find((x) => x.kind === "time-confirm") ?? open[0];
await t("GET  /api/approvals/:id", () => s.get("/api/approvals/" + encodeURIComponent(c.id)));
await t("POST answer hold", () => s.post("/api/approvals/" + encodeURIComponent(c.id) + "/answer", { answer: "hold", version: c.version, viewHash: c.viewHash }));
await t("GET  /api/attention", () => s.get("/api/attention"));
await t("GET  /api/session", () => s.get("/api/session"));
