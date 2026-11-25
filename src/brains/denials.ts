// 권한 거부 세기(ORB-200) - 어댑터가 이미 있는 구조 거부 경로(하네스·샌드박스·Orbit 도구가 남긴 거부)에서만 센다.
// 모델의 글·최종 답·stderr 일반 문장은 보지 않는다. 도구 이름은 모델이 고른 글자일 수 있어 고정 목록에 있을 때만 그대로 싣고 나머지는 "기타".
import type { BrainDenial } from "./types.ts";

/** 실을 수 있는 도구 이름 - claude(Write·Edit·MultiEdit·NotebookEdit·Bash) · codex(apply_patch) · orbit(write_file·edit_file·run) · fake(write). */
export const DENIAL_TOOLS: ReadonlySet<string> = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "apply_patch", "write_file", "edit_file", "run", "write"]);
/** 작업공간 쓰기 권한(workspace-write)으로 열리는 도구 - 권한 넓히기 요청의 근거가 될 수 있는 것만. Bash·run·NotebookEdit 는 넓혀도 열리지 않는다. */
export const WRITE_DENIAL_TOOLS: ReadonlySet<string> = new Set(["Write", "Edit", "MultiEdit", "apply_patch", "write_file", "edit_file", "write"]);
export const OTHER_TOOL = "기타";
export const MAX_DENIAL_COUNT = 999;

/** 도구별 거부 횟수를 센다. 목록 밖 이름은 "기타" 하나로, 종류별 횟수는 상한까지. */
export function denialTally(): { add: (tool: unknown) => void; list: () => BrainDenial[] } {
  const m = new Map<string, number>();
  return {
    add(tool) {
      const k = typeof tool === "string" && DENIAL_TOOLS.has(tool) ? tool : OTHER_TOOL;
      m.set(k, Math.min((m.get(k) ?? 0) + 1, MAX_DENIAL_COUNT));
    },
    list: () => [...m].map(([tool, count]) => ({ tool, count })).sort((a, b) => (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0)), // 로케일과 무관한 순서(지문·화면이 PC 마다 같게)
  };
}

/** 저장된 값(run refs)을 엄격히 읽는다 - 모양이 틀리면 거부 없음(빈 목록)으로 본다. */
export function parseDenials(v: unknown): BrainDenial[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > DENIAL_TOOLS.size + 1) return [];
  const out: BrainDenial[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    if (typeof x !== "object" || x === null || Array.isArray(x) || Object.keys(x).length !== 2) return [];
    const { tool, count } = x as Record<string, unknown>;
    if (typeof tool !== "string" || !(DENIAL_TOOLS.has(tool) || tool === OTHER_TOOL) || seen.has(tool)) return [];
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_DENIAL_COUNT) return [];
    seen.add(tool);
    out.push({ tool, count });
  }
  return out;
}
