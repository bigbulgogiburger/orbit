import { fingerprintPaste, sshPaste, type PastePlan } from "./connect-paste-fields.ts";
import { parseSshCommand, parseSshConfig, pasteError } from "./paste-connect.ts";
import { sshFailureCopy, sshStepRows, type SshProbeStep } from "./connect-steps.ts";

export function pastedServer(text: string, keyFile: boolean, mode: "observe" | "exec" = "observe"): PastePlan | null {
  const error = pasteError(text);
  if (error) return { fields: {}, notes: [error.error === "private-key"
    ? "개인 키 내용은 여기에 붙이지 마세요. 붙인 글은 바로 지웠어요. 키 파일 경로만 넣어 주세요."
    : "붙여 넣은 글이 너무 길어요. 64KB 안에서 ssh 명령이나 Host 묶음만 붙여 주세요."] };
  const first = text.trim().split(/\r?\n/, 1)[0] ?? "";
  const config = parseSshConfig(text);
  const plan = sshPaste(config ? text : first, mode, keyFile);
  const only = config && !("error" in config) && config.hosts.length === 1 ? config.hosts[0] : undefined;
  const command = !config ? parseSshCommand(first) : null;
  const path = only?.identityFile ?? (command && !("error" in command) ? command.identityFile : undefined);
  const known = fingerprintPaste(text);
  if (!plan && !known) return null;
  const fields = { ...plan?.fields, ...known?.fields };
  if (mode === "observe" && only && Object.keys(plan?.fields ?? {}).length) fields.alias = only.alias;
  const usesHome = mode === "observe" && keyFile && !!fields.host && !!path && /^~\/[A-Za-z0-9_. /-]{1,390}$/.test(path);
  if (usesHome) fields.path = path;
  const notes = [...(plan?.notes ?? []).filter(note => !usesHome || !note.includes("절대 경로")), ...known?.notes ?? []];
  if (mode === "exec" && !path && plan && Object.keys(plan.fields).length) notes.push("직접 입력은 이 PC의 SSH 설정을 써요.");
  if (fields.fingerprint) notes.push("서버 지문도 같이 붙여 넣었어요. 연결 시험에서 서버가 보낸 값과 같으면 따로 묻지 않아요.");
  return { fields, notes };
}

export function probeRequest(read: boolean, supplied: string) {
  return { steps: true, read, ...(supplied ? { expectedFingerprint: supplied } : {}) };
}

/** 키 파일 권한 거절(#466)에서 고치는 명령을 채울 재료 - 이 PC 플랫폼과 키 경로. */
type KeyFileRef = Parameters<typeof sshStepRows>[2];

export function serverRows(steps: readonly SshProbeStep[], port?: number, keyFile?: KeyFileRef) {
  return sshStepRows(steps, port, keyFile).map((row, index) => ({
    ...row, reason: steps[index]!.reason, state: steps[index]!.state === "unknown" ? "unknown" as const : row.state,
  }));
}

/** 입장 막힘(예산 · 모두 멈춤 등)은 단계의 실패가 아니라 시험 전체의 이유(MD8 10) - 이유는 held 로 한 번, 막힌 단계부터는 '시험하지 않았어요'. */
export function serverTestRows(steps: readonly SshProbeStep[], port?: number, keyFile?: KeyFileRef) {
  const rows = serverRows(steps, port, keyFile);
  const at = steps.findIndex(step => step.reason === "admission-blocked");
  const copy = at < 0 ? undefined : sshFailureCopy("admission-blocked", steps[at]!.admission);
  if (!copy) return { rows, held: null };
  return {
    held: { text: copy.text, next: copy.next ?? "", ...(copy.link ? { link: copy.link } : {}) },
    rows: rows.map((row, index) => index < at ? row
      : { ...row, state: "skip" as const, text: "시험하지 않았어요.", next: undefined, action: undefined, link: undefined, ms: null }),
  };
}

type PickSource = {
  id: string; name: string; projectId: string; setupPending?: boolean;
  problemNext?: string | null;
  hostKey: { fingerprint: string } | null; pendingHost: { fingerprint: string } | null;
  connection: { kind: string; target?: { alias?: string; host?: string; user?: string; port?: number; auth?: { kind: string } } };
};

export function serverChoices<T extends PickSource>(sources: readonly T[], projectId: string) {
  return sources.filter(s => s.connection.kind === "ssh" && s.projectId === projectId).map(source => ({
    source,
    why: !source.hostKey || source.setupPending || source.problemNext === "host-changed" ||
      source.pendingHost && source.pendingHost.fingerprint !== source.hostKey.fingerprint
      ? "모니터링에서 서버 연결을 마치면 고를 수 있어요."
      : source.connection.target?.auth?.kind === "password" ? "실행 환경은 SSH 키로 들어갈 수 있는 서버를 써요." : null,
  }));
}
