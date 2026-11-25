#!/usr/bin/env node
// 시범 저장소 만들기 - node bin/make-repo.mjs <폴더> [이름=shop-api]
// 의존성 없는 작은 Node 프로젝트(검사 규칙 .orbit/policy.json 포함) + 같은 자리 옆에 bare 원격(<폴더>.git, origin)을 만든다.
// 커밋 시각을 고정해 어느 회차든 같은 뿌리 커밋이 나온다.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { workFile } from "./lib.mjs";

if (!process.argv[2]) { console.error("사용법: make-repo.mjs <폴더> [이름]"); process.exit(2); }
const dir = workFile(process.argv[2]);
const name = process.argv[3] ?? basename(dir);
if (existsSync(dir + "/.git")) { console.log("이미 있다: " + dir); process.exit(0); }
mkdirSync(dir + "/src", { recursive: true });
mkdirSync(dir + "/test", { recursive: true });
mkdirSync(dir + "/.orbit", { recursive: true });
const w = (p, s) => writeFileSync(workFile(dir + "/" + p), s.replace(/\r\n/g, "\n"));
w("package.json", JSON.stringify({ name, version: "1.0.0", private: true, description: "측정용 시범 쇼핑 API", scripts: { test: "node --test --test-reporter=tap" } }, null, 2) + "\n");
w(".gitignore", "node_modules/\n");
w(".gitattributes", "* text=auto eol=lf\n");
w("README.md", `# ${name}\n\n작은 쇼핑 API 예제입니다. 장바구니 합계와 쿠폰을 계산합니다.\n\n- 시험: \`npm test\`\n- 검사 규칙: \`.orbit/policy.json\`\n`);
w(".orbit/policy.json", JSON.stringify({ schemaVersion: 0, commands: [{ name: "test", run: "node --test --test-reporter=tap", report: "tap" }], minRun: 3, maxSkipped: 0, timeoutSec: 300 }, null, 2) + "\n");
w("src/cart.js", `"use strict";
// 장바구니 합계 — 품목 합계에서 쿠폰을 빼고 돌려준다.
const COUPONS = { WELCOME10: { type: "percent", value: 10 }, MINUS3000: { type: "amount", value: 3000 } };

function subtotal(items) {
  return items.reduce((sum, it) => sum + it.price * it.qty, 0);
}

function discount(amount, code) {
  const c = COUPONS[code];
  if (!c) return 0;
  return c.type === "percent" ? Math.floor((amount * c.value) / 100) : Math.min(amount, c.value);
}

function total(items, code) {
  const sub = subtotal(items);
  return sub - discount(sub, code);
}

module.exports = { subtotal, discount, total };
`);
w("test/cart.test.js", `"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { subtotal, discount, total } = require("../src/cart.js");

test("품목 합계", () => {
  assert.equal(subtotal([{ price: 12000, qty: 2 }, { price: 5000, qty: 1 }]), 29000);
});

test("비율 쿠폰은 내림한다", () => {
  assert.equal(discount(29990, "WELCOME10"), 2999);
});

test("금액 쿠폰은 합계를 넘지 않는다", () => {
  assert.equal(discount(2000, "MINUS3000"), 2000);
});

test("모르는 쿠폰은 할인 없음", () => {
  assert.equal(total([{ price: 10000, qty: 1 }], "NOPE"), 10000);
});
`);
const env = { ...process.env, GIT_AUTHOR_DATE: "2026-11-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-11-01T00:00:00Z" };
const git = (...a) => execFileSync("git", ["-C", dir, ...a], { env, encoding: "utf8" });
execFileSync("git", ["init", "-q", "-b", "main", dir], { env });
git("config", "user.name", "bench");
git("config", "user.email", "bench@example.invalid");
git("config", "core.autocrlf", "false");
git("add", "-A");
git("commit", "-q", "-m", "chore: 시범 쇼핑 API 첫 커밋");
const bare = workFile(dir + ".git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare], { env });
git("remote", "add", "origin", bare);
git("push", "-q", "-u", "origin", "main");
console.log(`REPO ${dir} root ${git("rev-parse", "--short", "HEAD").trim()} origin ${bare}`);
