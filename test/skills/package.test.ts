// ORB-132 D2·D3 - 허용 예제와 한 규칙씩 깨뜨린 reject 예제. 자료는 실행하지 않는다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import { MAX_FILE_BYTES, MAX_PACKAGE_BYTES, MAX_SKILL_BYTES, checkedPath, extractSkillMd, parseSkillMd, parseSkillPackage, readSkillPackage, sha, writeSkillPackage } from "../../src/skills/package.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);
const ENV = { SERVICE_TOKEN: "package-secret-a8e271" };
const md = "---\nname: package-check\ndescription: 꾸러미 검사\n---\n1. 확인\n";
const file = (path: string, content = "참고 글\n") => ({ path, content });
const parse = (files: unknown) => parseSkillPackage({ files }, ENV);
const pack = (...rest: ReturnType<typeof file>[]) => parse([file("SKILL.md", md), ...rest]);
const rejects = (fn: () => unknown): void => assert.throws(fn, (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT");

test("YAML 평문·두 인용 방식·compatibility, 옛 JSON, 모델 답 울타리와 CRLF 를 읽는다", () => {
  assert.deepEqual(parseSkillMd(md, ENV), { name: "package-check", description: "꾸러미 검사", body: "1. 확인" });
  const quoted = '---\nname: "package-check"\ndescription: \'it\'\'s safe: # yes\'\ncompatibility: "Node 22"\n---\n본문\n';
  assert.deepEqual(parseSkillMd(quoted, ENV), { name: "package-check", description: "it's safe: # yes", compatibility: "Node 22", body: "본문" });
  const legacy = '---json\n{"name":"package-check","description":"옛 형식"}\n---\n본문\n';
  assert.equal(parseSkillMd(legacy, ENV).description, "옛 형식");
  assert.equal(extractSkillMd(`앞말\n\`\`\`markdown\n${md}\`\`\`\n`), md);
  assert.equal(extractSkillMd(`앞말\n\`\`\`\n${legacy}\`\`\`\n`), legacy);
  assert.equal(parseSkillPackage({ text: md.replace(/\n/g, "\r\n") }, ENV).hash, sha(md));
});

for (const [name, head] of [
  ["모르는 키", "name: package-check\ndescription: 설명\nrun: ls"],
  ["키 중복", "name: package-check\nname: other\ndescription: 설명"],
  ["필수 키 없음", "name: package-check"],
  ["여러 줄 리터럴", "name: package-check\ndescription: |\n  설명"],
  ["여러 줄 접기", "name: package-check\ndescription: >\n  설명"],
  ["들여쓴 이어쓰기", "name: package-check\ndescription: 설명\n  이어쓰기"],
  ["앵커", "name: package-check\ndescription: &anchor 설명"],
  ["별칭", "name: package-check\ndescription: *anchor"],
  ["태그", "name: package-check\ndescription: !!str 설명"],
  ["배열", "name: package-check\ndescription: [설명]"],
  ["객체", "name: package-check\ndescription: {value: 설명}"],
  ["깨진 인용", 'name: package-check\ndescription: "설명'],
  ["인용 안 줄바꿈", 'name: package-check\ndescription: "설명\\n여러 줄"'],
  ["문자열 아닌 값", "name: package-check\ndescription: null"],
]) test(`reject: YAML ${name}`, () => rejects(() => parseSkillMd(`---\n${head}\n---\n본문\n`, ENV)));

test("모든 선택 폴더·깊이 4·빈 글 파일·evals 를 받고 경로순으로 정렬한다", () => {
  const evals = { skill_name: "package-check", evals: [{ id: 1, prompt: "배포 확인", expected_output: "체크리스트", files: ["sample.txt"], expectations: ["검사한다"] }, { id: 2, prompt: "최소 항목" }] };
  const p = pack(file("scripts/check.sh", "echo text\n"), file("assets/template.txt", ""), file("references/a/b/doc.md"), file("evals/evals.json", JSON.stringify(evals)));
  assert.deepEqual(p.files.map((f) => f.path), ["SKILL.md", "assets/template.txt", "evals/evals.json", "references/a/b/doc.md", "scripts/check.sh"]);
  assert.equal(p.files[1]!.size, 0);
});

// ORB-136 - Agent Skills 규격(agentskills.io/specification): 선택 키 license·metadata·allowed-tools, 설명 1024자, 아무 파일·폴더.
// 원조 Claude 스킬(frontend-design·internal-comms·mcp-builder)과 같은 모양의 합성 꾸러미 - 원문은 싣지 않는다.
const specMd = [
  "---", "name: mcp-builder", `description: ${"MCP서버안내".repeat(205).slice(0, 1024)}`, "license: Complete terms in LICENSE.txt",
  "compatibility: Requires Python 3.14+", "allowed-tools: Bash(git:*) Read", "metadata:", "  author: example-org", '  version: "1.0"', "---", "1. 계획\n",
].join("\n");
test("규격 꾸러미 - 원조 스킬 모양(license·metadata·allowed-tools·긴 설명·examples/·reference/·scripts/*.py·루트 LICENSE.txt)을 받는다", () => {
  const p = parse([file("SKILL.md", specMd), file("LICENSE.txt", "terms\n"), file("examples/newsletter.md", "EXAMPLE_TEXT"), file("reference/node_server.md", "REFERENCE_TEXT"),
    file("scripts/evaluation.py", "print(1)\n"), file("scripts/requirements.txt", "anthropic\n"), file("scripts/example.xml", "<x/>\n"), file("core/helper.py", "print(2)\n"),
    file("tools/run", "#!/bin/sh\necho hi\n"), file("other.md"), file("scripts-note"), file("evals/files/input.md", "입력\n")]);
  assert.equal(p.parsed.description.length, 1024);
  assert.equal(p.parsed.license, "Complete terms in LICENSE.txt");
  assert.equal(p.parsed.allowedTools, "Bash(git:*) Read");
  assert.deepEqual({ ...p.parsed.metadata }, { author: "example-org", version: "1.0" });
  const role = Object.fromEntries(p.files.map((f) => [f.path, f.role]));
  assert.deepEqual(role, {
    "LICENSE.txt": "other", "SKILL.md": "skill", "core/helper.py": "code", "evals/files/input.md": "other", "examples/newsletter.md": "reference", "other.md": "other",
    "reference/node_server.md": "reference", "scripts-note": "other", "scripts/evaluation.py": "code", "scripts/example.xml": "code", "scripts/requirements.txt": "code", "tools/run": "code",
  });
});
test("규격 경계 - 설명 1024자·이름 1자/64자까지, legacy JSON 머리말의 metadata 객체", () => {
  const head = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n본문\n`;
  assert.equal(parseSkillMd(head("a", "가".repeat(1024)), ENV).description.length, 1024);
  assert.equal(parseSkillMd(head("a".repeat(64), "설명"), ENV).name.length, 64);
  rejects(() => parseSkillMd(head("package-check", "가".repeat(1025)), ENV));
  rejects(() => parseSkillMd(head("a".repeat(65), "설명"), ENV));
  const legacy = '---json\n{"name":"package-check","description":"옛","license":"MIT","metadata":{"author":"me"}}\n---\n본문\n';
  assert.deepEqual({ ...parseSkillMd(legacy, ENV).metadata }, { author: "me" });
  for (const metadata of ['"x"', "[]", "{}", '{"a":1}', '{"a b":"c"}', JSON.stringify(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, "v"])))]) {
    rejects(() => parseSkillMd(`---json\n{"name":"package-check","description":"옛","metadata":${metadata}}\n---\n본문\n`, ENV));
  }
});
for (const [name, head] of [
  ["metadata 같은 줄 값", "metadata: author"],
  ["metadata 빈 묶음", "metadata:"],
  ["metadata 들여쓰기 다름", "metadata:\n  a: b\n   c: d"],
  ["metadata 덜 들여씀", "metadata:\n    a: b\n  c: d"],
  ["metadata 중첩", "metadata:\n  a:\n    b: c"],
  ["metadata 키 중복", "metadata:\n  a: b\n  a: c"],
  ["metadata 탭 들여쓰기", "metadata:\n\ta: b"],
  ["metadata 문자열 아닌 값", "metadata:\n  a: 1.0"],
  ["metadata 목록", "metadata:\n  - a"],
  ["metadata 키 모양", "metadata:\n  a b: c"],
  ["metadata 두 번", "metadata:\n  a: b\nmetadata:\n  c: d"],
]) test(`reject: YAML ${name}`, () => rejects(() => parseSkillMd(`---\nname: package-check\ndescription: 설명\n${head}\n---\n본문\n`, ENV)));
test("reject: metadata 키·값의 비밀 - 오류에 값이 남지 않는다", () => {
  const value = "meta-secret-a8e271";
  for (const line of [`  author: ${value}`, `  ${value}: x`]) {
    assert.throws(() => parseSkillMd(`---\nname: package-check\ndescription: 설명\nmetadata:\n${line}\n---\n본문\n`, { SERVICE_TOKEN: value }), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && !e.message.includes(value));
  }
  // Codex 1차: 옛 JSON 에서 \u 로 숨긴 비밀 키 + 문자열 아닌 값 - 값 검사 오류보다 비밀 검사가 먼저, 키는 오류에 실리지 않는다.
  const escaped = [...value].map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
  for (const v of ["1", "null", "{}", '"ok"']) {
    assert.throws(() => parseSkillMd(`---json\n{"name":"package-check","description":"옛","metadata":{"${escaped}":${v}}}\n---\n본문\n`, { SERVICE_TOKEN: value }), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && /비밀/.test(e.message) && !e.message.includes(value));
  }
  assert.throws(() => parseSkillMd('---json\n{"name":"package-check","description":"옛","metadata":{"plain-key":1}}\n---\n본문\n', ENV), (e: unknown) => e instanceof OrbitError && !e.message.includes("plain-key"));
});

for (const path of ["SKILL.MD", "references/../bad", "references/./bad", "references//bad", "references\\bad", "/references/bad", "C:/bad", "references/a/b/c/d", `references/${"a".repeat(65)}`, "references/한글", "assets/x:stream"]) {
  test(`reject: 경로 ${path}`, () => rejects(() => pack(file(path))));
}
test("reject: SKILL.md 누락·동일 경로·대소문자 중복·디렉터리 별칭·파일/폴더 충돌", () => {
  for (const files of [[], [file("references/x")], [file("SKILL.md", md), file("SKILL.md", md)], [file("SKILL.md", md), file("references/A"), file("references/a")], [file("SKILL.md", md), file("references/Dir/a"), file("references/dir/b")], [file("SKILL.md", md), file("assets/a"), file("assets/a/b")]]) rejects(() => parse(files));
});
test("reject: text+files 동시·글 아닌 내용·잘못된 파일 객체", () => {
  rejects(() => parseSkillPackage({ text: md, files: [file("SKILL.md", md)] }, ENV));
  for (const files of [null, {}, [null], [{ path: "SKILL.md", content: Buffer.from(md) }], [{ path: "SKILL.md", content: md, execute: true }]]) rejects(() => parse(files));
});

test("파일 수·개별 바이트·총 바이트의 경계값까지 통과한다", () => {
  const p = pack(...Array.from({ length: 31 }, (_, i) => file(`assets/${i}.txt`, "")));
  assert.equal(p.files.length, 32);
  assert.equal(pack(file("references/max", "a".repeat(MAX_FILE_BYTES))).files[1]!.size, MAX_FILE_BYTES);
  const room = MAX_PACKAGE_BYTES - Buffer.byteLength(md) - MAX_FILE_BYTES * 3;
  const max = pack(...Array.from({ length: 3 }, (_, i) => file(`assets/${i}`, "a".repeat(MAX_FILE_BYTES))), file("assets/last", "a".repeat(room)));
  assert.equal(max.files.reduce((n, f) => n + f.size, 0), MAX_PACKAGE_BYTES);
  assert.equal(parseSkillPackage({ text: md + "a".repeat(MAX_SKILL_BYTES - Buffer.byteLength(md)) }, ENV).files[0]!.size, MAX_SKILL_BYTES);
});
test("reject: 33번째 파일·64KB 초과·256KB 초과·SKILL.md 24KB 초과", () => {
  rejects(() => pack(...Array.from({ length: 32 }, (_, i) => file(`assets/${i}`, ""))));
  rejects(() => pack(file("scripts/big", "a".repeat(MAX_FILE_BYTES + 1))));
  rejects(() => pack(...Array.from({ length: 4 }, (_, i) => file(`assets/${i}`, "a".repeat(MAX_FILE_BYTES)))));
  rejects(() => parseSkillPackage({ text: md + "a".repeat(MAX_SKILL_BYTES) }, ENV));
});
for (const [name, content] of [["NUL", "a\0b"], ["제어", "a\u001bb"], ["방향", "a\u202eb"], ["숨김", "a\u200bb"], ["짝 없는 surrogate", "a\ud800b"]]) {
  test(`reject: 모든 파일의 ${name}`, () => {
    rejects(() => pack(file("references/bad", content)));
    rejects(() => parseSkillPackage({ text: `${md}${content}` }, ENV));
  });
}
test("reject: 모든 폴더의 비밀 - 오류에는 경로만, 값은 남지 않는다", () => {
  for (const path of ["SKILL.md", "references/private", "scripts/private", "assets/private", "evals/evals.json"]) {
    for (const value of [ENV.SERVICE_TOKEN, `ghp_${"Ab12Cd34Ef".repeat(4)}`]) {
      assert.throws(() => parse(path === "SKILL.md" ? [file(path, md + value)] : [file("SKILL.md", md), file(path, value)]), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && e.message.includes(path) && !e.message.includes(value));
    }
  }
});

test("reject: 파일 경로의 환경 비밀·토큰 모양은 경로 값도 오류에 남기지 않는다", () => {
  for (const value of [ENV.SERVICE_TOKEN, `ghp_${"Ab12Cd34Ef".repeat(4)}`]) {
    for (const path of [`references/${value}.md`, `scripts/${value}.js`, `assets/${value}/template.txt`]) {
      assert.throws(() => pack(file(path, "보통 글")), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && /경로.*비밀/.test(e.message) && !e.message.includes(value) && !e.message.includes(path));
    }
  }
});

test("reject: YAML 머리말의 name·description·compatibility·license·allowed-tools 는 해석된 값도 비밀을 검사한다", () => {
  const value = "head-secret-a8e271";
  const escaped = [...value].map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
  for (const key of ["name", "description", "compatibility", "license", "allowed-tools"]) {
    const head: Record<string, string> = { name: "package-check", description: "꾸러미 검사", compatibility: "Node", license: "MIT", "allowed-tools": "Read" };
    head[key] = value;
    const yaml = `---\n${Object.entries(head).map(([k, v]) => `${k}: ${k === key ? `"${escaped}"` : v}`).join("\n")}\n---\n본문\n`;
    assert.throws(() => parseSkillPackage({ text: yaml }, { SERVICE_TOKEN: value }), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && /머리말.*비밀/.test(e.message) && !e.message.includes(value));
  }
});
for (const [name, value] of [
  ["JSON 아님", "broken"], ["배열", []], ["이름 불일치", { skill_name: "another", evals: [] }], ["evals 없음", { skill_name: "package-check" }],
  ["id 없음", { skill_name: "package-check", evals: [{ prompt: "질문" }] }], ["prompt 없음", { skill_name: "package-check", evals: [{ id: 1 }] }],
  ["id 중복", { skill_name: "package-check", evals: [{ id: 1, prompt: "a" }, { id: 1, prompt: "b" }] }],
  ["files 타입", { skill_name: "package-check", evals: [{ id: 1, prompt: "a", files: [1] }] }],
  ["expected_output 타입", { skill_name: "package-check", evals: [{ id: 1, prompt: "a", expected_output: [] }] }],
  ["expectations 타입", { skill_name: "package-check", evals: [{ id: 1, prompt: "a", expectations: "통과" }] }],
  ["모르는 키", { skill_name: "package-check", evals: [], execute: true }],
]) test(`reject: evals ${name}`, () => rejects(() => pack(file("evals/evals.json", typeof value === "string" ? value : JSON.stringify(value)))));

test("해시 - 한 장은 옛 SHA, 여러 장은 경로+NUL+SHA+LF 목록의 SHA, 입력 순서·CRLF 무관", () => {
  assert.equal(parseSkillPackage({ text: md }, ENV).hash, sha(md));
  const files = [file("SKILL.md", md), file("references/doc", "abc\n")];
  const digest = (s: string) => createHash("sha256").update(s).digest("hex");
  const expected = `sha256:${digest(`SKILL.md\0${digest(md)}\nreferences/doc\0${digest("abc\n")}\n`)}`;
  assert.equal(parse(files).hash, expected);
  assert.equal(parse([...files].reverse().map((f) => ({ ...f, content: f.content.replace(/\n/g, "\r\n") }))).hash, expected);
  assert.notEqual(pack(file("references/different", "abc\n")).hash, expected);
  assert.notEqual(pack(file("references/doc", "abd\n")).hash, expected);
});
test("폴더 원자 저장·읽기·같은 자리 배타 거절 - 정규화한 같은 바이트와 해시", () => {
  const root = tmp("orbit-package-");
  const dest = join(root, "proposed");
  const p = pack(file("scripts/code.js", "throw new Error('실행하면 안 됨');\r\n"), file("references/doc", "참고\r\n"));
  writeSkillPackage(root, dest, p);
  assert.equal(readSkillPackage(dest, ENV).hash, p.hash);
  for (const f of p.files) assert.equal(readFileSync(join(dest, ...f.path.split("/")), "utf8"), f.content);
  assert.throws(() => writeSkillPackage(root, dest, p), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT");
  assert.deepEqual(readdirSync(root), ["proposed"]);
});
test("reject: 중간 쓰기 실패는 임시 폴더·예약·완성 경로를 남기지 않는다, 저장 경계 밖에 쓰지 않는다", () => {
  const root = tmp("orbit-package-");
  const p = pack(file("references/ok"));
  const corrupt = { ...p, files: [...p.files, { path: "../../escape", content: "bad", size: 3, sha256: sha("bad"), role: "other" as const }] };
  rejects(() => writeSkillPackage(root, join(root, "target"), corrupt));
  assert.deepEqual(readdirSync(root), []);
  rejects(() => checkedPath(root, join(root, "..", "escape")));
  rejects(() => writeSkillPackage(root, join(root, "..", "escape"), p));
});
test("reject: 디스크의 잘못된 UTF-8·바이너리·NUL·낯선 빈 폴더", () => {
  for (const bytes of [Buffer.from([0xc3, 0x28]), Buffer.from([0, 1, 2])]) {
    const root = tmp("orbit-package-");
    writeFileSync(join(root, "SKILL.md"), md);
    mkdirSync(join(root, "assets"));
    writeFileSync(join(root, "assets", "binary"), bytes);
    rejects(() => readSkillPackage(root, ENV));
  }
  const root = tmp("orbit-package-");
  writeFileSync(join(root, "SKILL.md"), md);
  mkdirSync(join(root, "unknown"));
  rejects(() => readSkillPackage(root, ENV));
});
test("reject: 심볼릭 링크·Windows 정션 - 읽기·쓰기 모두 따라가지 않는다", () => {
  const root = tmp("orbit-package-");
  const outside = tmp("orbit-package-outside-");
  writeFileSync(join(root, "SKILL.md"), md);
  writeFileSync(join(outside, "private.txt"), "바깥 자료");
  symlinkSync(outside, join(root, "references"), process.platform === "win32" ? "junction" : "dir");
  rejects(() => readSkillPackage(root, ENV));
  rejects(() => writeSkillPackage(root, join(root, "references", "target"), pack()));
  assert.equal(existsSync(join(outside, "target")), false);
  assert.equal(readFileSync(join(outside, "private.txt"), "utf8"), "바깥 자료");
});

test("ORB212 A: 부모 별칭 아래 폴더·한 장 꾸러미는 같은 바이트, 꾸러미 자체와 내부 링크는 거절한다", () => {
  const root = tmp("orbit-package-alias-");
  const parent = join(root, "parent");
  mkdirSync(parent);
  const alias = join(root, "alias");
  const link = (target: string, path: string) => symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
  link(parent, alias);
  mkdirSync(join(parent, "skills"));
  const storage = join(alias, "skills");
  const p = pack(file("references/doc.md", "자료\n"));
  writeSkillPackage(storage, join(storage, "pack"), p);
  assert.deepEqual(readSkillPackage(join(storage, "pack"), ENV), p);
  writeFileSync(join(parent, "single.md"), md);
  assert.deepEqual(readSkillPackage(join(alias, "single.md"), ENV), parseSkillPackage({ text: md }, ENV));
  link(join(parent, "skills", "pack"), join(parent, "linked-pack"));
  rejects(() => readSkillPackage(join(alias, "linked-pack"), ENV));
  link(join(parent, "missing"), join(parent, "dangling"));
  rejects(() => readSkillPackage(join(alias, "dangling"), ENV));
  const outside = tmp("orbit-package-private-");
  writeFileSync(join(outside, "private.txt"), "원본");
  link(outside, join(parent, "skills", "pack", "linked"));
  rejects(() => readSkillPackage(join(storage, "pack"), ENV));
  rejects(() => writeSkillPackage(storage, join(storage, "pack", "linked", "new"), p));
  assert.equal(readFileSync(join(outside, "private.txt"), "utf8"), "원본");
  assert.equal(existsSync(join(outside, "new")), false);
});

// ── ORB-263 - 모르는 머리말 키는 그 키 이름을 짚어 해요체로(값·비밀은 안 보임) ──
test("ORB-263 머리말에 받지 않는 키가 있으면 그 키 이름을 짚는다 · 두 번 나온 키 · 토큰 모양 키는 가림", () => {
  const msg = (head: string): string => { try { parseSkillMd(`---\nname: package-check\ndescription: 설명\n${head}\n---\n본문\n`, ENV); } catch (e) { return (e as Error).message; } return ""; };
  assert.equal(msg("color: red"), "머리말에 받지 않는 키가 있어요: color. 받는 키는 name, description, license, compatibility, allowed-tools 와 metadata 예요");
  assert.doesNotMatch(msg("color: red"), /red/, "값은 문구에 넣지 않는다");
  assert.match(msg("Color: red"), /받지 않는 키가 있어요: Color/);
  assert.match(msg(`${"a".repeat(41)}: red`), new RegExp(`받지 않는 키가 있어요: ${"a".repeat(40)}…\\. `), "긴 키도 이름을 짚고 보일 때만 자른다");
  assert.match(msg("name: again"), /같은 키가 두 번 있어요: name/);
  const token = "ghp_" + "a".repeat(36);
  const m = msg(`${token}: x`); assert.ok(m !== "" && !m.includes(token), m);
  // 옛 ---json 머리말도 같은 문구로 키 이름을 짚는다(값·토큰 모양 키는 안 보임).
  const json = (head: string): string => { try { parseSkillMd(`---json\n${head}\n---\n본문\n`, ENV); } catch (e) { return (e as Error).message; } return ""; };
  assert.equal(json('{"name":"package-check","description":"설명","color":"red"}'), msg("color: red"));
  const j = json(`{"name":"package-check","description":"설명","${token}":"x"}`); assert.ok(j !== "" && !j.includes(token), j); // 문서 전체 비밀 검사나 키 가림 - 어느 쪽이든 토큰은 안 보임
  // \u 로 감춘 환경 비밀 키 - 원문 검사는 못 보고 JSON 해석 뒤에 드러난다. 오류 문구에 비밀이 없어야 한다(묶음 리뷰).
  const secret = "internal-prod-password-92817";
  const hidden = [...secret].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
  let e2 = ""; try { parseSkillMd(`---json\n{"name":"package-check","description":"설명","${hidden}":"x"}\n---\n본문\n`, { ...ENV, SERVICE_PASSWORD: secret }); } catch (e) { e2 = (e as Error).message; }
  assert.match(e2, /받지 않는 키가 있어요\. 비밀처럼 보여서 키 이름은 가렸어요\./);
  assert.ok(!e2.includes(secret), e2);
});
