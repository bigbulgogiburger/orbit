// 내가 정한 것(승인한 repo 목록·고정한 정책)을 두는 내 PC 설정 폴더.
// 증거(영수증)는 여기가 아니라 저장소 안쪽 .git/orbit 에 둔다(store.ts).
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export function orbitHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const override = env.ORBIT_HOME;
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) throw new Error(`ORBIT_HOME 은 절대 경로여야 해요: ${override}`);
    return resolve(override);
  }
  if (platform === "win32") {
    const appData = env.APPDATA;
    return join(appData !== undefined && appData !== "" ? appData : join(homedir(), "AppData", "Roaming"), "orbit");
  }
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg !== undefined && isAbsolute(xdg)) return join(xdg, "orbit");
  return join(homedir(), ".config", "orbit");
}
