import { maskLeadingTruncatedOutput, outputMasker, maskTruncatedOutput, secretValues } from "../runner/secrets.ts";
import type { StreamResult } from "./stream.ts";
import type { BrainAdapter } from "./registry.ts";
import type { BrainDenial, BrainEvidence, BrainEvent } from "./types.ts";
import { OTHER_TOOL } from "./denials.ts";
import { brainKey, brainSecretValues } from "./auth.ts";

/** 판정용 글을 자르는 유일한 곳. 잘렸다는 사실을 글과 함께 전달한다. */
export function cutEvidence(rawText: string, max: number): Pick<BrainEvidence, "rawText" | "truncated"> {
  const truncated = rawText.length > max;
  return { rawText: truncated ? `${rawText.slice(0, max)}…` : rawText, truncated };
}

/** 공개 반환값의 문자열 출구. 이어 하기 키는 치환하면 다른 세션이 되므로 버린다. */
export const publicBrainRun = (run: BrainAdapter["run"]): BrainAdapter["run"] => async (p, task, env) => {
  const values = brainSecretValues(env, p);
  const mask = outputMasker(values);
  const key = brainKey(p);
  const finalText = key === null ? (s: string): string => s : outputMasker([key]);
  let finalSeen = false;
  const onFinalText = task.onFinalText === undefined ? undefined : (raw: string): void => { finalSeen = true; task.onFinalText?.(finalText(raw)); };
  const r = await run(p, { ...task, onFinalText, onEvent: task.onEvent === undefined ? undefined : (e) => {
    const tool = e.activityTool;
    const activityTool = tool?.target != null && mask(tool.target) !== tool.target ? { ...tool, target: null } : tool;
    task.onEvent?.({ ...e, text: mask(e.text), ...(activityTool === undefined ? {} : { activityTool }) });
  } }, env);
  if (!finalSeen) task.onFinalText?.(finalText(r.finalText));
  return { ...r, finalText: mask(r.finalText), log: mask(r.log), error: r.error === null ? null : mask(r.error),
    sessionKey: r.sessionKey !== null && mask(r.sessionKey) === r.sessionKey ? r.sessionKey : null,
    model: r.model === null ? null : mask(r.model),
    ...(r.denials === undefined ? {} : { denials: publicDenials(r.denials, mask) }) };
};

/** 거부 도구 이름(ORB-200)도 공개 출구를 지난다 — 고정 목록 이름이라도 비밀 값과 겹치면 "기타"로 합친다(어떤 칸에도 비밀 글자를 남기지 않는다). */
function publicDenials(ds: BrainDenial[], mask: (s: string) => string): BrainDenial[] {
  const m = new Map<string, number>();
  for (const d of ds) {
    const tool = mask(d.tool) === d.tool ? d.tool : OTHER_TOOL;
    m.set(tool, Math.min((m.get(tool) ?? 0) + d.count, 999));
  }
  return [...m].map(([tool, count]) => ({ tool, count }));
}

export const publicBrainProbe = (probe: BrainAdapter["probe"]): BrainAdapter["probe"] => async (p, env) => {
  const values = secretValues(env);
  const mask = outputMasker(values);
  const r = await probe(p, env);
  return { ...r, version: r.version === null ? null : mask(r.version), checks: r.checks.map((c) => ({ ...c, message: mask(c.message) })) };
};

/** rawText 는 별도 콜백으로만 넘긴다. 표시 길이 제한은 부르는 쪽에서 가린 값에 적용한다. */
export function brainEvents(emit: ((e: BrainEvent) => void) | undefined, mask: (s: string) => string, evidence?: (e: BrainEvidence) => void) {
  return (e: BrainEvent, raw?: { rawText: string; truncated: boolean }): void => {
    evidence?.({ kind: e.kind, rawText: raw?.rawText ?? e.text, truncated: raw?.truncated ?? false });
    emit?.({ ...e, text: mask(e.text) });
  };
}

/** 원문 판정과 분리한 로그·오류 출구. 줄을 나누기 전 원문으로 여러 줄 비밀도 가린다. */
export function brainOutput(values: readonly string[]) {
  let raw = "";
  let cut = false;
  const mask = outputMasker(values);
  const stdout = (r: StreamResult): string => mask((cut || r.truncated ? maskTruncatedOutput(raw, values) : mask(raw)).slice(0, 2_000_000));
  const stderr = (r: StreamResult): string => {
    const body = r.stderr.slice(0, r.stderr.length - r.stderrNotes.length);
    const collected = r.stderrTailTruncated ? maskTruncatedOutput(body, values) : mask(body);
    // 설명을 붙이기 전에 수집 경계를 가린다. 이 뒤의 길이 제한은 가린 글에만 적용한다.
    const text = mask(collected + mask(r.stderrNotes));
    return mask(text.length > 64 * 1024 ? maskLeadingTruncatedOutput(text.slice(-64 * 1024), values) : text);
  };
  return {
    onOutput: (text: string): void => {
      if (raw.length < 2_000_000) raw += text;
      else cut = true;
    },
    stdout,
    stderr,
    log: (r: StreamResult): string => mask(`${stdout(r)}\n--- stderr ---\n${stderr(r)}`),
  };
}
