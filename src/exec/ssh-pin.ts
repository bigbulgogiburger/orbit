import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { SAFE_ARG } from "../brains/stream.ts";
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { checkedPin, sshCopyPin, type ExecLocation, type SshCopyPin } from "./store.ts";

type SshLocation = Extract<ExecLocation, { kind: "ssh" }>;
export function prepareSshPin(app: App, loc: Pick<SshLocation, "config">, pin: SshCopyPin): Promise<{ args: string[]; close: () => Promise<void> }>;
export function prepareSshPin(app: App, loc: SshLocation): Promise<{ args: string[]; close: () => Promise<void> } | null>;
export async function prepareSshPin(app: App, loc: Pick<SshLocation, "config"> & { id?: string }, supplied?: SshCopyPin): Promise<{ args: string[]; close: () => Promise<void> } | null> {
  const pin = supplied ? checkedPin(supplied) : sshCopyPin(app, loc.id!);
  if (pin === null) return null;
  const dir = await mkdtemp(join(tmpdir(), "orbit-known-"));
  const close = () => rm(dir, { recursive: true, force: true });
  try {
    // Every SSH caller uses tmpdir() as cwd. A relative name keeps the option one word even if the temp root has spaces.
    const knownArg = `UserKnownHostsFile=./${basename(dir)}/known_hosts`;
    await writeFile(join(dir, "known_hosts"), `orbit-exec ${pin.key}\n`, { mode: 0o600 });
    const agent = app.env.SSH_AUTH_SOCK;
    const args = [
      ...(loc.config.user !== null ? ["-F", "none"] : []),
      "-o", "StrictHostKeyChecking=yes", "-o", knownArg, "-o", "GlobalKnownHostsFile=none",
      "-o", "KnownHostsCommand=none", "-o", "HostKeyAlias=orbit-exec", "-o", "HostKeyAlgorithms=ssh-ed25519",
      "-o", "VerifyHostKeyDNS=no", "-o", "CheckHostIP=no", "-o", "UpdateHostKeys=no", "-o", "PermitLocalCommand=no",
      "-o", "ControlMaster=no", "-o", "ControlPath=none",
      ...(agent && SAFE_ARG.test(`IdentityAgent=${agent}`) && !/[ ]|\\$/.test(agent) && /^(?:[A-Za-z]:[\\/]|\/)/.test(agent) ? ["-o", `IdentityAgent=${agent}`] : []),
      ...(pin.identityFile === undefined ? [] : ["-o", "IdentitiesOnly=yes", "-i", pin.identityFile]),
    ];
    return { args, close };
  } catch {
    await close();
    throw new OrbitError("HOLD", "이 PC 에 서버 확인 파일을 준비하지 못했어요");
  }
}
