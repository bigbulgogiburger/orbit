// 머지 게이트 API(ORB-15) - 판정 보기는 누구나(읽기만), 병합·사람 검토 기록·지적 처리는 이 프로젝트의 결정 권한이 있는 세션의 사람만.
// 병합 요청은 화면에 보인 판정 해시(seenGateHash)를 다시 보내야 한다 - 그 사이 판정이 바뀌었으면 409.
import { OrbitError } from "../../core/errors.ts";
import { mergeNow, recordHumanReview, resolveFinding } from "../../merge/merge.ts";
import { previewPush, pushNow } from "../../merge/push.ts";
import { mergedRecordOf } from "../../merge/records.ts";
import { repoTargetOf } from "../../merge/gate.ts";
import { repoOf, safeRev } from "../gitcards.ts";
import { mergeGateOff } from "../offload.ts";
import { route } from "../router.ts";
import { changesRange, changesWithPatches, readFilePatch } from "../changes.ts";

route("GET", "/api/projects/:id/repos/:root/changes", async ({ app, params, query }) =>
  changesWithPatches(app, await changesRange(app, params.id as string, params.root as string, query.get("head"), query.get("base"))),
);
route("GET", "/api/projects/:id/repos/:root/changes/patch", async ({ app, params, query }) =>
  readFilePatch(app, await changesRange(app, params.id as string, params.root as string, query.get("head"), query.get("base")), query.get("path")),
);

const AGENT = /^[a-z][a-z0-9_-]{0,31}$/;
const pathOf = (app: Parameters<typeof repoOf>[0], params: Record<string, string>): string => repoOf(app, params.id as string, params.root as string).path;
// 대상 가지는 없으면 이 저장소의 기본 브랜치(rangeOf), 있으면 targetRefOf 가 모양을 검사한다 - 글자가 아닌 값을 기본 가지로 바꿔 넣지 않는다.
const targetOf = (v: unknown): string | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new OrbitError("BAD_INPUT", "대상 branch 이름은 글자여야 해요");
  return v;
};
const agentOf = (v: unknown): string | undefined => (typeof v === "string" && AGENT.test(v) ? v : undefined);

/** 요청에서 판정 범위(head·base·대상 가지)를 읽는다. 리비전은 안전한 모양만. */
/** 대상 가지를 안 주면 이 저장소의 기본 브랜치(#470, repoTargetOf) - 판정 보기 · 병합 · 사람 검토가 같은 기본값을 써야 판정 해시가 맞는다. */
const rangeOf = (app: Parameters<typeof repoOf>[0], params: Record<string, string>, src: { head?: unknown; base?: unknown; target?: unknown; agent?: unknown }) => ({
  head: safeRev(src.head),
  base: safeRev(src.base),
  targetRef: targetOf(src.target) ?? repoTargetOf(app, params.id as string, params.root as string),
  agent: agentOf(src.agent),
});

route("GET", "/api/projects/:id/repos/:root/merge-gate", async ({ app, params, query }) => {
  const path = pathOf(app, params);
  const gate = await mergeGateOff(app, { projectId: params.id as string, path, ...rangeOf(app, params, { head: query.get("head"), base: query.get("base"), target: query.get("target"), agent: query.get("agent") }) });
  // 병합 기록은 판정 밖의 화면용 - 이미 들어 있다는 판정일 때만 찾는다(보통 판정에 git 을 더하지 않는다).
  const merged = gate.head !== null && gate.blockers.some((b) => b.code === "ALREADY_MERGED") ? await mergedRecordOf(path, params.root as string, gate.head, gate.targetRef) : null;
  return { ...gate, mergedRecord: merged };
});

route("POST", "/api/projects/:id/repos/:root/merge", async ({ app, params, body, person }) =>
  (await mergeNow(app, { projectId: params.id as string, path: pathOf(app, params), ...rangeOf(app, params, body), person, seenGateHash: body.seenGateHash, via: { channel: "web" } })),
);

route("POST", "/api/projects/:id/repos/:root/human-review", async ({ app, params, body, person }) =>
  (await recordHumanReview(app, {
    projectId: params.id as string,
    path: pathOf(app, params),
    ...rangeOf(app, params, body),
    person,
    seenGateHash: body.seenGateHash,
    verdict: body.verdict,
    checkedScope: body.checkedScope,
    via: { channel: "web" },
  })),
);

route("POST", "/api/projects/:id/repos/:root/findings/resolve", async ({ app, params, body, person }) =>
  (await resolveFinding(app, { projectId: params.id as string, path: pathOf(app, params), person, reviewId: body.reviewId, findingId: body.findingId, kind: body.kind, reason: body.reason, via: { channel: "web" } })),
);

// 병합 뒤 원격 push(ORB-199) - 미리 보기도 원격을 읽으므로(ls-remote) 병합 버튼과 같은 사람만. 요청 본문에서는 viewHash 하나만 읽는다(원격·브랜치·옵션은 서버가 계산).
route("GET", "/api/projects/:id/repos/:root/push", async ({ app, params, person }) =>
  (await previewPush(app, { projectId: params.id as string, path: pathOf(app, params), person, via: { channel: "web" } })),
);

route("POST", "/api/projects/:id/repos/:root/push", async ({ app, params, body, person }) =>
  (await pushNow(app, { projectId: params.id as string, path: pathOf(app, params), person, via: { channel: "web" }, viewHash: body.viewHash })),
);
