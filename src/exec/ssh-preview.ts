import { tmpdir } from "node:os";
import type { App } from "../core/app.ts";
import { tryGitAsync } from "../runner/git.ts";
import { runArgv, type ArgvResult } from "../runner/proc.ts";
import { childEnv } from "../runner/secrets.ts";
import { DOCTOR_TIMEOUT_SEC } from "./doctor.ts";
import { prepareSshPin } from "./ssh-pin.ts";
import type { SshConfig, SshCopyPin } from "./store.ts";
import { remoteWords, sshBase } from "./wrap.ts";

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const reached = (result: ArgvResult) =>
  result.started && !result.timedOut && typeof result.exitCode === "number" && result.exitCode !== 255;

export async function previewSshLocation(app: App, config: SshConfig, hostKey: SshCopyPin, localPath?: string) {
  const started = performance.now();
  const pin = await prepareSshPin(app, { config }, hostKey);
  const env = childEnv(app.env);
  const remoteGit = (...args: string[]) => runArgv("ssh", [
    ...pin.args, ...sshBase(config), "--",
    ...remoteWords(["git", "-C", config.remoteRoot, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args]),
  ], { cwd: tmpdir(), env, timeoutSec: DOCTOR_TIMEOUT_SEC, maxBytes: 64 * 1024 });
  try {
    const result = await remoteGit("rev-parse", "--git-dir");
    let connected = reached(result);
    const git = connected && result.exitCode === 0 && !result.truncated && result.stdout.trim() !== "";
    const local = git && localPath
      ? await tryGitAsync(localPath, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { timeoutSec: DOCTOR_TIMEOUT_SEC })
      : null;
    const head = local?.status === 0 ? local.stdout.trim() : "";
    let hasCommit: boolean | null = null;
    if (OID.test(head)) {
      // The runtime also looks for the object, independent of the checked-out branch.
      const object = await remoteGit("cat-file", "-t", head);
      connected = reached(object);
      if (connected && !object.truncated) hasCommit = object.exitCode === 0 && object.stdout.trim() === "commit";
    }
    return { connected, git, hasCommit, commitShort: hasCommit ? head.slice(0, 7) : null,
      ms: Math.round(performance.now() - started) };
  } finally { await pin.close(); }
}
