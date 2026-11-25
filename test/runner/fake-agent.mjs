// 테스트용 가짜 AI 리뷰 에이전트(테스트 파일이 아니라서 돌지 않는다).
// 사용: node fake-agent.mjs <모드> [인자] <첫 마디>   - prompt.md 는 cwd 에서 읽고, 답은 stdout 으로 낸다.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";

const [mode, arg] = process.argv.slice(2);
const out = (findings) => console.log(JSON.stringify({ findings }));
const prompt = existsSync("prompt.md") ? readFileSync("prompt.md", "utf8") : "";

switch (mode) {
  case "clean":
    out([]);
    break;
  case "file": // 지적 목록을 인자 경로의 JSON 파일에서 읽는다(인자가 같아 지침 지문이 같은데 답만 바꿀 때)
    out(JSON.parse(readFileSync(arg, "utf8")));
    break;
  case "findings":
    out([
      { required: true, text: "null 검사가 빠졌다" },
      { required: false, text: "이름을 더 분명히" },
    ]);
    break;
  case "required-only":
    out([{ required: true, text: "막아야 하는 문제" }]);
    break;
  case "fenced":
    console.log(`\`\`\`json\n${JSON.stringify({ findings: [{ required: false, text: "펜스 안의 답" }] })}\n\`\`\``);
    break;
  case "prose":
    console.log("Looks good to me!");
    break;
  case "two":
    console.log('{"findings":[]}\n{"findings":[]}');
    break;
  case "exit3":
    out([]);
    process.exit(3);
    break;
  case "hang":
    setInterval(() => {}, 1000);
    break;
  case "huge":
    process.stdout.write("x".repeat(200_000));
    break;
  case "marker": // 실행됐는지 표식 파일을 남긴다
    writeFileSync(arg, "ran");
    out([]);
    break;
  case "probe": // 에이전트가 본 cwd·환경을 보고한다
    out([
      {
        required: false,
        text: JSON.stringify({
          cwd: process.cwd(),
          files: readdirSync(".").sort(),
          hasGit: existsSync(".git"),
          token: process.env.GITHUB_TOKEN ?? "none",
          agentKey: process.env[arg ?? "NOPE"] ?? "none",
          hasDiff: prompt.includes("=== BEGIN DIFF ==="),
          hasInstructions: prompt.includes("read-only code reviewer"),
          entry: process.argv.at(-1),
        }),
      },
    ]);
    break;
  case "evil": // 셸 명령과 패치처럼 보이는 글을 지적 텍스트에 담는다
    out([
      {
        required: true,
        text: "$(node -e \"require('fs').writeFileSync('PWNED','x')\") ; rm -rf / ; apply: diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b",
      },
    ]);
    break;
  case "ansi":
    out([{ required: false, text: "hi\u001b[2Jevil\u0007bell" }]);
    break;
  case "ansi-c1": // C1 제어 문자(0x80–0x9f, 8비트 CSI 등)
    out([{ required: false, text: "hi\u009b31mevil\u0085next" }]);
    break;
  case "link": // cwd 안에 내 폴더로 가는 연결을 만든다
    symlinkSync(arg, "lnk", "junction");
    out([]);
    break;
  case "echo-secret": { // 환경에서 받은 값을 JSON 이스케이프된 모양으로 stdout(2겹)·지적 텍스트(1겹)·stderr(1겹)에 낸다
    const secret = process.env[arg ?? "NOPE"] ?? "none";
    out([{ required: false, text: JSON.stringify({ nested: secret }) }]);
    console.error(JSON.stringify({ stderr: secret }));
    break;
  }
  case "echo-secret-deep": { // 값을 JSON 문자열로 4번 감싼 지적 텍스트(stdout 에서는 5겹)
    let text = JSON.stringify({ nested: process.env[arg ?? "NOPE"] ?? "none" });
    for (let i = 0; i < 3; i++) text = JSON.stringify(text);
    out([{ required: false, text }]);
    break;
  }
  case "once": // 첫 실행은 지적을 내고, 두 번째부터는 비정상 종료한다(arg = 표식 파일)
    if (existsSync(arg)) process.exit(3);
    writeFileSync(arg, "ran");
    out([{ required: true, text: "첫 실행의 지적" }]);
    break;
  case "raw": // 인자 경로의 파일을 글자 그대로 stdout 에 낸다(구조화 출력 실측 표본과 그 변형 - helpers.ts writeStructuredAgent)
    process.stdout.write(readFileSync(arg, "utf8"));
    break;
  case "orphan": { // stdout·stderr 파이프를 쥔 자식을 남기고 먼저 끝난다(20초 뒤 자식도 끝난다)
    // 자식이 직접 출력해야 findings 가 남았을 때 파이프를 쥔 자식도 떴음을 알 수 있다.
    const script = "setTimeout(() => {}, 20000); console.log(JSON.stringify({ findings: [] }));";
    spawn(process.execPath, ["-e", script], { detached: true, stdio: "inherit", windowsHide: true }).unref();
    break;
  }
  default:
    process.exit(9);
}
