import { registerStartupRecovery } from "../core/hooks.ts";
import { recoverDeployments } from "./operations.ts";
// Called only after the daemon seat is held, before the generic run reaper.
registerStartupRecovery("deploy", recoverDeployments);
