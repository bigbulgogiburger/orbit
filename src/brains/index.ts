// 어댑터 등록 — 새 두뇌 종류는 여기에 한 줄 더한다.
import { claudeAdapter } from "./claude.ts";
import { codexAdapter } from "./codex.ts";
import { fakeAdapter } from "./fake.ts";
import { orbitAdapter } from "./orbit.ts";
import { getBrain, registerAdapter } from "./registry.ts";
import { registerBrainLookup } from "../core/hooks.ts";
import "./operations.ts";

registerAdapter(claudeAdapter);
registerAdapter(codexAdapter);
registerAdapter(fakeAdapter);
registerAdapter(orbitAdapter);
registerBrainLookup((app, name) => { try { return !getBrain(app, name).unsupported; } catch { return false; } });

export * from "./registry.ts";
export * from "./types.ts";
