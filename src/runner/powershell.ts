// PowerShell module discovery and .NET compilation must stay in the caller's
// private temporary directory, including with an empty service environment.
import { join } from "node:path";
import { childEnv } from "./secrets.ts";

export function powershellEnv(parent: NodeJS.ProcessEnv, dir: string): Record<string, string> {
  return {
    ...childEnv(parent), HOME: dir, USERPROFILE: dir,
    APPDATA: dir, LOCALAPPDATA: dir, TEMP: dir, TMP: dir,
    PSModuleAnalysisCachePath: join(dir, "module-analysis-cache"),
  };
}
