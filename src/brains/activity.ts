import type { ActivityKind } from "../core/activity-types.ts";

export type ActivityTool = { kind: Extract<ActivityKind, "read" | "write" | "command" | "tool">; target: string | null };

/** Use dedicated tool fields only. Commands and other tools cannot contribute a path or arguments. */
export function activityTool(name: string, path?: unknown, mask = (s: string): string => s): ActivityTool {
  let kind: ActivityTool["kind"];
  switch (name.toLowerCase()) {
    case "read": case "read_file": case "notebookread": case "ls": case "list_dir": case "grep": case "glob":
      kind = "read";
      break;
    case "write": case "edit": case "multiedit": case "notebookedit": case "write_file": case "edit_file": case "apply_patch": case "file_change":
      kind = "write";
      break;
    case "bash": case "run": case "command_execution":
      kind = "command";
      break;
    default:
      kind = "tool";
  }
  if ((kind === "read" || kind === "write") && typeof path === "string") {
    // Check the whole field before taking the basename. Paths that look like URLs, assignments or free text are omitted.
    const parts = /^(?:[A-Za-z]:)?[\p{L}\p{N}._/\\ -]{1,4096}$/u.test(path) ? path.split(/[\\/]/) : [];
    const leaf = parts.at(-1);
    const target = leaf && /^[\p{L}\p{N}._-]{1,80}$/u.test(leaf) && leaf !== "." && leaf !== ".." && mask(path) === path ? leaf : null;
    return { kind, target };
  }
  return { kind, target: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) && mask(name) === name ? name : null };
}
