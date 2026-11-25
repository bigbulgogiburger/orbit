// ORB-312 - 빈 상태·기본값 7곳(UAT45 fresh D-28·Z-26·B-18·B-36·G-33·I-22). 고친 것을 되돌리면 이 단언들이 실패한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AGENT_PICK_BRAIN, defaultBrainFor } from "../../ui/src/lib/brains.ts";
import { NEED_PROJECT, deployNeed, routineNeed, runsListEmpty } from "../../ui/src/lib/empty.ts";
import { skillScopeValue } from "../../ui/src/lib/project-pick.ts";
import type { Brain } from "../../ui/src/lib/types.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("ORB-312 1 실행 기록: 전체가 0건이면 거르기와 상관없이 처음 빈 상태, 거르기에 가려진 것이 있을 때만 '거르기를 풀면'", () => {
  assert.equal(runsListEmpty(0, true, 0), "first", "기본 거르기(모니터링 정기 읽기 숨기기)가 처음 빈 상태를 가린다");
  assert.equal(runsListEmpty(0, true, 1), "filtered");
  assert.equal(runsListEmpty(0, true, undefined), "filtered", "전체를 아직 못 읽었으면 단정하지 않는다");
  assert.equal(runsListEmpty(0, false, undefined), "first");
  assert.equal(runsListEmpty(3, true, 0), "rows");
  const r = ui("pages/runs.tsx");
  assert.match(r, /const any = useApi<\{ runs: Run\[\] \}>\(filtered && page\?\.runs\.length === 0 \? "\/api\/runs\?limit=1" : null\);/);
  // ORB-436: 「문제만」으로 걸러 읽은 쪽에 문제 줄이 없고 더 읽을 기록이 남았으면 그 말이 먼저 - 그 밖에는 같은 판정
  assert.match(r, /\{runs\.length === 0 && readRuns\.length > 0 && moreToRead \? \([\s\S]*?\) : runsListEmpty\(runs\.length, filtered, any\.error === null \? any\.data\?\.runs\.length : undefined\) === "filtered" \? \(/);
  assert.doesNotMatch(r, /runs\.length === 0 && \(filter\.problemsOnly \|\| filter\.hideObserveReads\)/, "옛 판정(거르기만 보면 거르기 안내)이 남았다");
});

test("ORB-312 2 예산: 빈 상태·사건 안내 문장은 해요체, soft/hard 원어 없이 - 상태 표지는 ORB-268 형식(한국어 먼저·괄호 원어) 그대로", () => {
  const b = ui("pages/budget.tsx");
  assert.doesNotMatch(b, /명시하세요/);
  // 전체 정책 없음 띠가 같은 말을 하고 있으면 빈 상태는 할 일만(ORB-327 ⑬) - 띠가 없을 때는 예전 문장 그대로
  assert.match(b, /hint=\{!canEdit \? "예산 한도가 필요하면 전체 owner 에게 설정을 부탁해 주세요\." : o\.unset\.global \? "아래에서 한도를 정하거나 '무제한'으로 둬 주세요\." : "정책이 없으면 위임이 막혀요\. 아래에서 한도를 정하거나 '무제한'으로 둬 주세요\."\}/);
  assert.match(b, /description="경고 선에 닿으면 알림만 하고, 한도에 닿으면 새 위임과 모니터링 읽기를 멈춰요\. 멈춤은 카드를 적용하거나 다음 집계 기간이 시작돼야 풀려요\."/); // ORB-432: 예산 '창' → '집계 기간', '사건' → '멈춤'
  // 안내 문장(description=·hint=) 안에는 soft·hard 원어가 없다
  for (const m of b.matchAll(/(?:description|hint)="([^"]*)"/g)) assert.doesNotMatch(m[1]!, /\b(soft|hard)\b/, m[1]!);
});

const brain = (name: string, permission: Brain["permission"], probe: "pass" | "warn" | "fail" | null): Brain =>
  ({ name, kind: "codex", label: name, model: null, permission, timeoutSec: 600, lastProbe: probe === null ? null : { status: probe, at: "2026-11-16T00:00:00Z" } }) as Brain;

test("ORB-312 3 에이전트 모델 기본값: 담당·구현은 쓰기 가능하고 연결 확인된 모델, 맞는 게 없으면 비워서 사람이 고른다", () => {
  const list = [brain("a-api", "read-only", null), brain("b-ro", "read-only", "pass"), brain("c-unprobed", "workspace-write", null), brain("d-write", "workspace-write", "warn")];
  assert.equal(defaultBrainFor("builder", list), "d-write", "이름 순 첫 모델(읽기만·미확인)로 잡혔다");
  assert.equal(defaultBrainFor("lead", list), "d-write");
  assert.equal(defaultBrainFor("reviewer", list), "b-ro", "리뷰는 연결 확인된 첫 모델");
  assert.equal(defaultBrainFor("builder", [brain("a-api", "read-only", "pass"), brain("c", "workspace-write", "fail")]), "", "맞는 게 없으면 비운다");
  assert.equal(defaultBrainFor("qa", [brain("x", "workspace-write", null)]), "", "연결 확인 전 모델은 기본값이 아니다");
  const c = ui("components/create-dialogs.tsx");
  assert.match(c, /const brain = defaultBrainFor\(role, d\.brains\);/);
  assert.match(c, /options: d\.brains\.length > 0 \? \[\["", "모델을 고르세요"\] as \[string, string\], \.\.\.d\.brains\.map/, "빈 값이 칸에 보이지 않는다(보이는 값 ≠ 보낼 값)");
  assert.match(c, /value: brain,/);
  assert.doesNotMatch(c, /value: d\.brains\[0\]\?\.name \?\? ""/);
  // ORB-320 11(두뇌가 없으면 빈 값 = '먼저 연결')과 합침 - 두뇌가 있는데 맞는 것이 없어 빈 값이면 '골라 주세요'가 먼저
  assert.match(c, /blockWhy: \(v\) => \(d\.brains\.length > 0 && !d\.brains\.some\(\(b\) => b\.name === v\.brain\) \? AGENT_PICK_BRAIN : agentFormWhy\(v, d\.owner === true, d\.agents\)\),/);
  assert.match(AGENT_PICK_BRAIN, /골라 주세요/);
});

test("ORB-312 4 은퇴한 에이전트의 빈 실행 기록: '깨어나 일하면'·「하트비트로」 대신 은퇴 안내", () => {
  // ORB-320 3 이 같은 결함을 먼저 고쳐 main 에 들어갔다 - 묶을 때 그 한 길(RETIRED_NOTE)로 합쳤다. 은퇴하면 빈 기록 칸이 「하트비트로」를 권하지 않는다.
  const org = ui("pages/org.tsx");
  // ORB-329 3: 실행 칸은 그 칸의 상태만(은퇴 문장은 머리 띠에 한 번) - 그래도 「하트비트로」를 권하지 않는다
  assert.match(org, /a\.status === "retired" && runs\.length === 0 \? <p[^>]*>\{RETIRED_RUNS_EMPTY\}<\/p> : <AgentRunRows/);
  assert.doesNotMatch(/export const RETIRED_RUNS_EMPTY = "([^"]+)"/.exec(org)![1]!, /깨어나 일하면|하트비트/);
  const note = /export const RETIRED_NOTE = "([^"]+)"/.exec(org)![1]!;
  assert.match(note, /은퇴해서 더 일하지 않아요/);
  assert.doesNotMatch(note, /깨어나 일하면|하트비트로 깨워/, "은퇴했는데 하트비트로 깨우라고 권한다");
});

test("ORB-312 5 배포 카드 받기: 같은 화면이면 배포 대상 칸은 '위'(실제 배치 - 대상 칸이 카드 받기보다 먼저)", () => {
  const here = deployNeed(0, 0, 1, "p1", { here: true });
  assert.match(here!.text, /위 배포 대상 칸에서/);
  assert.doesNotMatch(here!.text, /아래/);
  assert.match(deployNeed(0, 0, 1, "p1")!.text, /프로젝트 화면의 배포 대상 칸/);
  // 배치 근거: DeployPanel 에서 대상 추가(TargetEditor)·대상 목록·꺼진 대상이 RequestCard 보다 앞에 그려진다
  const d = ui("components/deploy.tsx");
  const panel = d.slice(d.indexOf("export function DeployPanel"));
  assert.ok(panel.indexOf("<TargetEditor") < panel.indexOf("<RequestCard"), "대상 칸이 카드 받기 아래로 옮겨졌다 - 안내 문구도 바꿔야 한다");
  assert.ok(panel.indexOf("deployOffId(projectId)") < panel.indexOf("<RequestCard"));
});

test("ORB-312 6 스킬 제안 범위: 보이는 값과 「제안하기」가 보는 값이 같다 - 프로젝트가 없으면 owner 의 기본은 '전체'", () => {
  assert.equal(skillScopeValue("", "", true), "global", "'전체'가 보이는데 상태는 빈 프로젝트였다");
  assert.equal(skillScopeValue("", "", false), "");
  assert.equal(skillScopeValue("", "p1", true), "p1");
  assert.equal(skillScopeValue("global", "p1", true), "global");
  assert.equal(skillScopeValue("p2", "p1", false), "p2");
  const s = ui("pages/skills.tsx");
  assert.match(s, /const value = skillScopeValue\(target, defaultProject\.current, isOwner\);/);
  assert.match(s, /<NativeSelect id="propose-scope" value=\{value\} onChange=/);
  assert.match(s, /const scope = value === "global" \? "global" : "project";/);
  assert.match(s, /\{value === "" && \(\n\s*<NativeSelectOption value="" disabled>/, "고를 것이 없을 때 보이는 값이 상태와 다르다");
});

test("ORB-312 7 점검 추가: 프로젝트가 없으면 '고르세요'뿐인 양식 대신 먼저 할 일과 저장소 붙이기 길(모니터링 1단계와 같은 안내)", () => {
  assert.equal(routineNeed([]), NEED_PROJECT);
  assert.equal(routineNeed([{ id: "p1" }]), null);
  assert.ok(NEED_PROJECT.actions.some((a) => a.create === "repo"));
  const h = ui("pages/heartbeat.tsx");
  const add = h.slice(h.indexOf("function AddRoutine"), h.indexOf("<form", h.indexOf("function AddRoutine")));
  assert.match(add, /const need = dir\.ready \? routineNeed\(dir\.projects\) : null;\n\s*if \(need !== null\)\n\s*return \(\n\s*<div className="mt-3 secondary-actions">\n\s*<NeedBox need=\{need\} \/>/);
});
