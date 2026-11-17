import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { readSecretLine } from "../../src/cli/secret-input.ts";

function input(tty: boolean) {
  const stream = new PassThrough() as PassThrough & { isTTY: boolean; isRaw: boolean; setRawMode: (raw: boolean) => void };
  stream.isTTY = tty; stream.isRaw = false; stream.setRawMode = (raw) => { stream.isRaw = raw; };
  return stream as unknown as NodeJS.ReadStream;
}
test("CLI 파이프: 한 줄·UTF-8·크기 상한, 값이 출력되지 않는다", async () => {
  const s = input(false), printed: string[] = [];
  const p = readSecretLine(s, (v) => printed.push(v));
  s.emit("data", "fake-한글-value\nignored-next-line");
  assert.equal(await p, "fake-한글-value");
  assert.deepEqual(printed, []);
  const large = input(false), q = readSecretLine(large, () => {});
  large.emit("data", "x".repeat(16_385));
  await assert.rejects(q, /16KB/);
});
test("CLI TTY: 숨김 입력·지우기·취소 후 raw 모드 복원, 값 되찍기 0", async () => {
  const s = input(true), printed: string[] = [];
  const p = readSecretLine(s, (v) => printed.push(v));
  assert.equal(s.isRaw, true);
  s.emit("data", "fake-secretX\u007f\r");
  assert.equal(await p, "fake-secret");
  assert.equal(s.isRaw, false);
  assert.equal(printed.join("").includes("fake-secret"), false);
  const c = input(true), cancelled = readSecretLine(c, () => {});
  c.emit("data", "fake-value\u0003");
  await assert.rejects(cancelled, /취소/);
  assert.equal(c.isRaw, false);
});
for (const tty of [false, true]) test(`모니터링 PEM 숨김 입력: 여러 줄·종료 표지·크기 상한 (tty=${tty})`, async () => {
  const s = input(tty), printed: string[] = [];
  const p = readSecretLine(s, v => printed.push(v), { pem: true });
  const key = "-----BEGIN OPENSSH PRIVATE KEY-----\nfake-key-line\n-----END OPENSSH PRIVATE KEY-----\n";
  s.emit("data", tty ? key.replace(/\n/g, "\r") : key.replace(/\n/g, "\r\n"));
  assert.equal(await p, key);
  assert.equal(printed.join("").includes("fake-key-line"), false);
  assert.equal(s.isRaw, false);
  const large = input(tty), q = readSecretLine(large, () => {}, { pem: true });
  large.emit("data", "x".repeat(64_001));
  await assert.rejects(q, /64KB/);
  assert.equal(large.isRaw, false);
});
