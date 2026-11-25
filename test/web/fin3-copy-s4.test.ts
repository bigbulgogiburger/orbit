import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sshStepRows } from "../../ui/src/lib/connect-steps.ts";
import { JENKINS_NEEDS } from "../../ui/src/lib/deploy-guide.ts";
import { doctorReasonText } from "../../ui/src/lib/exec-doctor.ts";
import { diagnoseStartText, probeResult, sourceProblem } from "../../ui/src/lib/observe.ts";
import { bannedHits } from "../helpers/voice.ts";

const ui = (file: string): string => readFileSync(new URL(`../../ui/src/${file}`, import.meta.url), "utf8");

test("S4 FIN3 copy explains what blocked the SSH test and where to go", () => {
  const blocked = { step: "resolve", state: "blocked", ms: 0, reason: "admission-blocked", problemNext: "retry" } as const;
  const [budget] = sshStepRows([{ ...blocked, admission: "BUDGET_HARD" }]);
  assert.equal(budget?.text, "연결을 시험하지 못했어요.");
  assert.equal(budget?.next, "예산 한도에 닿았어요.");
  assert.deepEqual(budget?.link, { href: "#/budget", text: "예산 보기" });
  const [stopped] = sshStepRows([{ ...blocked, admission: "ESTOP" }]);
  assert.equal(stopped?.text, "연결을 시험하지 못했어요.");
  assert.equal(stopped?.next, "모두 멈춤 중이에요.");
  assert.equal(stopped?.link?.href, "#/heartbeat");
  const [unknown] = sshStepRows([blocked]);
  assert.match(unknown?.next ?? "", /이유를 확인하지 못했어요/);
  assert.equal(unknown?.link, undefined);
  assert.match(ui("pages/observe-wizard.tsx"), /href=\{row\.link\.href\} target="_blank" rel="noopener">\{row\.link\.text\}/);
});

test("S4 FIN3 copy uses setup instructions and reads older results in the same voice", () => {
  assert.equal(JENKINS_NEEDS[0], "job에 ORBIT_DEPLOYMENT_ID와 ORBIT_COMMIT을 하나씩 추가해 주세요.");
  assert.match(JENKINS_NEEDS.join("\n"), /문자열 매개변수[\s\S]*Job\/ExtendedRead[\s\S]*이름만 확인해요/);
  assert.ok(JENKINS_NEEDS.every(line => line.length <= 60));
  assert.equal(diagnoseStartText(false), "진단은 이슈 화면에서 「진단」을 누를 때 시작해요.");
  const oldStopped = "모두 멈춤(ESTOP) 중이에요 - 하트비트에서 풀 수 있어요";
  const stoppedText = "모두 멈춤 중이에요. 하트비트에서 풀 수 있어요.";
  assert.equal(sourceProblem(oldStopped, null).text, stoppedText);
  assert.equal(probeResult({ status: "stopped", problem: oldStopped }).text, stoppedText);
  assert.match(doctorReasonText("설치 안 됨 - docker 를 PATH 에서 찾지 못했어요"), /docker를 설치하고 Orbit을 다시 띄워 주세요\. 실행 환경에서 「연결 확인」을 눌러 주세요\./);
  assert.match(doctorReasonText("설치 안 됨 - PATH 에서 ssh 실행 파일을 찾지 못했어요. ssh 을 설치한 뒤 Orbit 데몬을 다시 띄우고 헬스 체크를 다시 눌러 주세요"), /ssh를 설치하고 Orbit을 다시 띄워 주세요\. 실행 환경에서 「연결 확인」을 눌러 주세요\./);
  assert.equal(doctorReasonText("서버가 응답하지 않았어요"), "서버가 응답하지 않았어요");
  assert.match(ui("pages/observe.tsx"), /서버 확인됨: <span className="font-mono">\{s\.hostKey\.fingerprint\}/);
  assert.match(ui("pages/exec-add.tsx"), /서버에서 git clone으로 받아 둔 저장소 폴더예요\. 커밋이 없으면 서버에서 git fetch를 해 주세요\./);
});

test("FIN4 D5-4 and B4 explain the permission limit and how Jenkins must check out the commit", () => {
  assert.ok(JENKINS_NEEDS.includes("Git에서 ${ORBIT_COMMIT}을 받아 빌드하도록 설정해 주세요."));
  assert.match(JENKINS_NEEDS.join("\n"), /job 설정 변경을 확인하려면 Job\/ExtendedRead[^\n]*\n이 권한이 없으면 job 설정 변경은 보지 못하고 매개변수 이름만 확인해요\./);
  // #436: 설정 변경을 못 보는 것은 권한이 없을 때만이다 - 조건 없는 글머리로 따로 두지 않는다
  assert.ok(!JENKINS_NEEDS.some(line => /^job 설정이 바뀌었는지/.test(line)), "조건 없이 읽히는 글머리가 남았다");
});

test("S4 FIN3 copy keeps retired words out of the assigned screens", () => {
  const files = ["pages/observe.tsx", "pages/observe-wizard.tsx", "pages/observe-cloud-add.tsx", "components/observe-agent-help.tsx",
    "pages/exec.tsx", "pages/exec-add.tsx", "components/deploy-wizard.tsx", "lib/observe.ts", "lib/connect-steps.ts", "lib/deploy-guide.ts", "lib/exec-doctor.ts"];
  assert.deepEqual(files.flatMap(file => bannedHits(file, ui(file))), []);
  const retired = /헬스 체크|더 잡을 에러 무늬|확인된 서버 지문:|사람이 (?:이슈에서 )?진단|파라미터|무인 검사 조건|전체 관리자\(owner\)|모두 멈춤\(ESTOP\)/;
  const hits = files.flatMap(file => ui(file).split(/\r?\n/).flatMap((line, index) => {
    if (/^\s*(\/\/|\/\*|\*|\{\/\*)/.test(line) || line.includes('text === "모두 멈춤(ESTOP)') || line.includes("const previous = /^설치 안 됨")) return [];
    const word = retired.exec(line)?.[0];
    return word ? [`${file}:${index + 1} ${word}`] : [];
  }));
  assert.deepEqual(hits, []);
  assert.equal(bannedHits("pages/exec.tsx", '  const label = "엔진 권장";').length, 1);
});
