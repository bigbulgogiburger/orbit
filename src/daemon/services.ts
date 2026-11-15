// 데몬이 함께 돌리는 일(하트비트·알림 창구 등). 모듈이 registerService 로 자기를 더하고, 데몬이 켜고 끈다.
import type { App } from "../core/app.ts";

export type Stop = () => void | Promise<void>;
export type Service = { name: string; start: (app: App) => Stop | Promise<Stop> };

const SERVICES: Service[] = [];

export function registerService(s: Service): void {
  if (SERVICES.some((x) => x.name === s.name)) throw new Error(`같은 이름의 서비스가 있어요: ${s.name}`);
  SERVICES.push(s);
}

export const services = (): readonly Service[] => [...SERVICES];
