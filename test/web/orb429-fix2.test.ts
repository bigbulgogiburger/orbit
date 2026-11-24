import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as cardText from "../../ui/src/lib/card-text.ts";
import { appliedLineText } from "../../ui/src/lib/decision.ts";

const ui = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

const oldInstruction = "승인을 적용한 뒤 사람이 '한 번 실행' 을 누르면 한 번만 실행해요.";
const rules = "모두 멈춤·예산을 다시 확인해요. 배포 권한은 없고 AWS 는 읽기만 해요.";
const oldApply = "사람 승인이 적용됐어요. 아직 실행하지 않았어요 - 카드의 '한 번 실행' 을 누르면 모두 멈춤·예산을 다시 보고 한 번만 실행해요.";

test("서버 명령의 시스템 안내만 새 두 길로 보여 주고 저장된 이유와 적용 값은 지켜요", () => {
  const stored = `호스트: 연습\n서버 지문: 지문\n정확한 명령: status\n이유(자료): ${oldInstruction}\n\n${oldInstruction} ${rules}`;
  const view = cardText.approvalBodyView("observe-action", stored);
  assert.ok(view.rest.startsWith(`이유(자료): ${oldInstruction}`), "같은 글을 사용자가 쓴 이유에서는 보존한다");
  assert.ok(view.rest.endsWith(`${cardText.OBSERVE_DECISION_TEXT} ${rules}`));
  assert.match(cardText.OBSERVE_DECISION_TEXT, /「승인하고 지금 한 번 실행」.*한 번만 실행해요.*「승인만 해 두기」.*나중에 따로/);
  const applied = { kind: "observe-action", answer: "approve", applyResult: oldApply };
  assert.match(appliedLineText(applied, true), /승인을 적용했어요.*실행 결과/);
  assert.doesNotMatch(appliedLineText(applied, true), /아직 실행하지 않았어요/);
  assert.equal(applied.applyResult, oldApply);
  assert.equal(appliedLineText({ ...applied, kind: "other" }, true), oldApply);
  assert.match(ui("pages/observe.tsx"), /\{OBSERVE_DECISION_TEXT\}/);
});

test("좁은 저장소는 결정과 근거 다음에 접힌 변경 속성을 보여요", () => {
  const s = ui("pages/repo.tsx");
  assert.match(s, /<aside className="contents [^"]*min-\[960px\]:block/);
  assert.match(s, /className="order-1 [^"]*"[^>]*>\s*\{decisionActions\}/);
  const details = s.match(/<details className="order-4[^"]*">[^]*?<\/details>/)?.[0] ?? "";
  assert.match(details, /자세히.*변경 속성/);
  for (const key of ["base", "head", "tree", "효력 자세히"]) assert.ok(details.includes(key), key);
  assert.ok(s.indexOf('title="확인된 것과 못 본 것"') < s.indexOf("<RepoChanges"));
});

test("스킬 개요와 기술 정보는 같은 카드에 남고 해시와 파일 표가 접혀 있어요", () => {
  const s = ui("pages/approvals.tsx");
  const body = s.slice(s.indexOf("function CardBody"), s.indexOf("function ObserveRun"));
  assert.match(body, /a\.kind === "skill-activate"/);
  assert.match(body, /row\[0\] === "제안 해시"/);
  assert.match(body, /<details[^>]*>\s*<summary[^>]*>자세히<\/summary>[^]*?\{technicalRows\}[^]*?\{files\}[^]*?<\/details>/);
  assert.match(body, /whitespace-nowrap/);
});

test("모두 멈춤 풀기는 전체 owner에게만 단추 아래 이유와 함께 보이며 버튼 상태를 바꾸지 않아요", () => {
  const one = ui("components/one-act.tsx");
  assert.match(one, /<Why id=\{reasonId\} why=\{activeReason\} className="text-sm text-foreground" \/>/);
  for (const p of ["pages/repo.tsx", "components/approval-decision.tsx"]) {
    assert.match(ui(p), /role === "owner" && [^\n]*ESTOP_DECISION_REASON/);
  }
  assert.match(one, /하트비트에서 풀기/);
  assert.match(one, /href="#\/heartbeat"/);
});

test("merge 뒤 배포는 원격을 읽는 동안 push가 필요하다고 단정하지 않아요", () => {
  const source = ui("components/deploy.tsx");
  const follow = source.slice(source.indexOf("export function FollowOnDeploy"));
  assert.match(follow, /push\.loading\|\|push\.refreshing\)\?"원격에 올라간 커밋을 확인하고 있어요\."/);
  assert.match(follow, /push\.data\?\.state==="up-to-date"&&push\.data\.sha===commit/);
});

test("merge가 끝난 오른쪽 칸은 긴 배포 카드 끝까지 스크롤할 수 있어요", () => {
  const repo = ui("pages/repo.tsx");
  assert.match(repo, /<aside className="contents [^"]*min-\[960px\]:data-\[merged=false\]:sticky[^"]*" data-merged=\{Boolean\(merged \|\| combined\)\}/);
});
