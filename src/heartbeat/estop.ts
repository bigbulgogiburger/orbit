// 비상 정지(ESTOP) — ORBIT_HOME/ESTOP 파일 하나. 있으면 새 자동 실행(검사·위임·루틴)을 시작하지 않는다.
// 파일이 깨졌거나(JSON 아님·폴더) 확인하다 오류가 나도 멈춘 것으로 본다(fail-safe). 사람이 직접 누르는 일은 막지 않는다.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { OrbitError, optText } from "../core/errors.ts";
import { notify } from "../notify/notify.ts";
import { atomicWrite } from "../runner/fsx.ts";

export const ESTOP_FILE = "ESTOP";

export type EstopState = {
  on: boolean;
  /** 파일은 있는데 읽지 못했다(그래도 멈춤으로 본다). */
  broken: boolean;
  by: string | null;
  at: string | null;
  reason: string | null;
  problem: string | null;
  /** 깨진 파일의 본 것 표시(내용 해시) — 본 파일과 다른 깨진 파일로 바뀌었으면 풀지 않는다. 못 읽으면 "unreadable". */
  brokenId: string | null;
};

const OFF: EstopState = { on: false, broken: false, by: null, at: null, reason: null, problem: null, brokenId: null };

/** 깨진 ESTOP 의 안내 — 파서·OS 오류 원문(경로가 들어 있다)은 화면·응답으로 내지 않는다. */
const BROKEN_PROBLEM = "모두 멈춤 표시를 읽지 못해 멈춘 것으로 봐요. owner 가 '다시 돌리기' 를 누르면 풀려요"; // ORB-300: 'ESTOP 파일' 같은 내부 말 대신

const UNREADABLE = "unreadable";
/** 깨진 파일 내용의 해시 앞 16자 — 내용 자체는 응답에 내지 않는다. 폴더 등 못 읽으면 고정값. */
function brokenIdOf(f: string): string {
  try {
    return createHash("sha256").update(readFileSync(f)).digest("hex").slice(0, 16);
  } catch {
    return UNREADABLE;
  }
}

export const estopPath = (home: string): string => join(home, ESTOP_FILE);

export function estopState(home: string): EstopState {
  const f = estopPath(home);
  try {
    // 링크를 따라가지 않는다 — 가리키는 곳이 없는(깨진) 링크도 "있음"이고, 읽지 못하니 멈춤으로 본다.
    lstatSync(f);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return OFF;
    return { ...OFF, on: true, broken: true, problem: BROKEN_PROBLEM, brokenId: UNREADABLE };
  }
  try {
    const v = JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>;
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("JSON 객체가 아니에요");
    const s = (x: unknown): string | null => (typeof x === "string" ? x.slice(0, 200) : null);
    return { on: true, broken: false, by: s(v.by), at: s(v.at), reason: s(v.reason), problem: null, brokenId: null };
  } catch {
    return { ...OFF, on: true, broken: true, problem: BROKEN_PROBLEM, brokenId: brokenIdOf(f) };
  }
}

/** 모두 멈춤 켜기(파일 만들기)·끄기(파일 지우기). 둘 다 감사 기록을 남긴다. */
export function setEstop(app: App, o: { on: boolean; by: string; reason?: unknown }): EstopState {
  const f = estopPath(app.home);
  if (o.on) {
    const reason = optText(o.reason, "멈추는 이유", { max: 200 });
    const at = app.now().toISOString();
    try {
      atomicWrite(f, `${JSON.stringify({ by: o.by, at, reason }, null, 2)}\n`);
    } catch {
      throw new OrbitError("CONFLICT", "ESTOP 파일을 만들지 못했어요 - 같은 자리에 폴더가 있으면 직접 지워 주세요");
    }
    audit(app, o.by, "heartbeat.estop.on", ESTOP_FILE, { reason });
    notify(app, { kind: "heartbeat.estop", severity: "urgent", title: "모두 멈춤(ESTOP) - 새 자동 실행을 시작하지 않아요", body: reason ?? "", ref: "#/heartbeat", dedupeKey: `hb:estop:${at}` });
  } else {
    const { broken } = estopState(app.home);
    try {
      rmSync(f, { force: true });
    } catch {
      throw new OrbitError("CONFLICT", "ESTOP 을 지우지 못했어요 - 파일이 아니면 직접 지워 주세요");
    }
    audit(app, o.by, "heartbeat.estop.off", ESTOP_FILE, broken ? { broken: true } : {});
  }
  app.bus.emit("heartbeat", {});
  return estopState(app.home);
}
