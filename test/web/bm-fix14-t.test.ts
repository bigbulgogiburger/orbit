import assert from "node:assert/strict";
import { after, test } from "node:test";
import { applyApproval, receiveApproval, type Approval } from "../../src/approvals/approvals.ts";
import { run } from "../../src/core/db.ts";
import { disableTemplate, enableTemplate, templatesFor, templateStale } from "../../src/observe/template-card.ts";
import { testTemplate } from "../../src/observe/template-verify.ts";
import { templateBlockedByNewerCard } from "../../ui/src/lib/observe.ts";
import { cleanup } from "./helpers.ts";

const { templateWorld } = await import(new URL("../observe/fake-cloud-cli.mjs", import.meta.url).href);
after(cleanup);

test("OFL1 높은 판의 고정 카드 차단 조건이 화면과 서버에서 같다", async () => {
  const { app, owner, s, apply, propose } = await templateWorld();
  const older: Approval = apply(propose());
  const olderId = String(older.payload.templateId);
  assert.equal((await testTemplate(app, olderId, owner.id)).ok, true);

  const check = (name: string, card: Approval, blocked: boolean) => {
    const templates = templatesFor(app, s.id);
    const template = templates.find(({ id }) => id === card.payload.templateId);
    assert.ok(template, name);
    const reason = templateStale(app, card);
    assert.equal(reason, blocked ? "더 새 카드가 있어요" : null, name);
    assert.equal(templateBlockedByNewerCard(template, templates), reason !== null, name);
  };

  check("같은 판의 고정 카드만 있음", older, false);
  const newer: Approval = propose();
  const newerId = String(newer.payload.templateId);
  check("낮은 판의 고정 카드가 있음", newer, false);
  check("높은 판의 열린 고정 카드가 있음", older, true);
  assert.throws(() => enableTemplate(app, olderId, owner.id), /더 새 카드가 있어요/);

  // 카드가 연결되지 않은 판을 시험 자료로 만든다.
  run(app.db, "UPDATE observe_templates SET approval_id = NULL WHERE id = ?", newerId);
  check("높은 판에 고정 카드가 없음", older, false);
  assert.equal(enableTemplate(app, olderId, owner.id).status, "enabled");
  run(app.db, "UPDATE observe_templates SET approval_id = ? WHERE id = ?", newer.id, newerId);
  check("높은 판에 고정 카드가 있어도 이미 켜진 낮은 판은 유효함", older, false);
  disableTemplate(app, s.id, owner.id);

  receiveApproval(app, { id: newer.id, answer: "reject", personId: owner.id, seenViewHash: newer.viewHash, channel: "web", identityVerified: true });
  const rejected = applyApproval(app, newer.id, "test");
  assert.equal(rejected.status, "applied");
  assert.equal(rejected.answer, "reject");
  check("높은 판의 거절을 적용해도 낮은 판이 막힘", older, true);
});
