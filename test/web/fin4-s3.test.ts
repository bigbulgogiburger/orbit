import assert from "node:assert/strict";
import test from "node:test";
import { ESTOP_CARD_NOTE } from "../../src/delegate/start-card.ts";
import { approvalBodyView, applyResultText } from "../../ui/src/lib/card-text.ts";

test("FIN4 S3 2: 착수 카드의 저장소 필드와 서버 안내만 바꿔 보여요", () => {
  const repository = "시험 · 기본 브랜치 보존 · 기본 브랜치 main 의 커밋 abcdef012345 에서 시작";
  const stale = "카드를 낸 뒤 이슈·담당·모델 프로필·기본 브랜치가 바뀌면 이 카드는 낡아 적용되지 않아요.";
  const body = ["이슈: 확인", "담당 에이전트: Orbit", `저장소: ${repository}`, "출처: 직접", ESTOP_CARD_NOTE, "",
    "위임 안내", "작업 폴더 안내", "검사 안내", ESTOP_CARD_NOTE, stale].join("\n");
  const view = approvalBodyView("delegate-start", body);
  // ORB-436: 아래 줄('기본 branch가')과 같은 띄어쓰기 - 조사를 붙여 써요
  assert.deepEqual(view.rows.at(-1), ["저장소", "시험 · 기본 브랜치 보존 · 기본 branch main의 커밋 abcdef012345에서 시작"]);
  assert.ok(view.rest.includes(`\n${ESTOP_CARD_NOTE}\n\n`), "같은 글을 쓴 요청자 메모는 보존해요");
  assert.match(view.rest, /이미 돌고 있으면 검사 전에 멈춰요\./);
  assert.match(view.rest, /기본 branch가 바뀌면 이 카드는 낡아 적용되지 않아요\./);
});

function deployView(evidence: string, transport = "HTTPS") {
  const reason = "배포를 요청해요.\n보낼 파라미터 전문(비밀 없음): 이유에 쓴 원문";
  const body = `프로젝트: 예시\n대상: 시험\n연결 방식: ${transport}\n고정 커밋: abc\n고정 tree: def\n\n보낼 파라미터 전문(비밀 없음):\nNOTE = "시험"\n\n이유(자료): ${reason}\n증거와 미확인 항목(미검증 자료): ${evidence}\n\n기한 20분 · 적용된 카드로 한 번만 요청해요. 머지 승인과 배포 승인은 별개예요.\nconfig.xml 밖의 스크립트·의존성 내용은 확인하지 못해요. Jenkins·클라우드 과금은 Orbit 원장 밖이에요.`;
  return approvalBodyView("deploy", body, { reason, evidence });
}

test("FIN4 S3 3: 예전 배포 카드의 자료는 전부 미확인이며 요청자의 구분 줄도 보존해요", () => {
  for (const evidence of ["검사 통과했고 리뷰도 봤어요.", "검사·리뷰·머지 증거 미제공",
    "같은 tree 의 Orbit 기록(자료만, 승인 효력 없음):\n직접 쓴 내용\n추가 자료: 요청자가 넣은 줄"]) {
    const { rest } = deployView(evidence);
    assert.doesNotMatch(rest, /참고 기록/);
    assert.ok(rest.includes(`추가 자료(확인하지 않았어요): ${evidence}`));
  }
});

test("FIN4 S3 7: SSH 터널 배포 카드 표에 마법사와 같은 연결 이름이 보여요", () => {
  assert.deepEqual(deployView("요청자 자료", "SSH 터널(등록 SSH 소스)").rows[2], ["연결 방식", "붙인 서버를 거쳐서 (SSH 터널)"]);
});

test("FIN4 S3 8: 새 배포 카드에 기록이 없으면 같은 말끝을 쓰고 요청자 자료의 원문은 보존해요", () => {
  const records = ["같은 tree 의 Orbit 기록(자료만, 승인 효력 없음):", "검사 기록 없음", "AI 리뷰 기록 없음", "적용된 머지 결정 기록 없음"].join("\n");
  const { rest } = deployView(`${records}\n추가 자료: 없음`);
  assert.match(rest, /참고 기록\n같은 변경 내용의 Orbit 기록이에요\. 승인 효력은 없어요\./);
  for (const line of ["검사 기록이 없어요.", "AI 리뷰 기록이 없어요.", "적용된 merge 결정 기록이 없어요.", "추가 자료가 없어요."]) {
    assert.ok(rest.split("\n").includes(line), line);
  }
  const extra = "검사 기록 없음\n---\n시각: 2026-11-25T00:00:00Z\n`명령 예시`";
  assert.ok(deployView(`${records}\n추가 자료: ${extra}`).rest.includes(extra));
  const unavailable = deployView("Orbit 기록을 읽지 못했어요(미확인 자료, 승인 효력 없음).\n추가 자료: 직접 쓴 자료").rest;
  assert.match(unavailable, /참고 기록\nOrbit 기록을 읽지 못했어요/);
  assert.match(unavailable, /추가 자료\(확인하지 않았어요\): 직접 쓴 자료/);
});

test("FIN4 S3 6: 지난 카드의 적용 결과도 새 허용 문구로 보여요", () => {
  for (const [old, shown] of [["무인 로컬 실행을 켰어요", "이 PC 무인 실행을 허용했어요"],
    ["무인 로컬 실행을 껐어요", "이 PC 무인 실행 허용을 껐어요"]] as const) {
    assert.equal(applyResultText("unattended-local", old), shown);
    assert.equal(applyResultText("unattended-local", shown), shown);
    assert.equal(applyResultText("observe-action", old), old);
  }
});
