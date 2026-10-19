import type { CommandResult } from "../runner/proc.ts";
import { outputMasker, maskTruncatedOutput } from "../runner/secrets.ts";

/** 진단 문자열만 가린다. 종료 정보·원본 패치 바이트는 부르는 쪽에 그대로 남긴다. */
export function maskedOutput(r: CommandResult, values: readonly string[]): { stdout: string; stderr: string } {
  const mask = outputMask(r, values);
  return { stdout: mask(r.stdout), stderr: mask(r.stderr) };
}

export function outputMask(r: CommandResult, values: readonly string[]): (s: string) => string {
  const mask = outputMasker(values);
  return (s) => mask(r.truncated ? maskTruncatedOutput(s, values) : s);
}
