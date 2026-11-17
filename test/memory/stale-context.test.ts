// #73: 재색인이 끝나지 않은 동안 결정 기억은 두뇌 입력에서 빼되, 일반 기억 검색·인계는 유지한다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { applyApproval, getApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { makeApp } from "../../src/core/app.ts";
import { ensureAudit } from "../../src/core/audit.ts";
import { openDb } from "../../src/core/db.ts";
import { contextFor } from "../../src/core/hooks.ts";
import { addMemory, collectDecisions, ensureMemory, putHandoff, rebuildMemoryIndex, searchMemory } from "../../src/memory/memory.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);

for (const query of ["허용", "허용할까요", "허용 unmatchedword"]) {
  test(`reject: stale 색인의 결정 메모리 제외·이유 표시·재색인 뒤 회복 - ${query} (#73)`, () => {
    const app = makeApp({ home: tmp("orbit-mem-stale-"), db: openDb(":memory:"), env: {} });
    try {
      ensureAudit(app);
      ensureOrg(app);
      ensureMemory(app);
      const owner = addPerson(app, { name: "주인" }, "test").id;
      const projectId = createProject(app, { name: "색인 시험" }, "test").id;
      const card = requestUnattendedLocal(app, projectId, true, "test");
      receiveApproval(app, { id: card.id, answer: "approve", personId: owner, seenViewHash: getApproval(app, card.id).viewHash, channel: "web", identityVerified: true });
      applyApproval(app, card.id, "test");
      collectDecisions(app);
      addMemory(app, { projectId, kind: "note", title: "허용할까요 메모", body: "NOTE73: 허용 범위를 확인" }, "test");
      addMemory(app, { projectId, kind: "failure", title: "허용할까요 실패", body: "FAIL73: 허용 검사 실패 원인" }, "test");
      putHandoff(app, "project", projectId, { body: "HANDOFF73: 다음 할 일" }, "test");
      const ctx = (): string => contextFor(app, { projectId, agentId: null, query }).text;
      assert.match(ctx(), new RegExp(card.id), "양성 대조: 정상 결정 메모리가 없다");

      // 이전 기억 행은 남겨 두고 재색인만 실패시킨다. 검색 결과가 빈 것만으로 제외 시험이 통과하면 안 된다.
      app.db.exec("CREATE TRIGGER hold_reindex BEFORE DELETE ON memories BEGIN SELECT RAISE(ABORT, 'reindex held'); END");
      app.db.prepare("UPDATE memory_files SET stale=1, stale_reason='fts_stale test' WHERE project_id=?").run(projectId);
      assert.equal(searchMemory(app, { projectId, q: query, any: true }).index, "stale");
      const stale = ctx();
      assert.doesNotMatch(stale, new RegExp(card.id), "stale 결정 메모리가 모델 입력에 들어갔다");
      assert.match(stale, /메모리 색인이 낡아 결정 메모리를 쓰지 않았어요/, "검색 결과가 비어도 제외 이유가 남아야 한다");
      assert.match(stale, /HANDOFF73/, "인계 문서는 그대로 이어져야 한다");
      if (query !== "허용할까요") {
        assert.match(stale, /NOTE73/, "LIKE로 찾을 수 있는 메모를 함께 빼면 안 된다");
        assert.match(stale, /FAIL73/, "LIKE로 찾을 수 있는 실패 메모리를 함께 빼면 안 된다");
        assert.ok(searchMemory(app, { projectId, q: "허용", kinds: ["decision"] }).results.some((m) => m.ref === card.id), "메모리 검색 자체에서 결정을 지우면 안 된다");
      }

      app.db.exec("DROP TRIGGER hold_reindex");
      rebuildMemoryIndex(app, projectId);
      const recovered = ctx();
      assert.match(recovered, new RegExp(card.id), "재색인 뒤 결정 메모리가 다시 붙지 않았다");
      assert.doesNotMatch(recovered, /메모리 색인이 낡아 결정 메모리를 쓰지 않았어요/, "회복 뒤에도 낡음 안내가 남았다");
      assert.match(recovered, /NOTE73/);
      assert.match(recovered, /FAIL73/);
      assert.match(recovered, /HANDOFF73/);
    } finally {
      app.db.close();
    }
  });
}
