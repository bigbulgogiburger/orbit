// orbit merge - 로컬 머지 게이트(ORB-15). gate 는 판정만 보이고, run 은 사람이 터미널에서 직접 칠 때만 병합한다.
// run 은 gate 가 보여 준 판정 해시를 --gate 로 다시 줘야 한다(본 판정 그대로일 때만). 비대화형(파이프·에이전트·하트비트)은 거절 - 자동 머지 길은 없다.
// 종료 코드: 0 끝남(gate 는 통과) · 1 규칙상 못 함(보류·바뀜·충돌·대상이 움직임) · 2 시작 못 함(권한·비대화형·저장소) · 64 사용법.
import { resolve } from "node:path";
import { OrbitError } from "../core/errors.ts";
import { localPerson } from "../daemon/client.ts";
import { openApp } from "../daemon/daemon.ts";
import { type GateResult, mergeGate, repoTargetOf } from "../merge/gate.ts";
import { mergeNow, recordHumanReview, resolveFinding } from "../merge/merge.ts";
import { PUSH_HOOKS_NOTE, previewPush, pushNow } from "../merge/push.ts";
import { projectOfRepo, syncProjects } from "../org/projects.ts";
import { readContext } from "../runner/context.ts";
import { EXIT, type Io, UsageError, humanAtTerminal, oneLine, parseArgs, short, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const SUBS = ["gate", "run", "review", "resolve", "push"] as const;

export const MERGE_USAGE = `  orbit merge gate [--repo 경로] [--head rev] [--base rev] [--target branch] [--agent 이름] [--json]   머지 게이트 판정(0 통과 · 1 보류)
  orbit merge run --gate <판정 해시> [--repo …] [--head …] [--base …] [--target …] [--by 이름]       merge - 터미널에서 사람이 직접(gate 가 보인 해시를 다시)
  orbit merge review approve|reject --gate <판정 해시> --scope <확인한 범위> [--repo …] [--by 이름]   사람 검토 기록
  orbit merge resolve <리뷰 id> <지적 id> fixed|accepted --reason <이유> [--repo …] [--by 이름]       AI 지적을 고쳤음·수용으로 처리
  orbit merge push [--view <미리 보기 지문>] [--repo …] [--by 이름]                                  merge 결과를 원격으로 push - 없으면 미리 보기, 있으면 터미널에서 사람이 직접 push`;

function render(g: GateResult): string {
  const lines = [
    `${g.verdict === "PASS" ? "[통과]" : "[보류]"} ${g.targetRef}${g.targetOid === null ? "" : ` (${short(g.targetOid)})`} ← head ${g.head === null ? "?" : short(g.head)} · base ${g.base === null ? "?" : short(g.base)}`,
    `  합친 결과 tree: ${g.resultTree === null ? "모름" : short(g.resultTree)}${g.policy === null ? "" : ` · 정책 ${g.policy.source} ${short(g.policy.fingerprint)}`}`,
  ];
  if (g.evidence !== null) {
    const d = g.evidence.decision;
    const card = d.effective ? "승인 · 효력 있음" : d.answer === null ? "적용된 답 없음" : `적용된 답 ${d.answer} · 효력 없음`;
    lines.push(`  검사 ${g.evidence.check.label} · AI 리뷰 ${g.evidence.ai.label} · 사람 검토 ${g.evidence.humanReviews.length}건 · 결정 카드 ${card}`);
    for (const f of g.evidence.openFindings) lines.push(`  ! 열린 필수 지적 ${f.reviewId} ${f.findingId}: ${oneLine(f.text, 160)}`);
  }
  for (const x of g.explain) lines.push(`  ◇ ${x.code}: ${oneLine(x.text, 300)}`);
  for (const n of g.notes) lines.push(`  · ${oneLine(n, 300)}`);
  if (g.checkedOut !== null) lines.push(`  대상 branch 를 체크아웃한 작업 폴더: ${g.checkedOut.path} (${g.checkedOut.clean ? "깨끗함 - merge 하면 빨리 감기로 맞춘다" : "커밋 안 한 변경 있음 - merge 거절"})`);
  lines.push(`  판정 해시: ${g.gateHash}`);
  return lines.join("\n");
}

export async function mergeMain(sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  if (sub === undefined || !(SUBS as readonly string[]).includes(sub)) throw new UsageError(`모르는 명령: merge ${sub ?? ""}`.trim());
  const common = ["repo", "head", "base", "target", "agent", "by"];
  const p = parseArgs(rest, {
    values: sub === "run" ? [...common, "gate"] : sub === "review" ? [...common, "gate", "scope"] : sub === "resolve" ? ["repo", "by", "reason"] : sub === "push" ? ["repo", "by", "view"] : common,
    bools: ["json"],
    maxPos: sub === "review" ? 1 : sub === "resolve" ? 3 : 0,
  });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  const refuse = (message: string, code: number = EXIT.refused): number => {
    io.err(`${message}\n`);
    return code;
  };
  if (sub === "run" && str(p.flags.gate) === undefined) throw new UsageError("--gate <판정 해시> 가 필요하다 - 먼저 'orbit merge gate' 로 판정을 보세요");
  if (sub === "review" && (p.pos[0] === undefined || str(p.flags.gate) === undefined || str(p.flags.scope) === undefined)) throw new UsageError("orbit merge review approve|reject --gate <해시> --scope <확인한 범위>");
  if (sub === "resolve" && (p.pos.length !== 3 || str(p.flags.reason) === undefined)) throw new UsageError("orbit merge resolve <리뷰 id> <지적 id> fixed|accepted --reason <이유>");

  const repoDir = resolve(io.cwd, str(p.flags.repo) ?? ".");
  const app = openApp(home, io.env);
  try {
    const read = (await readContext({ repoDir, home }));
    if (!read.ok) return refuse(`거절됨(${read.code}): ${read.message}`);
    syncProjects(app);
    const project = projectOfRepo(app, read.ctx.repo.rootCommit);
    if (project === null) return refuse("거절됨(NO_PROJECT): 이 저장소가 붙은 프로젝트가 없다 - 'orbit repo add' 로 먼저 승인하세요");
    // --target 이 없으면 이 저장소의 기본 브랜치(#470) - 화면 판정과 같은 기본값.
    const range = { projectId: project.id, path: read.ctx.top, head: str(p.flags.head), base: str(p.flags.base), targetRef: str(p.flags.target) ?? repoTargetOf(app, project.id, read.ctx.repo.rootCommit), agent: str(p.flags.agent) };
    // 터미널에서 사람이 직접 치는가 - stdin·stdout 모두 TTY 일 때만(run.ts). 파이프·에이전트가 돌린 명령은 아니다.
    const via = { channel: "cli" as const, interactive: humanAtTerminal(io) };
    const who = () => localPerson(app, str(p.flags.by));

    switch (sub) {
      case "gate": {
        const g = (await mergeGate(app, range));
        show(g, render(g));
        return g.verdict === "PASS" ? EXIT.ok : EXIT.notPass;
      }
      case "run": {
        if (!via.interactive) return refuse("거절됨(NOT_INTERACTIVE): merge 는 사람이 터미널에서 직접 해야 해요. 파이프나 에이전트, 자동 실행은 받지 않아요");
        const r = (await mergeNow(app, { ...range, person: who(), seenGateHash: str(p.flags.gate), via }));
        show(r, `merge 했어요: ${r.targetRef} ${short(r.oldOid)} → ${short(r.newOid)}\n  합친 결과 tree: ${short(r.mergedTree)}${r.syncedWorktree === null ? "" : `\n  작업 폴더를 빨리 감기로 맞췄어요: ${r.syncedWorktree}`}`);
        return EXIT.ok;
      }
      case "review": {
        if (!via.interactive) return refuse("거절됨(NOT_INTERACTIVE): 사람 검토 기록은 사람이 터미널에서 직접 남겨야 해요");
        const h = (await recordHumanReview(app, { ...range, person: who(), seenGateHash: str(p.flags.gate), verdict: p.pos[0], checkedScope: str(p.flags.scope), via }));
        show(h, `사람 검토를 남겼다: ${h.id} [${h.verdict}] tree ${short(h.subject.tree)}`);
        return EXIT.ok;
      }
      case "push": {
        // 미리 보기도 원격을 읽으므로 사람이 터미널에서 칠 때만. push 는 미리 보기가 보인 지문(--view)을 다시 줘야 한다.
        if (!via.interactive) return refuse("거절됨(NOT_INTERACTIVE): 원격 push 는 사람이 터미널에서 직접 해야 해요. 파이프나 에이전트, 자동 실행은 받지 않아요");
        const view = str(p.flags.view);
        if (view === undefined) {
          const v = (await previewPush(app, { projectId: project.id, path: read.ctx.top, person: who(), via }));
          const text = v.state === "refused"
            ? `[거절] ${v.code}: ${oneLine(v.reason ?? "", 300)}`
            : `[${v.state === "ready" ? "올릴 수 있음" : "이미 올라가 있음"}] ${v.localBranch === null ? "" : `${v.localBranch.slice(11)} `}commit ${short(v.sha ?? "")} → 원격 ${v.remote} (${v.url}) ${v.branch}
  ${PUSH_HOOKS_NOTE}
  미리 보기 지문: ${v.viewHash}
  올리려면: orbit merge push --view ${v.viewHash}`;
          show(v, text);
          return v.state === "ready" ? EXIT.ok : EXIT.notPass;
        }
        const r = (await pushNow(app, { projectId: project.id, path: read.ctx.top, person: who(), via, viewHash: view }));
        show(r, r.state === "pushed" ? `올렸다: commit ${short(r.sha)} → ${r.remote} ${r.branch}` : `이미 올라가 있다: ${r.remote} ${r.branch} = ${short(r.sha)}`);
        return EXIT.ok;
      }
      case "resolve": {
        if (!via.interactive) return refuse("거절됨(NOT_INTERACTIVE): 지적 처리는 사람이 터미널에서 직접 해야 해요");
        const r = (await resolveFinding(app, { projectId: project.id, path: read.ctx.top, person: who(), reviewId: p.pos[0], findingId: p.pos[1], kind: p.pos[2], reason: str(p.flags.reason), via }));
        show(r, `처리했다: ${r.reviewId} ${r.findingId} → ${r.kind === "fixed" ? "고쳤음" : "수용"}`);
        return EXIT.ok;
      }
    }
    throw new UsageError(`모르는 명령: merge ${sub}`);
  } catch (e) {
    if (e instanceof OrbitError) {
      io.err(`거절됨(${e.code}): ${e.message}\n`);
      return e.code === "HOLD" || e.code === "CONFLICT" ? EXIT.notPass : EXIT.refused;
    }
    throw e;
  } finally {
    app.db.close();
  }
}

registerCommand("merge", { usage: MERGE_USAGE, run: mergeMain });
