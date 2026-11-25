// 파일 쓰기 도구 - 쓰다 만 파일이 남지 않게 임시 파일에 쓰고 이름을 바꾼다.
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

/**
 * 이미 있으면 쓰지 않고 false - 두 프로세스가 동시에 불러도 한 쪽만 true 다("한 건만 접수"의 바탕).
 * 임시 파일에 다 쓴 뒤 하드 링크로 이름을 붙이므로 읽는 쪽은 다 쓰인 내용만 본다.
 * 링크가 안 되는 파일시스템이면 한 건만 통과하는 보장을 표식 파일(`<대상>.claim`, 배타적 생성)로 하고, 대상 이름은 완성본을 rename 해서만 만든다
 * (쓰는 도중의 파일이 보이거나 쓰기 실패 뒤 빈 대상이 남지 않는다). 표식은 지우지 않는다 - 표식만 있고 대상이 없으면 쓰다 멈춘 것이라 false(이미 처리됨)로 거절한다.
 * link 는 시험에서 링크가 안 되는 파일시스템을 흉내내려고 바꿔 끼운다.
 */
export function exclusiveWrite(file: string, text: string, link: (from: string, to: string) => void = linkSync): boolean {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tmp, text, "utf8");
    try {
      link(tmp, file);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      try {
        writeFileSync(`${file}.claim`, "", { flag: "wx" });
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw e2;
      }
      if (existsSync(file)) return false;
      renameSync(tmp, file);
      return true;
    }
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** 파일 이름에 써도 되는 값인가 - 경로 구분자·`..` 를 막는다. */
export const isSafeName = (v: string): boolean => /^[A-Za-z0-9._-]{1,200}$/.test(v) && v !== "." && v !== "..";
