// aside repl 출력에서 @@SHOT 묶음을 PNG 로 풀고, 나머지 출력은 로그인 링크를 가려서 그대로 보인다.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const [out, shots] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const text = readFileSync(out, "utf8");
const rest = text.replace(/@@SHOT (\S+) ([A-Za-z0-9+/=]+) @@END/g, (_, name, b64) => {
  const file = join(shots, name.endsWith(".png") ? name : name + ".png");
  writeFileSync(file, Buffer.from(b64, "base64"));
  return `[스크린샷 저장: ${file}]`;
});
process.stdout.write(rest.replace(/\/login\/[A-Za-z0-9_-]{12,}/g, "/login/<가림>").replace(/([?&](?:t|token|code)=)[A-Za-z0-9_.~-]{8,}/g, "$1<가림>").replace(/orbit_sid_\d+=[^;\s]+/g, "orbit_sid=<가림>").replace(/(csrf[A-Za-z_-]*[\"':= ]+)[A-Za-z0-9_-]{16,}/gi, "$1<가림>"));
