// CLI 명령 묶음 등록부 — 기능 모듈이 자기 명령(예: budget·merge·sm)을 더한다. main.ts 를 레인마다 고치지 않게.
import type { Io } from "./common.ts";

export type CommandGroup = {
  /** 사용법 줄들(앞에 두 칸 들여쓰기). */
  usage: string;
  run: (sub: string | undefined, rest: readonly string[], io: Io, home: string) => Promise<number>;
};

const GROUPS = new Map<string, CommandGroup>();

export function registerCommand(group: string, g: CommandGroup): void {
  if (!/^[a-z][a-z0-9-]{0,19}$/.test(group)) throw new Error(`명령 이름 모양이 아니다: ${group}`);
  if (GROUPS.has(group)) throw new Error(`같은 이름의 명령이 있다: ${group}`);
  GROUPS.set(group, g);
}

export const commandOf = (group: string): CommandGroup | undefined => GROUPS.get(group);
export const extraUsage = (): string => [...GROUPS.values()].map((g) => g.usage).join("\n");
