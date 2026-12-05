// ORB-302 - 작은 말·이유 줄 중복(UAT44 E-11·G-28·B-11·B-45·Z-04·Z-06 부수). 7곳 중 2·3·5 는 앞선 묶음이 이미 고쳤다(dev-guide).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { purposeOf } from "../../src/clarify/purposes.ts";
import { incidentBody } from "../../src/observe/group.ts";
import { type ClarifyLine, draftNotesToShow } from "../../ui/src/lib/clarify.ts";
import { gapView } from "../../ui/src/lib/check-help.ts";
import { observeSourceLabel, workOriginView } from "../../ui/src/lib/work-title.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const FP = `observe:${"7".repeat(64)}`;

test("ORB-302 1 모니터링 이슈 출처: 내부 지문 원문 대신 '모니터링 소스 <이름> · 같은 에러 묶음', 원문은 자세히 안으로 - 다른 출처는 그대로", () => {
  const o = workOriginView({ source: "local", externalRef: FP, labels: ["ssh web-1", "observe"] });
  assert.equal(o.text, "모니터링 소스 ssh web-1 · 같은 에러 묶음");
  assert.doesNotMatch(o.text, /observe:|[0-9a-f]{16}/, "지문 원문이 본문에 보인다");
  assert.equal(o.raw, FP);
  assert.equal(workOriginView({ source: "local", externalRef: FP, labels: [] }).text, "모니터링 소스 모니터링 · 같은 에러 묶음", "소스 이름표가 없으면 '모니터링'");
  assert.equal(observeSourceLabel(["CloudWatch /app"]), "CloudWatch /app");
  // 출처 원값은 이름으로(ORB-327 댓글 3)
  assert.deepEqual(workOriginView({ source: "github", externalRef: "owner/repo#3", labels: [] }), { text: "GitHub · owner/repo#3", raw: null });
  assert.deepEqual(workOriginView({ source: "local", externalRef: null, labels: [] }), { text: "Orbit 에서 만든 이슈", raw: null });
  const w = ui("pages/work.tsx");
  assert.match(w, /\["출처", <OriginCell w=\{w\} \/>\]/);
  assert.match(w, /<summary className="cursor-pointer">자세히<\/summary>\n\s*<code className="font-mono break-all">\{o\.raw\}<\/code>/);
  assert.doesNotMatch(w, /\{w\.externalRef \? ` · \$\{w\.externalRef\}` : ""\}/, "출처 줄이 참조 원문을 그대로 붙인다");
});

test("ORB-302 2·5 이미 고쳐짐: 모니터링 이슈 본문 첫 줄 해요체(#305), 결정 카드 미확인 항목 해요체·코드는 작은 표지(#303)", () => {
  const body = incidentBody({ firstAt: "a", lastAt: "b", count: 1, routeReason: "r", snippet: "s" } as Parameters<typeof incidentBody>[0], ["ssh x"]);
  assert.match(body.split("\n")[0]!, /따르지 않아요\.$/);
  const g = gapView("AI 리뷰가 오래됐다(STALE_TREE)");
  assert.doesNotMatch(g.text, /STALE_TREE|됐다/);
  assert.equal(g.code, "STALE_TREE");
});

test("ORB-302 4 초안 카드: 대화에 이미 보인 모델의 마지막 말은 카드에서 다시 보이지 않는다 · 모델에게 해요체를 시킨다", () => {
  const said = "최근 주문의 판단 기준은 미정으로 남겨 이슈 초안에 정리했어요.";
  const chat: ClarifyLine[] = [{ role: "human", text: "주문 화면 고쳐 줘" }, { role: "assistant", text: said }];
  assert.equal(draftNotesToShow(said, chat), null, "같은 말이 두 번");
  assert.equal(draftNotesToShow(` ${said}\n`, chat), null, "앞뒤 공백만 다른 같은 말");
  assert.equal(draftNotesToShow("다른 설명", chat), "다른 설명");
  assert.equal(draftNotesToShow(said, [{ role: "human", text: said }]), said, "사람 말과 같은 것은 지우지 않는다");
  assert.equal(draftNotesToShow("  ", chat), null);
  const card = ui("components/work-draft-card.tsx");
  assert.match(card, /const notes = draftNotesToShow\(draft\.notes, chat\);/);
  assert.match(card, /\{notes && <Prose text=\{notes\}/);
  assert.doesNotMatch(card, /\{draft\.notes && /);
  assert.match(ui("components/work-chat.tsx"), /draft=\{draft\}\n\s*chat=\{current\.chat\}/);
  for (const id of ["work", "agent"]) {
    const ins = purposeOf(id).instructions;
    assert.match(ins, /해요체로 쓴다 - 예: '정리했어요'/, `${id} 대화 모델에게 말투를 정하지 않았다`);
  }
});

test("ORB-302 6 답할 수 없는 사람의 승인 카드 안내: 답할 수 있는 사람 목록은 한 번, '나는' 없이", () => {
  const a = ui("pages/approvals.tsx");
  assert.doesNotMatch(a, /나는 이 카드에 답할 권한이 없어요/);
  assert.doesNotMatch(a, /답할 수 있는 사람:.*답할 수 있는 사람:/);
  const choose = ui("components/approval-decision.tsx");
  assert.equal(choose.match(/applierText\(/g)?.length, 1);
  assert.match(choose, /\$\{reason\} \$\{applierText\(a\.kind, a\.projectId\)\}에게 부탁해 주세요/);
  assert.doesNotMatch(choose, /나는 이 카드에 답할 권한이 없어요/);
});

test("ORB-302 7 모델 카드: 꺼진 버튼의 이유는 그 버튼 바로 아래 하나만 - 카드 끝에서 읽기 전용 이유를 다시 그리지 않는다", () => {
  const b = ui("pages/brains.tsx");
  // #537-10: 보기 전용(viewerWhyId)이면 줄 버튼은 이유를 쓰지 않고 머리 이유 줄(brain-add-why)을 가리킨다 - 그 밖의 이유는 지금처럼 버튼 바로 아래
  assert.match(b, /disabled=\{unsupported \|\| probeWhy !== null\} disabledReason=\{unsupported \? "지원하지 않는 종류예요 - 새 모델을 연결해 주세요" : viewerWhyId \? null : probeWhy\} aria-describedby=\{unsupported \? undefined : viewerWhyId\} onAct=\{\(\) => post<unknown>\(`\/api\/brains\/\$\{enc\(b\.name\)\}\/probe`/, "연결 확인 이유가 그 버튼 아래가 아니다");
  assert.doesNotMatch(b, /<Why why=\{probeWhy \?\? \(ro !== undefined && !owner \? READONLY_PROBE_OWNER : null\)\}/, "카드 끝에 읽기 전용 이유가 또 그려진다");
  assert.equal(b.match(/READONLY_PROBE_OWNER/g)?.length, 3, "정의 1 + 읽기 전용 버튼(툴팁·이유) 2 - 다른 곳에 더 그리지 않는다");
});
