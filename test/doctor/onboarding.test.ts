import assert from "node:assert/strict";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { doctorText, type DoctorReport } from "../../src/cli/doctor.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);

function report(): DoctorReport {
  return { version: "test", telemetry: "none", egress: [], items: [
    { section: "설정", name: "쓰기", level: "ok", detail: "설정 폴더에 쓸 수 있다" },
    { section: "설정", name: "데몬", level: "info", detail: "떠 있지 않다 - orbit up 으로 띄운다" },
    { section: "모델", name: "Codex 저장소 신뢰", level: "info", detail: "알아본 표 기준, Orbit 시험·위임 저장소로 보이는 trusted 항목 0개(경로 이름으로 추정, Orbit이 만들었다는 증거는 아님).  · config.toml에서 사용자가 검토한다. 자동 삭제하지 않는다" },
  ] };
}

test("doctor는 제목 다음 요약과 마지막 다음 할 일을 보이고 원본 JSON·판정을 보존해요", () => {
  const r = report(); const before = JSON.stringify(r);
  const text = doctorText(r);
  assert.match(text.split("\n")[1]!, /준비.*막힌 것 0.*확인할 것 0/);
  assert.match(text, /\[다음에 할 일\][\s\S]*orbit up/);
  assert.match(text, /모델.*연결/);
  assert.match(text, /설정 폴더에 쓸 수 있어요/);
  assert.doesNotMatch(text, /다\.?$/m);
  assert.match(text, /\[텔레메트리\] 없음/);
  assert.match(text, /바깥으로 보낼 수 있는 곳/);
  assert.equal(JSON.stringify(r), before);
  assert.ok(text.includes("✓ 쓰기") && text.includes("· 데몬"));
  const trustLine = text.split("\n").find((s) => s.includes("Codex 저장소 신뢰"))!;
  assert.ok(trustLine.length < 100); assert.match(trustLine, /Codex.*믿기로.*0개/);
});

test("doctor는 막힘·주의 개수를 세고 실행 중이면 open과 현재 화면 주소를 안내해요", () => {
  const r = report(); r.items[1]!.detail = "떠 있다 · 127.0.0.1:5432 · pid 123";
  r.items.push({ section: "실행 환경", name: "git", level: "fail", detail: "PATH 에서 찾지 못했다\n- git 이 있어야 검사·카드가 돈다" });
  r.items.push({ section: "모델", name: "codex", level: "warn", detail: "codex 을 PATH 에서 찾지 못했다" });
  let text = doctorText(r);
  assert.match(text.split("\n")[1]!, /막힌 것이 1개.*git.*확인할 것 1/);
  assert.match(text, /\[다음에 할 일\][\s\S]*orbit open/);
  assert.match(text, /화면: http:\/\/127.0.0.1:5432/);
  r.items = r.items.filter((i) => i.level !== "fail" && i.level !== "warn");
  r.items.push({ section: "모델", name: "codex", level: "ok", detail: "codex 찾음 (codex) - 실행해 보지는 않았다(헬스 체크는 화면의 모델 헬스 체크)" });
  text = doctorText(r); assert.doesNotMatch(text, /다\.?$/m);
  assert.match(text.trimEnd(), /화면: http:\/\/127.0.0.1:5432$/);
});

test("doctor의 SSH 목록은 실제 경로가 같으면 한 번만 표시해요", () => {
  const dir = tmp(); const alias = join(tmp(), "alias");
  writeFileSync(join(dir, "ssh"), "fixture"); symlinkSync(dir, alias, process.platform === "win32" ? "junction" : "dir");
  const r = report();
  for (const path of [join(dir, "ssh"), join(alias, "ssh")]) {
    r.items.push({ section: "모니터링 SSH", name: path, level: "ok", detail: "SSH fixture" });
  }
  const before = JSON.stringify(r);
  assert.equal(doctorText(r).split("SSH fixture").length - 1, 1);
  assert.equal(JSON.stringify(r), before);
  r.items.at(-1)!.level = "warn";
  let text = doctorText(r);
  assert.match(text.split("\n")[1]!, /확인할 것 1/);
  assert.ok(text.includes(`! ${join(alias, "ssh")}`), "중복 관측 중 경고를 숨기면 안 돼요");
  r.items.at(-2)!.level = "warn";
  text = doctorText(r); assert.match(text.split("\n")[1]!, /확인할 것 1/);
});

test("Codex 신뢰 폴더가 있거나 읽지 못했을 때 근거와 다음 행동을 설명해요", () => {
  const r = report();
  r.items[2]!.detail = "알아본 표 기준, Orbit 시험·위임 저장소로 보이는 trusted 항목 2개(경로 이름으로 추정, Orbit이 만들었다는 증거는 아님). /tmp/orbit-a · /tmp/orbit-b · config.toml에서 사용자가 검토한다. 자동 삭제하지 않는다";
  const text = doctorText(r);
  assert.match(text, /Codex.*믿기로.*2개/); assert.match(text, /경로 이름/); assert.match(text, /config.toml.*검토/);
  assert.match(text, /자동.*삭제하지 않아요/); assert.doesNotMatch(text, /다\.?$/m);
  r.items[2]!.detail = "사용자 Codex trust 항목을 확인하지 못했어요. 설정을 읽지 못했거나 크기 상한을 넘었어요. 자동으로 고치지 않아요";
  assert.match(doctorText(r), /확인하지 못했어요/);
  assert.doesNotMatch(doctorText(r).split("\n").find((l) => l.includes("Codex 저장소 신뢰"))!, /0개/);
});
