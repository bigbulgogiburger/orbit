// 앱 문맥 — 모든 부품이 받는 한 묶음(설정 폴더·DB·환경·시계·이벤트 버스). 전역 상태를 두지 않는다.
import { randomBytes } from "node:crypto";
import type { Db } from "./db.ts";
import { Bus } from "./bus.ts";
import { createVault, type Vault } from "../vault/index.ts";

export type App = {
  home: string;
  db: Db;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  bus: Bus;
  /** 이 데몬(또는 CLI) 실행의 고유 값 — 임대가 어느 실행 것인지 가린다. */
  bootId: string;
  vault: Vault;
  /** 시작 환경에서 한 번만 정한다. 나중 환경 교체·웹·DB 로 바꾸지 않는다. */
  readonly development: boolean;
};

export function makeApp(o: { home: string; db: Db; env?: NodeJS.ProcessEnv; now?: () => Date; bus?: Bus; vault?: Vault }): App {
  return { home: o.home, db: o.db, env: o.env ?? process.env, now: o.now ?? (() => new Date()), bus: o.bus ?? new Bus(o.db), bootId: `boot-${randomBytes(6).toString("hex")}`, vault: o.vault ?? createVault({ home: o.home, env: o.env }), development: (o.env ?? process.env).ORBIT_DEV === "1" };
}

/** 사람이 읽는 짧은 id: 접두어-시각(36진)-무작위. 정렬하면 대략 만든 순서다. */
export function newId(prefix: string, now: Date = new Date()): string {
  return `${prefix}-${now.getTime().toString(36)}-${randomBytes(4).toString("hex")}`;
}

/** 명시한 실행 환경만 쓴다. 웹·DB 설정으로 개발 모드를 켤 수 없다. */
export const developmentMode = (app: App): boolean => app.development;
