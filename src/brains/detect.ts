// 이 PC 의 두뇌 CLI 감지(ORB-196 첫 세팅) — 두뇌를 만들기 전에 "찾은 것"을 제안하려고 Claude Code·Codex 실행 파일이 PATH 에 있는지와
// 그 CLI 의 로그인 상태만 읽는다. 아무것도 저장하지 않고(DB·감사·금고 없음), 모델을 부르지 않는다.
// 자식 환경은 기본 허용 목록(childEnv)뿐 — 임시 프로필은 cli-login·envAllow [] 라 구독 토큰·모델 키가 감지 자식에 가지 않는다.
// 응답은 종류·찾음·로그인 상태·로그인 방식만(경로·버전 원문·계정 정보 없음).
import type { App } from "../core/app.ts";
import { runForApp } from "../core/drain.ts";
import { childEnv } from "../runner/secrets.ts";
import { loginStatus } from "./login.ts";
import { which } from "./stream.ts";
import type { BrainProfile } from "./types.ts";

export type DetectedBrain = {
  kind: "claude-code" | "codex";
  found: boolean;
  /** 찾지 못했으면 null. 찾았으면 logged-in·logged-out·unknown(확인 불가). */
  login: { status: "logged-in" | "logged-out" | "unknown"; authMethod: string | null } | null;
};

const CANDIDATES = [
  { kind: "claude-code", cli: "claude" },
  { kind: "codex", cli: "codex" },
] as const;

/** 감지용 임시 프로필 — 저장하지 않는다. */
const probeProfile = (kind: "claude-code" | "codex", cli: string): BrainProfile => ({
  name: "detect",
  kind,
  label: "detect",
  model: null,
  cli,
  envAllow: [],
  auth: { mode: "cli-login" },
  permission: "read-only",
  timeoutSec: 30,
  inactivitySec: 30,
  location: "local",
  options: {},
  builtin: false,
});

async function detectOnce(app: App): Promise<DetectedBrain[]> {
  const lookup = childEnv(app.env);
  return Promise.all(CANDIDATES.map(async ({ kind, cli }): Promise<DetectedBrain> => {
    let found = false;
    try {
      found = which(cli, lookup) !== null;
    } catch {
      found = false;
    }
    if (!found) return { kind, found: false, login: null };
    const l = await loginStatus(probeProfile(kind, cli), app.env);
    return { kind, found: true, login: { status: l.status, authMethod: l.authMethod } };
  }));
}

// 진행 중인 감지는 앱마다 하나로 합친다 — 여러 번 눌러도 로그인 확인 자식이 불어나지 않게(같은 Promise 를 돌려준다).
const inflight = new WeakMap<App, Promise<DetectedBrain[]>>();

export function detectBrains(app: App): Promise<DetectedBrain[]> {
  const running = inflight.get(app);
  if (running !== undefined) return running;
  const p = runForApp(app, () => detectOnce(app)).finally(() => {
    if (inflight.get(app) === p) inflight.delete(app);
  });
  inflight.set(app, p);
  return p;
}
