import { constants } from "node:fs";
import fs from "node:fs/promises";
import { OrbitError } from "../core/errors.ts";
import { networkPath } from "./cli-guide.ts";
import type { Connection, ProblemNext } from "./types.ts";

const missing = "이 PC 에서 키 파일을 찾지 못했어요";
const unreadable = "키 파일을 읽을 권한이 없어요";
const notPrivate = "개인 키 파일 모양이 아니에요(공개 키 .pub 를 고르셨나요?)";
const next: ProblemNext = "settings";
const keyError = (message: string) => new OrbitError("HOLD", message, { next, field: "path" });

/** A bounded format check. SSH still checks the key, its permissions and the server independently. */
export async function checkKeyFile(connection: Connection): Promise<void> {
  if (connection.kind !== "ssh" || "alias" in connection.target || connection.target.auth.kind !== "key-file") return;
  const { path } = connection.target.auth;
  // Do not open a Windows UNC or device path just to produce a diagnostic.
  if (process.platform === "win32" && networkPath(path)) throw keyError(missing);
  try {
    if (!(await fs.stat(path)).isFile()) throw keyError(notPrivate);
    const file = await fs.open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw keyError(notPrivate);
      const sample = Buffer.alloc(Math.min(stat.size, 512));
      const head = await file.read(sample, 0, sample.length, 0);
      const header = /^-----BEGIN ((?:OPENSSH |RSA |DSA |EC |ENCRYPTED )?PRIVATE KEY)-----\r?\n(?:[\w-]+: [^\r\n]*\r?\n)*(?:\r?\n)?[A-Za-z0-9+/]+={0,2}\r?\n/.exec(sample.toString("latin1", 0, head.bytesRead));
      if (!header) throw keyError(notPrivate);
      const tail = await file.read(sample, 0, sample.length, stat.size - sample.length);
      const footer = "-----END " + header[1] + "-----";
      if (!sample.toString("latin1", 0, tail.bytesRead).trimEnd().endsWith("\n" + footer)) throw keyError(notPrivate);
    } finally {
      await file.close();
    }
  } catch (e) {
    if (e instanceof OrbitError) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw keyError(missing);
    if (code === "EACCES" || code === "EPERM") throw keyError(unreadable);
    if (code === "EISDIR") throw keyError(notPrivate);
    throw keyError("키 파일을 확인하지 못했어요. 연결 설정에서 키 파일을 확인해 주세요.");
  }
}
