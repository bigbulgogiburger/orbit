import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { git, remoteUrl, resolveCommit, tryGit } from "../../src/runner/git.ts";
import { cleanupAll, initRepo, policyText, tapScript } from "./helpers.ts";

after(cleanupAll);

const repo = (): { dir: string; head: string } => initRepo({ ".orbit/policy.json": policyText(), "tap.mjs": tapScript({ pass: 1 }) });

test("git 환경: 부모의 비밀 환경변수는 git 이 부르는 프로그램에 전달되지 않는다", () => {
  const { dir } = repo();
  process.env.MY_PASSWORD_X = "parent-secret-value";
  try {
    const r = tryGit(dir, ["probe"], { configs: ['alias.probe=!echo "${MY_PASSWORD_X:-none}"'] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "none", "git 이 부모 비밀 환경을 그대로 받았다");
  } finally {
    delete process.env.MY_PASSWORD_X;
  }
});

test("git 환경: 저장소 설정이 fsmonitor 프로그램을 가리켜도 늘 꺼진다", () => {
  const { dir } = repo();
  git(dir, ["config", "core.fsmonitor", "node -e 0"]);
  assert.match(readFileSync(join(dir, ".git", "config"), "utf8"), /fsmonitor = node -e 0/, "저장소 설정에 심겨 있어야 이 시험이 의미가 있다");
  assert.equal(tryGit(dir, ["config", "--get", "core.fsmonitor"]).stdout.trim(), "false");
});

test("reject: 옵션처럼 보이는 리비전·없는 리비전은 커밋으로 풀리지 않는다", () => {
  const { dir, head } = repo();
  assert.equal(resolveCommit(dir, "--all"), null);
  assert.equal(resolveCommit(dir, ""), null);
  assert.equal(resolveCommit(dir, "no-such-ref"), null);
  assert.equal(resolveCommit(dir, "HEAD"), head);
});

test("원격 주소의 자격 정보(user:token@)는 지워서 읽는다", () => {
  const { dir } = repo();
  assert.equal(remoteUrl(dir), null);
  git(dir, ["remote", "add", "origin", "https://fake-user:fake-token@example.invalid/org/repo.git"]);
  assert.equal(remoteUrl(dir), "https://example.invalid/org/repo.git");
  git(dir, ["remote", "set-url", "origin", "git@example.invalid:org/repo.git"]);
  assert.equal(remoteUrl(dir), "git@example.invalid:org/repo.git");
});
