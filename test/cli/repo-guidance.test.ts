import assert from "node:assert/strict";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { repoRefusalText } from "../../src/cli/common.ts";
import { cleanupAll, initRepo, tmp } from "../runner/helpers.ts";

after(cleanupAll);

test("저장소 거절은 검사·리뷰·카드에서 같은 코드 표지와 실행할 다음 명령을 보여요", async () => {
  const home = tmp(); const plain = tmp(); const repo = initRepo({ "README.md": "fixture" }).dir;
  for (const [cwd, expected] of [[plain, "NOT_A_REPO"], [repo, "NOT_APPROVED"]] as const) {
    for (const args of [["check", "run"], ["check", "status"], ["review", "run"], ["card", "issue"]]) {
      let out = ""; let err = "";
      const code = await main(args, { out: (s) => { out += s; }, err: (s) => { err += s; }, cwd, env: { ...process.env, ORBIT_HOME: home } });
      assert.equal(code, 2, args.join(" ")); assert.equal(out, "");
      const lines = err.trimEnd().split("\n");
      assert.ok(lines[0]!.endsWith(`(${expected})`), err);
      assert.equal(err.split(expected).length - 1, 1);
      assert.match(lines.at(-1)!, /orbit repo add/);
      if (expected === "NOT_A_REPO") assert.match(lines.at(-1)!, /--repo <경로>/);
      assert.doesNotMatch(err, /거절됨\(/);
    }
  }
});

test("승인 안내의 경로는 셸에서 한 인자로 읽히며 다른 오류는 그대로예요", () => {
  const path = "/repo with space/'literal-$(value)`";
  const text = repoRefusalText("거절됨(NOT_APPROVED): 저장소 승인이 철회됐다", path);
  assert.match(text, /저장소 승인이 철회됐어요/);
  assert.ok(text.endsWith(process.platform === "win32" ? "다음: 이 저장소를 믿고 실행하려면 PowerShell에서 orbit repo add '/repo with space/''literal-$(value)`'" : "다음: 이 저장소를 믿고 실행하려면 orbit repo add '/repo with space/'\\''literal-$(value)`'"));
  assert.equal(repoRefusalText("거절됨(NOT_INTERACTIVE): 사람이 직접 답해 주세요", path), "거절됨(NOT_INTERACTIVE): 사람이 직접 답해 주세요");
});
