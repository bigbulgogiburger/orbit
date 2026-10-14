// 어댑터 등록 — 새 두뇌 종류는 여기에 한 줄 더한다.
import { claudeAdapter } from "./claude.ts";
import { codexAdapter } from "./codex.ts";
import { fakeAdapter } from "./fake.ts";
import { registerAdapter } from "./registry.ts";

registerAdapter(claudeAdapter);
registerAdapter(codexAdapter);
registerAdapter(fakeAdapter);

export * from "./registry.ts";
export * from "./types.ts";
