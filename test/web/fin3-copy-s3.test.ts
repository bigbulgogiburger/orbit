import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CHECK_CONDITION_NOTE } from "../../src/delegate/start-card.ts";
import { applyApproval, approvalViewHash, getApproval, issueApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { approvalBodyView, approvalExpiryText, endedCardView } from "../../ui/src/lib/card-text.ts";
import { deployErrorText, transportText } from "../../ui/src/lib/deploy-text.ts";
import { approvalDecisionWhy } from "../../ui/src/lib/one-act-card.ts";
import { cardBadge } from "../../ui/src/lib/skills.ts";
import type { Approval } from "../../ui/src/lib/types.ts";
import { bannedHits } from "../helpers/voice.ts";
import { memApp } from "./helpers.ts";

const ui = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");
const conditions = `후보 검사: ${CHECK_CONDITION_NOTE}`;
const unattended = [
  "켜면 담당 에이전트가 사람 없이 이 PC 에서 저장소의 검사 명령을 돌리고 모델에게 일을 위임해요.",
  "로그와 코드가 모델 제공자에게 갈 수 있어요.",
  "검사 명령은 저장소 코드(head)를 내 권한으로 실행해요 - worktree 는 보안 샌드박스가 아니에요.",
  "격리 실행 환경(docker)을 붙이면 이 허용 없이도 자동 검사는 돼요. 무인 위임·진단은 모델의 실행 환경도 격리여야 열려요. ssh 는 모델만 원격이고 검사는 이 PC 라 격리가 아니에요.",
].join("\n");

test("착수와 이 PC 무인 실행 카드에서 실제 검사 조건과 계정 권한을 말해요", () => {
  const body = ["이슈: 테스트", "담당 에이전트: 구현", "저장소: 저장소", "출처: Orbit", conditions, "",
    "시작하면 모델이 worktree에서 파일을 고치고, Orbit 이 후보를 커밋해 검사·리뷰·결정 카드를 만들어요. 머지는 하지 않아요.",
    "worktree 는 보안 샌드박스가 아니에요 - 모델은 내 OS 계정 권한으로 돌아요.", conditions, "모두 멈춤 안내", "카드가 낡는 이유"].join("\n");
  const started = approvalBodyView("delegate-start", body).rest;
  assert.match(started, /docker 실행 환경이 있으면 그 안에서 검사해요\./);
  assert.match(started, /이 PC 무인 실행을 허용했으면 이 PC에서 검사해요\./);
  assert.match(started, /둘 다 없으면 검사하지 않고 보류한 뒤 알려요\./);
  assert.match(started, /merge는 하지 않아요\./);
  assert.ok(started.includes(`\n${conditions}\n\n`), "운영 안내와 같은 글을 사람이 쓴 메모는 지키기");
  const allowed = approvalBodyView("unattended-local", unattended).rest;
  assert.match(allowed, /docker 실행 환경이 있으면 이 허용 없이도 자동 검사를 해요\./);
  assert.match(allowed, /이 허용 없이 자동 위임이나 진단을 하려면 모델도 docker에서 돌아야 해요\./);
  assert.match(allowed, /프로젝트에 SSH 실행 환경을 붙여도 검사는 이 PC에서 해요\./);
  assert.match(allowed, /검사는 저장소 코드를 내 계정 권한으로 실행해요\./);
  assert.match(allowed, /작업 폴더\(worktree\)는 보안 샌드박스가 아니에요\./);
});

test("표시용 본문으로 만든 확인값은 거절되고 기존에 본 본문은 접수·적용할 수 있어요", () => {
  const app = memApp();
  const p = createProject(app, { name: "시험 프로젝트" }, "test");
  const owner = addPerson(app, { name: "테스트 사용자" }, "test");
  const card = issueApproval(app, { kind: "unattended-local", projectId: p.id, subjectKey: `${p.id}:on`, title: "이 PC 무인 실행 허용", body: unattended,
    payload: { projectId: p.id, allow: true, unattendedRev: p.unattendedRev }, createdBy: "test" });
  const view = approvalBodyView(card.kind, card.body);
  const displayedHash = approvalViewHash({ ...card, body: view.rest });
  const answer = { id: card.id, answer: "approve", personId: owner.id, channel: "web", identityVerified: true } as const;
  assert.throws(() => receiveApproval(app, { ...answer, seenViewHash: displayedHash }), /본 화면이 발급 화면과 달라요/);
  assert.equal(getApproval(app, card.id).status, "open");
  const received = receiveApproval(app, { ...answer, seenViewHash: card.viewHash });
  assert.equal(received.status, "answered");
  assert.equal(getApproval(app, card.id).body, unattended);
  assert.equal(applyApproval(app, card.id, "test").status, "applied");
  assert.equal(getApproval(app, card.id).viewHash, card.viewHash);
  assert.deepEqual(approvalBodyView(card.kind, getApproval(app, card.id).body), view);
});

test("예산 카드의 추가 확인, 공수의 본인 제외, 스킬의 만료 조건을 그대로 말해요", () => {
  for (const [tail, expected] of [["", "사용량을 다 셌는지"], [" · 가격 모르는 사용량이 없는지", "모든 사용량의 요금을 아는지도 확인해요"],
    [" · 사용량을 모르는 run 이 없는지", "모든 실행의 토큰 사용량을 아는지도 확인해요"]]) {
    const budget = `지금 사용 2회 / 한도 2회 - 새 위임이 멈춰 있어요.\n'한도 올리고 재개'를 적용하면 이 예산의 한도를 올리고(새 한도: 5회) 이 예산의 멈춤만 풀어요. 모두 멈춤·다른 예산의 멈춤은 그대로예요.\n적용 직전에 다시 봐요: 정책이 그 사이 바뀌지 않았는지 · 새 한도가 지금 사용량보다 큰지 · 정산 안 된 run 이 없는지${tail}. 하나라도 아니면 카드는 만료돼요.`;
    const view = approvalBodyView("budget-raise", budget);
    assert.deepEqual(view.rows, [["지금 사용", "2회"], ["한도", "2회"], ["새 한도", "5회"]]);
    assert.ok(view.rest.includes(expected ?? ""));
    assert.match(view.rest, /새 한도가 지금 사용량보다 큰지/);
    assert.match(view.rest, /하나라도 맞지 않으면 카드는 만료돼요\./);
  }
  const time = ["테스트 공수", "확정하면 이 기록들은 고칠 수 없고, 바로잡을 일은 정정 기록으로 새로 써요. 월 합계·M/M·보고서는 확정한 기록만 세요.",
    "자기 공수는 자기가 확정하지 않아요 - 승인해도 답한 사람의 기록은 남겨 두고, 다른 승인자가 다음 카드로 확정해요.", "", "작성자 행"].join("\n");
  const timeView = approvalBodyView("time-confirm", time).rest;
  assert.match(timeView, /월 합계, 인월\(M\/M\), 보고서에는 확정한 기록만 들어가요\./);
  assert.match(timeView, /내 공수는 내가 확정할 수 없어요\. 승인하면 다른 사람의 기록만 확정돼요\./);
  assert.ok(timeView.endsWith("\n\n작성자 행"));
  const first = "처음 만드는 스킬이에요(적용할 때 그 사이 같은 이름이 켜졌으면 만료).";
  const skill = `설명: 첫 제안\n범위: 전체\n${first}\n출처: run run-1234 의 요약(모델이 쓴 글 - 자료일 뿐)\n근거 run 1개: run-1234\n제안 해시: sha256:${"a".repeat(64)}\n\n── 파일 목록 ──\nSKILL.md | 110B | aabbccddeeff\n\n── SKILL.md 미리보기 ──\n${first}`;
  const skillView = approvalBodyView("skill-activate", skill);
  assert.match(skillView.rest, /적용 전에 같은 이름의 스킬이 켜지면 이 카드는 만료돼요\./);
  assert.match(skillView.rest, /근거가 된 실행 1개: run-1234/);
  assert.deepEqual(skillView.rows.find(([key]) => key === "출처"), ["출처", "실행 run-1234의 요약이에요. 모델이 쓴 참고 자료예요."]);
  assert.ok(skillView.rest.endsWith(first), "스킬 미리보기 원문");
  assert.deepEqual(skillView.files, [["SKILL.md", "110B", "aabbccddeeff", ""]]);
  assert.match(endedCardView({ kind: "budget-raise", status: "expired", expiredReason: "정산 안 된 run 이 있어요", projectId: null })?.text ?? "", /사용량을 아직 못 센 실행/);
  const applyError = "적용 직전 확인에 걸려 카드를 만료했어요(효력 없음): 정산 안 된 run 이 있어요";
  assert.equal(approvalExpiryText("budget-raise", applyError), "카드가 만료돼 적용할 수 없어요. 사용량을 아직 못 센 실행이 있어요.");
  assert.equal(approvalExpiryText("other", applyError), applyError);
});

test("배포는 Orbit 기록과 확인하지 않은 추가 자료를 가르고 매개변수·이유 원문을 보존해요", () => {
  const reason = "설치 요청\n증거와 미확인 항목(미검증 자료): 사용자가 넣은 이유";
  const extra = "보낼 파라미터 전문(비밀 없음):\nJenkins·클라우드 과금은 Orbit 원장 밖이에요.";
  const evidence = `같은 tree 의 Orbit 기록(자료만, 승인 효력 없음):\n검사 기록 없음\nAI 리뷰 기록 없음\n적용된 머지 결정 기록 없음\n추가 자료: ${extra}`;
  const body = `프로젝트: p\n대상: t\n연결 방식: HTTPS\n고정 커밋: abc\n고정 tree: def\n\n보낼 파라미터 전문(비밀 없음):\nNAME = "기존 값"\n\n이유(자료): ${reason}\n증거와 미확인 항목(미검증 자료): ${evidence}\n\n기한 20분 · 적용된 카드로 한 번만 요청해요. 머지 승인과 배포 승인은 별개예요.\nconfig.xml 밖의 스크립트·의존성 내용은 확인하지 못해요. Jenkins·클라우드 과금은 Orbit 원장 밖이에요.`;
  const view = approvalBodyView("deploy", body, { reason, evidence });
  assert.deepEqual(view.rows.slice(-2), [["고정 커밋", "abc"], ["고정한 변경 내용", "def"]]);
  assert.match(view.rest, /Jenkins에 보낼 매개변수\(비밀 없음\):\nNAME = "기존 값"/);
  assert.match(view.rest, /같은 변경 내용의 Orbit 기록이에요\. 승인 효력은 없어요\./);
  assert.match(view.rest, /적용된 merge 결정 기록이 없어요\./);
  assert.ok(view.rest.includes(reason));
  assert.ok(view.rest.includes(extra));
  assert.match(view.rest, /merge 승인과 배포 승인은 별개예요\./);
  assert.match(view.rest, /Jenkins와 클라우드 요금은 Orbit 예산에 잡히지 않아요\.$/);
});

test("기한이 남은 끝난 착수 카드에 기한이 지났다고 말하지 않아요", () => {
  const expiry = "카드를 낸 뒤 이슈가 바뀌었어요";
  const card = { status: "expired", kind: "delegate-start", expiredReason: expiry, expiresAt: "2030-01-01T00:00:00Z" } as Approval;
  assert.equal(approvalDecisionWhy(card, "approve", { now: 0 }), expiry);
  assert.match(approvalDecisionWhy({ ...card, expiredReason: "deadline" }, "approve", { now: 0 }) ?? "", /기한이 지나/);
});

test("승인 카드와 배포 설정에서 기한·번호·실행·대상 정보가 읽혀요", () => {
  const approvals = ui("pages/approvals.tsx");
  assert.match(approvals, /<When iso=\{a\.expiresAt\} prefix="기한 "/);
  assert.match(approvals, /a\.appliedAt \? <When iso=\{a\.appliedAt\} prefix="적용 "/);
  assert.match(approvals, /문의할 때 쓰는 번호/);
  assert.match(approvals, /근거가 된 실행 \{ids.length\}개/);
  assert.deepEqual(cardBadge({ status: "applied", answer: "reject" }), { sym: "⊖", text: "거절했어요", tone: "warn" });
  const deploy = ui("components/deploy.tsx");
  assert.match(deploy, /보낼 매개변수 규칙\(JSON\)/);
  assert.match(deploy, /<NativeSelectOption value="ssh-tunnel">\{SSH_TUNNEL_LABEL\}<\/NativeSelectOption>/); // ORB-510 R13: 공용 NativeSelect
  assert.equal(transportText({ kind: "ssh-tunnel" }, new Map()), "붙인 서버를 거쳐서 (SSH 터널)");
  assert.match(deployErrorText("FIXED_PARAMETER_CHANGED"), /고정한 매개변수/);
  assert.match(deployErrorText("SECRET_IN_CARD: 허용 파라미터 규칙에 토큰이 들어 있어요 - 규칙에서 빼 주세요"), /매개변수 규칙에 토큰이 들어 있어요/);
  assert.match(deploy, /연결 주소/);
});

test("S3 카드와 배포 설정 글에 걷어낸 말이 다시 나오면 잡아요", () => {
  const files = ["lib/card-text.ts", "pages/approvals.tsx", "components/deploy.tsx", "lib/deploy-text.ts", "lib/one-act-card.ts", "lib/skills.ts"];
  const withdrawn = /근거 run|고정 tree|카드 묶음 번호|본 화면 지문|번호와 지문|정산 안 된 run|파라미터|등록 SSH 소스의 터널|적용됨 · 거절|무인 로컬 실행 허용/g;
  const hits = (path: string, source: string) => bannedHits(path, source.replace(withdrawn, "비상 정지"));
  assert.deepEqual(files.flatMap(path => hits(path, ui(path))), []);
  assert.equal(hits("pages/approvals.tsx", 'const label = "근거 run 1개";').length, 1);
  assert.equal(hits("lib/card-text.ts", '  "정산 안 된 run 이 있어요": "사용량을 아직 못 센 실행이 있어요.",').length, 0);
});
