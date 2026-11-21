import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { approvalBodyView } from "../../ui/src/lib/card-text.ts";

test("ORB-378 알려진 본문만 읽고 공백과 해시, 모르는 옛 글은 그대로 둔다", () => {
  const body = "이슈: 제목  \n담당 에이전트: 빌더 · 모델: test\n저장소: repo\n출처: Orbit\n\n주의";
  const actual = approvalBodyView("delegate-start", body);
  assert.deepEqual(actual.rows, [["이슈", "제목  "], ["담당 에이전트", "빌더 · 모델: test"], ["저장소", "repo"], ["출처", "Orbit"]]);
  assert.equal(actual.rest, "\n주의");
  for (const kind of ["delegate-start", "observe-action", "observe-template", "skill-activate", "budget-raise", "unattended-local"]) {
    assert.deepEqual(approvalBodyView(kind, "옛 본문\n  내용"), { rows: [], rest: "옛 본문\n  내용" });
  }
});

test("ORB-378 예산 수치, 스킬 파일과 모니터링 명령은 저장된 값 그대로만 표시한다", () => {
  const budget = "지금 사용 2.5분 / 한도 2분 - 새 위임이 멈춰 있어요.\n'한도 올리고 재개'를 적용하면 이 예산의 한도를 올리고(새 한도: 5분) 이 예산의 멈춤만 풀어요.";
  assert.deepEqual(approvalBodyView("budget-raise", budget), {
    rows: [["지금 사용", "2.5분"], ["한도", "2분"], ["새 한도", "5분"]], rest: budget,
  });
  const hash = `sha256:${"a".repeat(64)}`;
  const skill = `설명: 자료\n범위: 전체(모든 프로젝트)\n출처: 사람이 직접 씀\n제안 해시: ${hash}\n\n── 모든 파일 · 경로 | 바이트 | sha256 앞 12자 ──\nSKILL.md | 110B | aabbccddeeff\nscripts/file.sh | 52B | bbaaccddeeff | 실행 코드\n\n── SKILL.md 미리보기 ──\n그대로`;
  const parsed = approvalBodyView("skill-activate", skill);
  assert.deepEqual(parsed.files, [["SKILL.md", "110B", "aabbccddeeff", ""], ["scripts/file.sh", "52B", "bbaaccddeeff", "실행 코드"]]);
  assert.deepEqual(parsed.rows.at(-1), ["제안 해시", hash]);
  assert.ok(parsed.rest.endsWith("── SKILL.md 미리보기 ──\n그대로"));
  const command = "호스트: 시험\n서버 지문: sha256:예시\n정확한 명령: echo '  원문  '\n이유(자료): 확인\n\n한 번만 실행해요.";
  assert.deepEqual(approvalBodyView("observe-action", command).rows[2], ["정확한 명령", "echo '  원문  '"]);
});
test("ORB-378 지난 배포 결과는 적용한 승인에서만 따로 읽어 표시한다", () => {
  const s = readFileSync(new URL("../../ui/src/pages/approvals.tsx", import.meta.url), "utf8");
  assert.ok(/a.kind === "deploy" && a.status === "applied" && a.answer === "approve" && <DeployResultBadge/.test(s));
});

test("FX 3: 여러 줄 값은 이름부터 마지막 줄까지 원문에 함께 남는다", () => {
  const reason = "이유(자료): 연결을 확인해 주세요.  \n\n  정비 시간이 지난 뒤에만 검토해 주세요.";
  const body = `호스트: 시험\n서버 지문: sha256:예시\n정확한 명령: echo ok\n${reason}\n\n한 번만 실행해요.`;
  const view = approvalBodyView("observe-action", body);
  assert.equal(view.rows.some(([label]) => label === "이유(자료)"), false);
  assert.equal(view.rest, `${reason}\n\n한 번만 실행해요.`);
  assert.deepEqual(view.rows[2], ["정확한 명령", "echo ok"]);

  const delegate = "이슈: 첫 줄\n  이슈 제목의 둘째 줄\n담당 에이전트: 빌더\n저장소: repo\n출처: Orbit\n\n주의";
  assert.deepEqual(approvalBodyView("delegate-start", delegate), { rows: [], rest: delegate });
  const deploy = "프로젝트: 프로젝트\n대상: 테스트\n연결 방식: HTTPS\n고정 커밋: abc\n고정 tree: def\n  값의 둘째 줄";
  assert.deepEqual(approvalBodyView("deploy", deploy), { rows: [], rest: deploy });
  const hash = `sha256:${"a".repeat(64)}`;
  const skill = `설명: 첫 줄\n  설명의 둘째 줄\n범위: 전체\n출처: 사람이 직접 씀\n제안 해시: ${hash}\n\n── 모든 파일 · 경로 | 바이트 | sha256 앞 12자 ──\nSKILL.md | 110B | aabbccddeeff\n\n── SKILL.md 미리보기 ──\n그대로`;
  assert.deepEqual(approvalBodyView("skill-activate", skill), { rows: [], rest: skill });
  const template = "실행 파일: 첫 줄\n  실행 파일의 둘째 줄\n\n인자(한 줄이 인자 하나):\n1. test\n\n고정 해시: abc\n\n정적 검사(거르기):\n- 확인";
  assert.deepEqual(approvalBodyView("observe-template", template), { rows: [], rest: template });
});

test("ORB-385 종류 이름과 뒤의 번호 칩이 같은 flex 항목에 있다", () => {
  const s = readFileSync(new URL("../../ui/src/pages/approvals.tsx", import.meta.url), "utf8");
  assert.ok(/shown\[i \+ 1\]\?\.id/.test(s));
  assert.ok(/inline-flex min-w-0 max-w-full items-center[^\n]*[\s\S]{0,800}<IdChip id=\{pairedId\}/.test(s));
});
