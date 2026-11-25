// orbit sm - 터미널에서 고객사·SLA·요청·공수·확정 카드·보고서. 종료 코드 0 끝남 · 2 규칙상 거절(입력·없음) · 64 사용법.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);

function cli(home: string) {
  return async (...args: string[]): Promise<{ code: number; out: string; err: string; json: () => Record<string, unknown> }> => {
    let out = "";
    let err = "";
    const code = await main(args, { out: (s) => void (out += s), err: (s) => void (err += s), cwd: home, env: { ORBIT_HOME: home }, interactive: false });
    return { code, out, err, json: () => JSON.parse(out) as Record<string, unknown> };
  };
}

test("orbit sm: 정책·고객사·잇기·요청(기한)·공수(미확정)·확정 카드·보고서 파일까지 한 바퀴", async () => {
  const home = tmp("orbit-sm-cli-");
  const run = cli(home);
  const p = (await run("project", "add", "운영-CLI", "--mode", "sm", "--json")).json().project as { id: string };
  assert.equal((await run("person", "add", "김가상", "--json")).code, 0);
  const pol = await run("sm", "sla", "add", "기본", "--p1", "15/120", "--json");
  assert.equal(pol.code, 0, pol.err);
  const policy = pol.json().policy as { id: string; targets: { P1: { respondMin: number } } };
  assert.equal(policy.targets.P1.respondMin, 15);
  const cus = (await run("sm", "customer", "add", "가상고객-CLI", "--sla", policy.id, "--json")).json().customer as { id: string };
  assert.equal((await run("sm", "link", p.id, "--customer", cus.id)).code, 0);
  const req = await run("sm", "request", "로그인 장애", "--project", p.id, "--kind", "incident", "--priority", "P1", "--reporter", "고객 담당", "--json");
  assert.equal(req.code, 0, req.err);
  const item = req.json().item as { id: string; slaRespondBy: string };
  const received = (req.json().request as { receivedAt: string }).receivedAt;
  assert.equal(Date.parse(item.slaRespondBy) - Date.parse(received), 15 * 60_000, "P1 응답 15분(받은 시각부터)");
  const open = await run("sm", "requests");
  assert.match(open.out, /로그인 장애/);
  assert.equal((await run("sm", "respond", item.id)).code, 0);
  assert.match((await run("sm", "respond", item.id)).out, /이미 응답했다/);
  const t = await run("sm", "time", "add", "90", "--project", p.id, "--by", "김가상", "--date", "2026-10-05");
  assert.equal(t.code, 0, t.err);
  assert.match(t.out, /미확정/);
  const card = await run("sm", "time", "confirm", "--project", p.id, "--month", "2026-10", "--json");
  assert.equal(card.code, 0, card.err);
  assert.equal((card.json().approval as { kind: string }).kind, "time-confirm");
  const list = await run("sm", "time", "list", "--project", p.id, "--month", "2026-10");
  assert.match(list.out, /확정 0분 .* 미확정\(추정\) 1시간 30분 1건/, "카드를 냈어도 적용 전에는 미확정");
  const file = join(home, "report.md");
  const rep = await run("sm", "report", "--customer", cus.id, "--month", "2026-10", "--format", "md", "--out", file);
  assert.equal(rep.code, 0, rep.err);
  assert.ok(existsSync(file));
  const md = readFileSync(file, "utf8");
  assert.match(md, /# 월간 운영 보고서 - 가상고객-CLI 2026-10/);
  assert.match(md, /\| 미확정\(추정\) \| 1시간 30분 \| 1 \|/);
  assert.match(md, /미확정 시간은 추정이라 합계에 넣지 않았어요\./);
  const html = await run("sm", "report", "--customer", cus.id, "--month", "2026-10", "--format", "html");
  assert.match(html.out, /^<!doctype html>/);
});

test("reject: orbit sm 의 틀린 입력은 종료 2, 모르는 명령·빠진 옵션은 64 - 아무것도 만들지 않는다", async () => {
  const home = tmp("orbit-sm-cli-");
  const run = cli(home);
  const p = (await run("project", "add", "운영-거절", "--json")).json().project as { id: string };
  await run("person", "add", "김가상");
  assert.equal((await run("sm", "request", "x", "--project", p.id, "--kind", "task")).code, 2, "task 는 SM 요청 종류가 아니다");
  assert.equal((await run("sm", "time", "add", "-5", "--project", p.id, "--by", "김가상")).code, 2, "음수 공수");
  assert.equal((await run("sm", "time", "add", "1441", "--project", p.id, "--by", "김가상")).code, 2, "24시간 넘음");
  assert.equal((await run("sm", "time", "add", "30", "--project", p.id, "--by", "없는사람")).code, 2, "없는 사람");
  assert.equal((await run("sm", "time", "confirm", "--project", p.id, "--month", "2026-10")).code, 1, "확정할 공수 없음(규칙상 못 함)");
  assert.equal((await run("sm", "nope")).code, 64);
  assert.equal((await run("sm", "request", "x", "--project", p.id)).code, 64, "--kind 없음");
  assert.equal((await run("sm", "sla", "add", "틀림", "--p1", "30")).code, 64, "응답/해결 꼴이 아님");
  const listed = await run("sm", "requests", "--all", "--json");
  assert.deepEqual(listed.json().requests, []);
  assert.deepEqual((await run("sm", "time", "list", "--month", "2026-10", "--json")).json().entries, []);
});
