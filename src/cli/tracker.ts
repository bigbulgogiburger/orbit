// orbit tracker — 외부 트래커(GitHub Issues·GitLab)를 프로젝트에 붙이고, 지금 가져오고, 외부 이슈에 댓글을 남긴다. 웹과 같은 함수·같은 규칙.
// 종료 코드: 0 끝남 · 1 가져오기 실패·규칙상 못 함 · 2 없는 대상·틀린 값·도구 없음(gh) · 64 사용법.
import { userInfo } from "node:os";
import { OrbitError } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { addTracker, commentOnWork, listTrackers, removeTracker, syncTracker } from "../tracker/tracker.ts";
import { EXIT, type Io, UsageError, oneLine, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit tracker list [--project id] [--json]
  orbit tracker add github --project <id> --repo <owner/name>        (gh 자체 로그인을 쓴다)
  orbit tracker add gitlab --project <id> --base-url <주소> --path <group/proj> [--token-env ORBIT_…] [--allow-plain-http]
                                                  (--allow-plain-http: 이 PC 밖 http 주소 허용 — 폐쇄망 등 꼭 필요할 때만, 토큰이 암호화 없이 나간다)
  orbit tracker sync <트래커 id> [--json]          지금 가져오기 — 제목·본문은 트래커가 원본(덮어씀)
  orbit tracker remove <트래커 id>                 떼기(가져온 일감은 남는다)
  orbit tracker comment <일감 id> --text <글>      검토 중·완료 일감의 외부 이슈에 댓글(사람이 직접)`;

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

async function trackerMain(sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  if (sub === undefined || !["list", "add", "sync", "remove", "comment"].includes(sub)) throw new UsageError(`모르는 명령: tracker ${sub ?? ""}`.trim());
  const p = parseArgs(rest, { values: ["project", "repo", "base-url", "path", "token-env", "interval", "text"], bools: ["json", "allow-plain-http"], maxPos: 1 });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  const need = (what: string): string => {
    const v = p.pos[0];
    if (v === undefined) throw new UsageError(`${what} 를 알려 주세요`);
    return v;
  };
  const actor = actorOf();
  const app = openApp(home, io.env);
  try {
    switch (sub) {
      case "list": {
        const ts = listTrackers(app, { projectId: str(p.flags.project) });
        show(
          { trackers: ts },
          ts.length === 0
            ? "붙은 트래커가 없다 — orbit tracker add"
            : ts
                .map(
                  (t) =>
                    `${t.id}  [${t.kind}] ${t.display}  열림 ${t.counts.open} · 닫힘 ${t.counts.closed}  ${t.lastResult === null ? "아직 안 가져옴" : `${t.lastResult.status} ${oneLine(t.lastResult.message, 120)}`}` +
                    (t.plainHttp === "allowed" ? "  ⚠ 평문 http(허용됨 — 암호화 없이 나감)" : t.plainHttp === "blocked" ? "  ✕ 평문 http 막힘(가져오지 않음)" : ""),
                )
                .join("\n"),
        );
        return EXIT.ok;
      }
      case "add": {
        const kind = need("트래커 종류(github·gitlab)");
        const t = addTracker(
          app,
          {
            projectId: str(p.flags.project),
            kind,
            repo: str(p.flags.repo),
            baseUrl: str(p.flags["base-url"]),
            projectPath: str(p.flags.path),
            tokenEnv: str(p.flags["token-env"]),
            intervalMin: str(p.flags.interval),
            allowPlainHttp: p.flags["allow-plain-http"] === true,
          },
          actor,
        );
        show({ tracker: t }, `붙였다: ${t.id} [${t.kind}] ${t.display}`);
        return EXIT.ok;
      }
      case "sync": {
        const r = await syncTracker(app, need("트래커 id"), actor);
        show({ result: r }, `${r.status === "ok" ? "가져옴" : r.status === "unavailable" ? "사용 불가" : "실패"}: ${oneLine(r.message, 300)}`);
        return r.status === "ok" ? EXIT.ok : r.status === "unavailable" ? EXIT.refused : EXIT.notPass;
      }
      case "remove": {
        removeTracker(app, need("트래커 id"), actor);
        show({ ok: true }, "뗐다(가져온 일감은 그대로)");
        return EXIT.ok;
      }
      case "comment": {
        const r = await commentOnWork(app, need("일감 id"), str(p.flags.text), actor);
        show(r, `댓글을 남겼다: ${r.externalRef}`);
        return EXIT.ok;
      }
    }
    throw new UsageError(`모르는 명령: tracker ${sub}`);
  } catch (e) {
    if (e instanceof OrbitError) {
      io.err(`거절됨(${e.code}): ${e.message}\n`);
      return e.code === "BAD_INPUT" || e.code === "NOT_FOUND" || e.code === "UNAVAILABLE" ? EXIT.refused : EXIT.notPass;
    }
    throw e;
  } finally {
    app.db.close();
  }
}

registerCommand("tracker", { usage: USAGE, run: trackerMain });
