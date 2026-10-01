// 연결(junction·심볼릭 링크)과 연결해 온 폴더 다루기.
// 임시 책상을 지우기 전에 모든 연결을 끊는다 — git 이나 재귀 삭제가 연결을 따라가 내 원본 폴더를 지우지 않게.
import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export type LinkRemoval = { removed: string[]; failed: { path: string; error: string }[] };

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** root 아래의 모든 연결을 끊는다(연결 안으로는 들어가지 않는다). 검사 대상 코드가 이름을 바꾼 연결도 찾는다. */
export function removeLinks(root: string): LinkRemoval {
  const out: LinkRemoval = { removed: [], failed: [] };
  const walk = (dir: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (e) {
      out.failed.push({ path: dir, error: msg(e) });
      return;
    }
    for (const name of names) {
      const p = join(dir, name);
      let st;
      try {
        st = lstatSync(p);
      } catch (e) {
        out.failed.push({ path: p, error: msg(e) });
        continue;
      }
      if (st.isSymbolicLink()) {
        try {
          try {
            unlinkSync(p);
          } catch {
            rmdirSync(p); // Windows junction 은 폴더처럼 지워야 한다(원본은 그대로)
          }
          out.removed.push(p);
        } catch (e) {
          out.failed.push({ path: p, error: msg(e) });
        }
      } else if (st.isDirectory()) walk(p);
    }
  };
  walk(root);
  return out;
}

/** 연결해 온 폴더(`node_modules`)의 최상위에서 도구가 정당하게 캐시를 쓰는 폴더들(Vite·webpack·Turbo·Parcel 등). 지문 비교에서 뺀다. */
export const TOOL_CACHE_DIRS: readonly string[] = [".cache", ".vite", ".vite-temp", ".tmp", ".turbo", ".parcel-cache"];

/** 폴더 안 모든 항목의 (종류·크기·수정 시각) 지문. 내용은 읽지 않는다. 최상위 도구 캐시 폴더(`TOOL_CACHE_DIRS`)는 뺀다. */
export function snapshotDir(root: string, skipTop: readonly string[] = TOOL_CACHE_DIRS): Map<string, string> {
  const snap = new Map<string, string>();
  const walk = (dir: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      snap.set(rel === "" ? "." : rel, "unreadable");
      return;
    }
    for (const name of names) {
      if (rel === "" && skipTop.includes(name)) continue;
      const r = rel === "" ? name : `${rel}/${name}`;
      try {
        const st = lstatSync(join(dir, name));
        if (st.isSymbolicLink()) snap.set(r, `L:${st.size}:${st.mtimeMs}`);
        else if (st.isDirectory()) {
          snap.set(r, "D");
          walk(join(dir, name), r);
        } else snap.set(r, `F:${st.size}:${st.mtimeMs}`);
      } catch {
        snap.set(r, "unreadable");
      }
    }
  };
  walk(realpathSync(root), "");
  return snap;
}

/** 두 지문에서 달라진 항목(추가·삭제·수정)의 상대 경로. 너무 많으면 앞에서 limit 개만 + 개수. */
export function diffSnapshots(before: Map<string, string>, after: Map<string, string>, limit = 20): string[] {
  const changed: string[] = [];
  for (const [k, v] of after) if (before.get(k) !== v) changed.push(k);
  for (const k of before.keys()) if (!after.has(k)) changed.push(k);
  changed.sort();
  return changed.length > limit ? [...changed.slice(0, limit), `…외 ${changed.length - limit}건`] : changed;
}
