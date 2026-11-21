import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as card from "../../ui/src/lib/card-text.ts";

test("ORB-378 알려진 본문만 읽고 공백과 해시, 모르는 옛 글은 그대로 둔다", () => {
  const body = "이슈: 제목  \n담당 에이전트: 빌더 · 모델: test\n저장소: repo\n출처: Orbit\n\n주의";
  const actual = Reflect.get(card, "approvalBodyView")("delegate-start", body);
  assert.deepEqual(actual.rows, [["이슈", "제목  "], ["담당 에이전트", "빌더 · 모델: test"], ["저장소", "repo"], ["출처", "Orbit"]]);
  assert.equal(actual.rest, "\n주의");
  for (const kind of ["delegate-start", "observe-action", "observe-template", "skill-activate", "budget-raise", "unattended-local"]) {
    assert.deepEqual(Reflect.get(card, "approvalBodyView")(kind, "옛 본문\n  내용"), { rows: [], rest: "옛 본문\n  내용" });
  }
});
test("ORB-378 지난 배포 결과는 적용한 승인에서만 따로 읽어 표시한다", () => {
  const s = readFileSync(new URL("../../ui/src/pages/approvals.tsx", import.meta.url), "utf8");
  assert.ok(/a.kind === "deploy" && a.status === "applied" && a.answer === "approve" && <DeployResultBadge/.test(s));
});

test("ORB-385 종류 이름과 뒤의 번호 칩이 같은 flex 항목에 있다", () => {
  const s = readFileSync(new URL("../../ui/src/pages/approvals.tsx", import.meta.url), "utf8");
  assert.ok(/shown\[i \+ 1\]\?\.id/.test(s));
  assert.ok(/inline-flex min-w-0 max-w-full items-center[^\n]*[\s\S]{0,800}<IdChip id=\{pairedId\}/.test(s));
});
