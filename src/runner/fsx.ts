// 파일 쓰기 도구 — 쓰다 만 파일이 남지 않게 임시 파일에 쓰고 이름을 바꾼다.
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function atomicWrite(file: string, text: string): void {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tmp, text, "utf8");
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** 파일 이름에 써도 되는 값인가 — 경로 구분자·`..` 를 막는다. */
export const isSafeName = (v: string): boolean => /^[A-Za-z0-9._-]{1,200}$/.test(v) && v !== "." && v !== "..";
