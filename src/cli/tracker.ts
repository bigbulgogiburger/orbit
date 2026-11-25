// orbit tracker - 외부 트래커(GitHub Issues·GitLab)를 프로젝트에 붙이고, 지금 가져오고, 외부 이슈에 댓글을 남긴다. 웹과 같은 함수·같은 규칙.
// 종료 코드: 0 끝남 · 1 가져오기 실패·규칙상 못 함 · 2 없는 대상·틀린 값·도구 없음(gh) · 64 사용법.
import { userInfo } from "node:os";
import type { App } from "../core/app.ts";
import { OrbitError, isId } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { GITLAB_CAPS, type CapState, type GitLabCap, type GitLabProbe } from "../tracker/gitlab-probe.ts";
import { addTracker, commentOnWork, getTracker, listTrackers, probeGithubTracker, probeJiraTracker, probeTracker, removeTracker, syncTracker } from "../tracker/tracker.ts";
import { clearTrackerSecret, setTrackerSecret } from "../tracker/secrets.ts";
import { readSecretLine } from "./secret-input.ts";
import { EXIT, type Io, UsageError, missingArgument, oneLine, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit tracker list [--project id] [--json]
  orbit tracker secret set|clear <id> [--field token|email]   값은 숨김 입력 또는 표준 입력 한 줄(인자 금지)
  orbit tracker add <종류> … --auth <gh|none|token|env>       종류에 맞는 인증 방식 선택
  orbit tracker add github --project <id> --repo <owner/name>        (gh 자체 로그인을 쓴다)
  orbit tracker add gitlab --project <id> --base-url <주소> --path <group/proj> [--token-env ORBIT_…] [--allow-plain-http]
                                                  (--allow-plain-http: 이 PC 밖 http 주소 허용 - 폐쇄망 등 꼭 필요할 때만, 토큰이 암호화 없이 나간다)
  orbit tracker add jira --project <id> --base-url <사이트> (--project-key <키> | --jql <JQL>) --email-env ORBIT_… --token-env ORBIT_…
                                                  (Jira Cloud: 이메일과 토큰은 값이 아닌 환경변수 이름, 읽기만)
  orbit tracker sync <트래커 id> [--json]          지금 가져오기 - 제목과 본문은 트래커가 원본(덮어씀)
  orbit tracker probe <트래커 id> [--json]         GitLab 기능 확인 / Jira Cloud 인증·서버 정보 확인(읽기만)
  orbit tracker remove <트래커 id>                 트래커만 떼고 가져온 이슈는 남김
  orbit tracker comment <이슈 id> --text <글>      검토 중이거나 완료된 이슈의 외부 이슈에 사람이 직접 댓글`;

const MARK: Record<CapState, string> = { available: "✓", unavailable: "✕", unknown: "?" };
const CAP_LABEL: Record<GitLabCap, string> = { issues: "이슈", mergeRequests: "MR", mrNotes: "MR 댓글", commitStatus: "커밋 상태", pipelines: "파이프라인" };
/** 터미널 칸 수 - 한글·한자·전각 글자는 두 칸(칸 이름만 재므로 이 범위면 된다). */
const cells = (s: string): number => [...s].reduce((n, c) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(c) ? 2 : 1), 0);
const pad = (s: string): string => s + " ".repeat(Math.max(1, 12 - cells(s)));

/** 기능 확인 결과 → 사람이 읽는 글. */
function probeText(display: string, p: GitLabProbe): string {
  const out = [`GitLab 기능 확인: ${display} · API ${p.apiVersion} · ${p.serverVersion === null ? "버전 모름" : `GitLab ${p.serverVersion}`}${p.gitRangeOnly === true ? " · git 범위 경로만" : ""}`];
  out.push(`  ${MARK[p.project.state]} ${pad("프로젝트")}${oneLine(p.project.reason, 160)}`);
  for (const k of GITLAB_CAPS) out.push(`  ${MARK[p.caps[k].state]} ${pad(CAP_LABEL[k])}${oneLine(p.caps[k].reason, 160)}`);
  out.push(`  ? ${pad("쓰기 권한")}써 보지 않았어요. 댓글이나 상태를 남겨 보면 흔적이 남아요`);
  for (const n of p.notes) out.push(`  · ${oneLine(n, 200)}`);
  return out.join("\n");
}

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

/** CLI 와 시험이 같은 숨김 입력·금고 경계를 쓴다. 시험은 앱과 입력을 주입한다. */
export async function trackerSecretCommand(app: App, op: "set" | "clear", id: string, field: "token" | "email", io: Io, readValue = () => readSecretLine(process.stdin, io.err)): Promise<number> {
  try {
    if (!isId(id) || !id.startsWith("trk-")) throw new OrbitError("BAD_INPUT", "트래커 번호가 올바르지 않아요");
    const t = getTracker(app, id);
    if (t.auth !== "token") throw new OrbitError("BAD_INPUT", "토큰 입력 방식(--auth token) 트래커만 비밀을 넣는다");
    if (field === "email" && t.kind !== "jira") throw new OrbitError("BAD_INPUT", "이메일은 Jira 에만 입력한다");
    if (op === "set" && !(await app.vault.status()).ok) throw new OrbitError("UNAVAILABLE", "OS 자격 증명 저장소를 쓸 수 없어요. 환경변수 이름 방식을 써 주세요. GitHub 은 gh 로그인을 쓰면 돼요");
    const r = op === "set" ? await setTrackerSecret(app, id, field, await readValue(), actorOf()) : await clearTrackerSecret(app, id, field, actorOf());
    io.out(`${r.field}: ${r.present ? "있음" : "없음"}\n`);
    return EXIT.ok;
  } catch (e) {
    if (!(e instanceof OrbitError)) throw e;
    io.err(`거절됨(${e.code}): ${e.message}\n`);
    return EXIT.refused;
  }
}

async function trackerMain(sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  if (sub === "secret") {
    // 일반 파서는 오류에 모르는 인자 원문을 넣는다. 비밀 명령에서는 그 전에 고정 문장으로 거절한다.
    const [op, id, flag, field] = rest;
    if ((op !== "set" && op !== "clear") || !isId(id) || !id.startsWith("trk-") || rest.length !== 2 && !(rest.length === 4 && flag === "--field" && (field === "token" || field === "email")))
      throw new UsageError("사용법: tracker secret set|clear <id> [--field token|email]. 비밀 값은 인자로 받지 않아요");
    const app = openApp(home, io.env);
    try { return await trackerSecretCommand(app, op, id, field === "email" ? "email" : "token", io); }
    finally { app.db.close(); }
  }
  if (sub === undefined || !["list", "add", "sync", "probe", "remove", "comment"].includes(sub)) throw new UsageError(`모르는 명령: tracker ${sub ?? ""}`.trim());
  const p = parseArgs(rest, { values: ["project", "repo", "base-url", "path", "project-key", "jql", "email-env", "token-env", "interval", "text", "auth"], bools: ["json", "allow-plain-http"], maxPos: 1 });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  const need = (what: string): string => {
    const v = p.pos[0];
    if (v === undefined) throw missingArgument(what);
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
            ? "붙은 트래커가 없다 - orbit tracker add"
            : ts
                .map(
                  (t) =>
                    `${t.id}  [${t.kind}] ${t.display}  열림 ${t.counts.open} · 닫힘 ${t.counts.closed}  ${t.lastResult === null ? "아직 안 가져옴" : `${t.lastResult.status} ${oneLine(t.lastResult.message, 120)}`}` +
                    (t.plainHttp === "allowed" ? "  ⚠ 평문 http(허용됨 - 암호화 없이 나감)" : t.plainHttp === "blocked" ? "  ✕ 평문 http 막힘(가져오지 않음)" : "") +
                    (t.lastProbe === null ? "" : `  확인 ${t.lastProbe.apiVersion}${t.lastProbe.serverVersion === null ? "" : ` ${t.lastProbe.serverVersion}`}${t.lastProbe.gitRangeOnly === true ? "(git 범위 경로만)" : ""}`) +
                    (t.lastJiraProbe === null ? "" : `  확인 ${t.lastJiraProbe.ok ? "성공" : "실패"}: ${oneLine(t.lastJiraProbe.message, 160)}`),
                )
                .join("\n"),
        );
        return EXIT.ok;
      }
      case "add": {
        const kind = need("트래커 종류(github·gitlab·jira)");
        const t = addTracker(
          app,
          {
            projectId: str(p.flags.project),
            kind,
            auth: str(p.flags.auth),
            repo: str(p.flags.repo),
            baseUrl: str(p.flags["base-url"]),
            projectPath: str(p.flags.path),
            projectKey: str(p.flags["project-key"]),
            jql: str(p.flags.jql),
            emailEnv: str(p.flags["email-env"]),
            tokenEnv: str(p.flags["token-env"]),
            intervalMin: str(p.flags.interval),
            allowPlainHttp: p.flags["allow-plain-http"] === true,
          },
          actor,
        );
        show({ tracker: t }, `붙였다: ${t.id} [${t.kind}] ${t.display}${t.auth === "token" ? ` - orbit tracker secret set ${t.id}${t.kind === "jira" ? " (이메일은 --field email 도 입력)" : ""}` : ""}`);
        return EXIT.ok;
      }
      case "sync": {
        const r = await syncTracker(app, need("트래커 id"), actor);
        show({ result: r }, `${r.status === "ok" ? "가져옴" : r.status === "unavailable" ? "사용 불가" : "실패"}: ${oneLine(r.message, 300)}`);
        return r.status === "ok" ? EXIT.ok : r.status === "unavailable" ? EXIT.refused : EXIT.notPass;
      }
      case "probe": {
        const id = need("트래커 id");
        const t = listTrackers(app).find((x) => x.id === id);
        if (t?.kind === "github") {
          const r = await probeGithubTracker(app, id, actor);
          show({ probe: r }, r.message);
          return r.ok ? EXIT.ok : EXIT.notPass;
        }
        if (t?.kind === "jira") {
          const r = await probeJiraTracker(app, id, actor);
          show({ probe: r }, `Jira Cloud 확인: ${oneLine(r.message, 300)}${r.serverVersion === null ? "" : ` · ${oneLine(r.serverVersion, 100)}`}`);
          return r.ok ? EXIT.ok : EXIT.notPass;
        }
        const r = await probeTracker(app, id, actor);
        show({ probe: r }, probeText(t?.display ?? id, r));
        return EXIT.ok;
      }
      case "remove": {
        const r = await removeTracker(app, need("트래커 id"), actor);
        show(r, r.warning ?? "뗐어요. 가져온 이슈는 그대로 남아요");
        return EXIT.ok;
      }
      case "comment": {
        const r = await commentOnWork(app, need("이슈 id"), str(p.flags.text), actor);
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
