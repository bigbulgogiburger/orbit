import { tmpdir } from "node:os";
import type { App } from "../core/app.ts";
import { tryGitAsync } from "../runner/git.ts";
import { runArgv } from "../runner/proc.ts";
import { childEnv } from "../runner/secrets.ts";
import { DOCTOR_TIMEOUT_SEC } from "./doctor.ts";
import { prepareSshPin } from "./ssh-pin.ts";
import type { SshConfig, SshCopyPin } from "./store.ts";
import { remoteWords, sshBase } from "./wrap.ts";

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export async function previewSshLocation(app: App, config: SshConfig, hostKey: SshCopyPin, localPath?: string) {
  const started = performance.now();
  const pin = await prepareSshPin(app, { config }, hostKey);
  try {
    const result = await runArgv("ssh", [...pin.args, ...sshBase(config), "--",
      ...remoteWords(["git", "-C", config.remoteRoot, "rev-parse", "--verify", "HEAD"])],
    { cwd: tmpdir(), env: childEnv(app.env), timeoutSec: DOCTOR_TIMEOUT_SEC, maxBytes: 64 * 1024 });
    const ms = Math.round(performance.now() - started);
    const connected = result.started && !result.timedOut && result.exitCode !== 255 && result.exitCode !== null;
    const remote = result.stdout.trim();
    const git = connected && result.exitCode === 0 && !result.truncated && OID.test(remote);
    const local = git && localPath ? await tryGitAsync(localPath, ["rev-parse", "--verify", "HEAD^{commit}"]) : null;
    const head = local?.status === 0 ? local.stdout.trim() : "";
    return { connected, git, sameCommit: git && OID.test(head) ? remote === head : null, ms };
  } finally { await pin.close(); }
}
