// 어댑터 등록 — 새 두뇌 종류는 여기에 한 줄 더한다.
import { claudeAdapter } from "./claude.ts";
import { codexAdapter } from "./codex.ts";
import { fakeAdapter } from "./fake.ts";
import { hermesAdapter } from "./hermes.ts";
import { orbitAdapter } from "./orbit.ts";
import { registerAdapter } from "./registry.ts";
import "./operations.ts";

registerAdapter(claudeAdapter);
registerAdapter(codexAdapter);
registerAdapter(fakeAdapter);
registerAdapter(hermesAdapter);
registerAdapter(orbitAdapter);

export * from "./registry.ts";
export * from "./types.ts";
