// 화면에 되찍지 않는 입력. 값은 옵션·환경변수·임시 파일로 받지 않는다.
import { OrbitError } from "../core/errors.ts";

export function readSecretLine(input: NodeJS.ReadStream = process.stdin, prompt: (s: string) => void = (s) => process.stderr.write(s), options: { pem?: boolean } = {}): Promise<string> {
  const tty = input.isTTY === true;
  const wasRaw = input.isRaw;
  return new Promise((resolve, reject) => {
    let value = "";
    let finished = false;
    const finish = (error?: Error): void => {
      if (finished) return;
      finished = true;
      input.off("data", data);
      input.off("end", end);
      input.off("error", fail);
      input.pause();
      if (tty) { input.setRawMode(wasRaw); prompt("\n"); }
      if (error) reject(error); else resolve(value);
    };
    const fail = (): void => finish(new OrbitError("BAD_INPUT", "비밀 입력을 읽지 못했다"));
    const data = (chunk: string | Buffer): void => {
      for (const c of chunk.toString("utf8")) {
        if (c === "\n" || c === "\r") {
          if (!options.pem) return finish();
          if (c === "\r" && !tty) continue;
          value += "\n";
          if (Buffer.byteLength(value) > 64_000) return finish(new OrbitError("BAD_INPUT", "키 입력은 64KB 이하여야 한다"));
          if (/-----END (?:OPENSSH |RSA |EC |ENCRYPTED )?PRIVATE KEY-----\n$/.test(value)) return finish();
          continue;
        }
        if (tty && (c === "\u0003" || c === "\u0004")) return finish(new OrbitError("BAD_INPUT", "비밀 입력을 취소했다"));
        if (tty && (c === "\u007f" || c === "\b")) value = [...value].slice(0, -1).join("");
        else value += c;
        if (Buffer.byteLength(value) > (options.pem ? 64_000 : 16_384)) return finish(new OrbitError("BAD_INPUT", options.pem ? "키 입력은 64KB 이하여야 한다" : "비밀 입력은 16KB 이하여야 한다"));
      }
    };
    const end = (): void => finish();
    if (tty) { prompt("비밀 값을 넣어 주세요. 화면에는 보이지 않아요: "); input.setRawMode(true); }
    input.setEncoding("utf8");
    input.on("data", data).once("end", end).once("error", fail);
    input.resume();
    if (input.readableEnded) finish();
  });
}
