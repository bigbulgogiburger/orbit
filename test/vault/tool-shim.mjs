// 실제 자식 경계를 관측한다. 가짜 값만 stdout 으로 부모 시험에 돌려주며 파일에는 쓰지 않는다.
let stdin = "";
for await (const chunk of process.stdin) stdin += chunk;
process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), env: process.env, stdin }));
