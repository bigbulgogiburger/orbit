import assert from "node:assert/strict";
import test, { after } from "node:test";
import { applyApproval, getApproval, issueApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { addPerson, createProject, getProject } from "../../src/org/projects.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);

test("ORB-152 unattended card discloses masked logs and code sent via brain to provider", () => {
  const app = memApp();
  const p = createProject(app, { name: "고지 시험" }, "test");
  const card = requestUnattendedLocal(app, p.id, true, "test");
  assert.match(card.body, /자동 진단·맡기기.*가린 로그·코드 조각.*두뇌.*모델 제공자/);
  assert.equal(card.recommend, "hold");
});

test("ORB-152 previously issued card retains body hash and answer apply behavior", () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const p = createProject(app, { name: "옛 카드" }, "test");
  // Issue with the pre-upgrade body; the kind registry is the current implementation.
  const old = issueApproval(app, { kind: "unattended-local", subjectKey: `${p.id}:on`, projectId: p.id,
    title: `${p.name}: 이 PC 에서 무인 검사·위임을 허용할까요?`, body: [
      "켜면 담당 에이전트가 사람 없이 이 PC 에서 저장소의 검사 명령을 돌리고 두뇌에게 일을 맡깁니다.",
      "검사 명령은 저장소 코드(head)를 내 권한으로 실행합니다 — worktree 는 보안 샌드박스가 아닙니다.",
      "격리 실행 장소(Docker·SSH)를 붙이면 이 허용 없이도 무인 실행이 됩니다.",
    ].join("\n"), recommend: "hold", payload: { projectId: p.id, allow: true, unattendedRev: 0 }, createdBy: "test" });
  assert.equal(getApproval(app, old.id).body, old.body);
  assert.equal(getApproval(app, old.id).viewHash, old.viewHash);
  receiveApproval(app, { id: old.id, answer: "approve", personId: owner.id, seenViewHash: old.viewHash, channel: "web", identityVerified: true });
  assert.equal(getProject(app, p.id).allowUnattendedLocal, false);
  assert.equal(applyApproval(app, old.id, "test").status, "applied");
  assert.equal(getProject(app, p.id).allowUnattendedLocal, true);
  assert.equal(getApproval(app, old.id).viewHash, old.viewHash);
});
