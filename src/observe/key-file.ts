import { constants } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import { OrbitError } from "../core/errors.ts";
import { networkPath } from "./cli-guide.ts";
import type { Connection, ProblemNext } from "./types.ts";

const missing = "이 PC 에서 키 파일을 찾지 못했어요";
const unreadable = "키 파일을 읽을 권한이 없어요";
const notPrivate = "개인 키 파일 모양이 아니에요(공개 키 .pub 를 고르셨나요?)";
const next: ProblemNext = "settings";
const keyError = (message: string, reason = "key-unverified") => new OrbitError("HOLD", message, { next, field: "path", reason });

const envelopes = ["", "OPENSSH ", "RSA ", "DSA ", "EC ", "ENCRYPTED "].map((type) => ({
  header: Buffer.from("-----BEGIN " + type + "PRIVATE KEY-----"),
  footer: Buffer.from("\n-----END " + type + "PRIVATE KEY-----"),
}));
// The first two letters of the type (including PRIVATE for an unprefixed key) identify the header length.
const headerProbeBytes = "-----BEGIN ".length + 2;
const sampleBytes = Math.max(...envelopes.map(({ header }) => header.length + 1));
const LF = 0x0a;
const CR = 0x0d;

async function readHeader(file: FileHandle, sample: Buffer) {
  const probe = await file.read(sample, 0, headerProbeBytes, 0);
  if (probe.bytesRead !== headerProbeBytes) return null;
  const prefix = sample.subarray(0, headerProbeBytes);
  const envelope = envelopes.find(({ header }) => header.subarray(0, headerProbeBytes).equals(prefix));
  if (!envelope) return null;

  const { header, footer } = envelope;
  const remainder = header.length + 1 - headerProbeBytes;
  const line = await file.read(sample, headerProbeBytes, remainder, headerProbeBytes);
  if (line.bytesRead !== remainder || !header.equals(sample.subarray(0, header.length))) return null;
  const bodyOffset = header.length + 1;
  if (sample[header.length] === LF) return { footer, bodyOffset };
  if (sample[header.length] !== CR) return null;
  const newline = await file.read(sample, 0, 1, bodyOffset);
  return newline.bytesRead === 1 && sample[0] === LF ? { footer, bodyOffset: bodyOffset + 1 } : null;
}

const trailingSpace = (byte: number) => (byte >= 0x09 && byte <= CR) || byte === 0x20 || byte === 0xa0;

async function hasFooter(file: FileHandle, sample: Buffer, footer: Buffer, size: number, bodyOffset: number) {
  // Preserve the old EOF search limit for trailing whitespace. Read at most a delimiter-sized window at a time.
  const earliest = Math.max(bodyOffset + 1, size - 512);
  const width = footer.length;
  for (let end = size; end - width >= earliest; end -= width) {
    const start = end - width;
    const { bytesRead } = await file.read(sample, 0, width, start);
    if (bytesRead !== width) return false;
    let suffixBytes = width;
    while (suffixBytes > 0 && trailingSpace(sample[suffixBytes - 1]!)) suffixBytes--;
    if (suffixBytes === 0) continue;

    const prefixBytes = width - suffixBytes;
    if (start - prefixBytes < earliest || !footer.subarray(prefixBytes).equals(sample.subarray(0, suffixBytes))) return false;
    if (prefixBytes === 0) return true;
    const prefix = await file.read(sample, 0, prefixBytes, start - prefixBytes);
    return prefix.bytesRead === prefixBytes && footer.subarray(0, prefixBytes).equals(sample.subarray(0, prefixBytes));
  }
  return false;
}

/** A bounded format check. SSH still checks the key, its permissions and the server independently. */
export async function checkKeyFile(connection: Connection): Promise<void> {
  if (connection.kind !== "ssh" || "alias" in connection.target || connection.target.auth.kind !== "key-file") return;
  const { path } = connection.target.auth;
  // Do not open a Windows UNC or device path just to produce a diagnostic.
  if (process.platform === "win32" && networkPath(path)) throw keyError(missing, "key-missing");
  try {
    if (!(await fs.stat(path)).isFile()) throw keyError(notPrivate, "key-format");
    const file = await fs.open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const sample = Buffer.alloc(sampleBytes);
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw keyError(notPrivate, "key-format");
      const header = await readHeader(file, sample);
      if (!header || !(await hasFooter(file, sample, header.footer, stat.size, header.bodyOffset))) {
        throw keyError(notPrivate, "key-format");
      }
    } finally {
      sample.fill(0);
      await file.close();
    }
  } catch (e) {
    if (e instanceof OrbitError) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw keyError(missing, "key-missing");
    if (code === "EACCES" || code === "EPERM") throw keyError(unreadable, "key-unreadable");
    if (code === "EISDIR") throw keyError(notPrivate, "key-format");
    throw keyError("키 파일을 확인하지 못했어요. 연결 설정에서 키 파일을 확인해 주세요.");
  }
}
