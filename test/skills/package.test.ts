// ORB-132 D2·D3 — 허용 예제와 한 규칙씩 깨뜨린 reject 예제. 자료는 실행하지 않는다.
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

test("YAML 평문·두 인용 방식·compatibility, 옛 JSON, 두뇌 답 울타리와 CRLF 를 읽는다", () => {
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

for (const path of ["other.md", "SKILL.MD", "scripts", "evals/extra.json", "references/../bad", "references/./bad", "references//bad", "references\\bad", "/references/bad", "C:/bad", "references/a/b/c/d", `references/${"a".repeat(65)}`, "references/한글", "assets/x:stream"]) {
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
test("reject: 모든 폴더의 비밀 — 오류에는 경로만, 값은 남지 않는다", () => {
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

test("reject: YAML 머리말의 name·description·compatibility 는 해석된 값도 비밀을 검사한다", () => {
  const value = "head-secret-a8e271";
  const escaped = [...value].map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
  for (const key of ["name", "description", "compatibility"]) {
    const head: Record<string, string> = { name: "package-check", description: "꾸러미 검사", compatibility: "Node" };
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

test("해시 — 한 장은 옛 SHA, 여러 장은 경로+NUL+SHA+LF 목록의 SHA, 입력 순서·CRLF 무관", () => {
  assert.equal(parseSkillPackage({ text: md }, ENV).hash, sha(md));
  const files = [file("SKILL.md", md), file("references/doc", "abc\n")];
  const digest = (s: string) => createHash("sha256").update(s).digest("hex");
  const expected = `sha256:${digest(`SKILL.md\0${digest(md)}\nreferences/doc\0${digest("abc\n")}\n`)}`;
  assert.equal(parse(files).hash, expected);
  assert.equal(parse([...files].reverse().map((f) => ({ ...f, content: f.content.replace(/\n/g, "\r\n") }))).hash, expected);
  assert.notEqual(pack(file("references/different", "abc\n")).hash, expected);
  assert.notEqual(pack(file("references/doc", "abd\n")).hash, expected);
});
test("폴더 원자 저장·읽기·같은 자리 배타 거절 — 정규화한 같은 바이트와 해시", () => {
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
  const corrupt = { ...p, files: [...p.files, { path: "../../escape", content: "bad", size: 3, sha256: sha("bad") }] };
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
test("reject: 심볼릭 링크·Windows 정션 — 읽기·쓰기 모두 따라가지 않는다", () => {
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
