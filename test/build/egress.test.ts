// 바깥으로 나가는 코드의 자리(ORB-17) — Orbit 이 네트워크를 쓰는 곳은 아래 표의 파일뿐이다. 새 파일이 바깥에 닿으면(텔레메트리·업데이트 확인 등)
// 이 시험이 실패한다 — 그 길이 사람이 켠 것인지 정하고 표·`orbit doctor` 의 "바깥으로 보낼 수 있는 곳"·README 에 같이 적어야 통과한다.
// 그 밖의 바깥 도구(gh·ssh·docker·두뇌 CLI)는 사람이 만든 설정(트래커·실행 장소·두뇌)으로만 띄우고 doctor 가 목록에 보인다.
// git push(ORB-199)는 사람이 병합 뒤 [push] 를 누를 때만, 저장소에 git 으로 정해 둔 원격으로 ls-remote·push 를 띄운다 — 아래 GIT_NETWORK 표의 파일에만 있다.
// 이 소스 글자 검사는 이중 방어다 — 실제로 뜬 git 의 argv(강제·삭제·태그 없음)는 test/merge/push.test.ts 가 pushSpawns 로 확인한다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

/** 네트워크를 쓰는 파일과 그 까닭 — 이 밖에는 없어야 한다. */
const ALLOWED: Readonly<Record<string, string>> = {
  "deploy/transport.ts": "사람이 고정한 Jenkins HTTPS 또는 소유한 loopback SSH 터널만",
  "observe/deploy-tunnel.ts": "사용자가 등록한 SSH 소스의 loopback 포트 예약만",
  "observe/probe.ts": "전체 owner가 연결 시험을 시작할 때만 설정한 SSH 주소의 이름 조회와 인증 없는 TCP 연결 확인",
  "brains/orbit.ts": "Orbit 모델 - 사람이 만든 프로필의 모델 API 로만",
  "gateway/http.ts": "알림 채널 - 사람이 켠 알림 채널로만",
  "tracker/gitlab.ts": "GitLab 트래커 - 사람이 붙인 트래커로만",
  "tracker/jira.ts": "Jira Cloud 트래커 - 사람이 붙인 사이트로만, 읽기 요청만",
  "tracker/github-rest.ts": "GitHub 토큰 트래커 - 사람이 붙인 저장소, api.github.com 에만",
  "daemon/client.ts": "이 PC 의 데몬 상태 확인(127.0.0.1)",
  "web/server.ts": "이 PC 의 로컬 웹(127.0.0.1 에서 받기만)",
  "observe/credentials.ts": "인증 한 번용 로컬 named pipe 또는 개인 폴더 Unix socket 만; 바깥 서버는 사용자 지정 ssh·aws CLI",
};

const NETWORK: readonly RegExp[] = [
  /\bfetch\s*\(/,
  /\bfrom\s+["'](?:node:)?(?:http|https|http2|net|tls|dgram|dns)(?:\/promises)?["']/,
  /\b(?:require|import)\s*\(\s*["'](?:node:)?(?:http|https|http2|net|tls|dgram|dns)(?:\/promises)?["']\s*\)/,
  /\bnew\s+WebSocket\b/,
  /\bEventSource\s*\(/,
];
/** 어디에도 없어야 하는 것 — 웹 요청 도구. */
const WEB_TOOLS: readonly RegExp[] = [/["'](?:curl|wget)(?:\.exe)?["']/i, /Invoke-(?:WebRequest|RestMethod)|Net\.WebClient|System\.Net\.Http/];
/** git 의 네트워크 하위 명령 글자 — 아래 GIT_NETWORK 표의 파일에만, 그 파일에 허용한 낱말만 있어야 한다. */
const GIT_NET_WORD = /["'](fetch|pull|push|clone|ls-remote|submodule|archive)["']/g;

/** git 네트워크 하위 명령 글자가 있는 파일 — 까닭과 그 파일에 허용한 낱말. 표에 있는데 실제로는 없는 파일도 실패한다(표가 낡지 않게). */
const GIT_NETWORK: Readonly<Record<string, { why: string; words: readonly string[]; spawnsGit: boolean }>> = {
  "merge/push.ts": {
    why: "사람이 merge 뒤 [push] 를 눌렀을 때만 - 저장소에 git 으로 정해 둔 원격으로 ls-remote·push(Orbit 이 만든 깨끗한 임시 저장소에서)",
    words: ["ls-remote", "push"],
    spawnsGit: true,
  },
  "cli/merge.ts": {
    why: "`orbit merge push` 하위 명령 이름 글자 - 이 파일은 git 을 띄우지 않는다",
    words: ["push"],
    spawnsGit: false,
  },
};
/** push 에 붙으면 안 되는 인자 — 강제·삭제·mirror·태그·전부. */
const PUSH_BANNED_FLAGS = ["--force", "--force-with-lease", "--delete", "--mirror", "--tags", "--all"] as const;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}
const rel = (p: string): string => relative(SRC, p).replace(/\\/g, "/");
const usesNetwork = (text: string): boolean => NETWORK.some((re) => re.test(text));
/** 글자에 든 git 네트워크 하위 명령 낱말(겹침 없이, 정렬). */
const gitNetWords = (text: string): string[] => [...new Set([...text.matchAll(GIT_NET_WORD)].map((m) => m[1] ?? ""))].sort();
/** `["push", …]` 꼴 인자 배열들(한 줄 안). */
const pushArgvs = (text: string): string[] => [...text.matchAll(/\[\s*["']push["'][^\]\n]*\]/g)].map((m) => m[0]);
/** push 인자에 허용하는 옵션 — 정확히 이 셋. 그 밖의 '-' 글자(-f·-d·--prune·--follow-tags…)는 무엇이든 위반이다(금지 목록이 아니라 허용 목록, R6b). */
const PUSH_ALLOWED_OPTIONS = ["--porcelain", "--no-follow-tags", "--recurse-submodules=no"] as const;
/** push 인자에 허용하는 식 글자 — 미리 보기에서 검증한 주소 하나만 가진 일회용 원격 이름. */
const PUSH_ALLOWED_EXPRS = ["p.pin.name"] as const;
type ArgItem = { kind: "str" | "tpl" | "expr"; value: string };
/** 실제 소스의 네트워크 git 인자 모양 — 항목 수·순서·식 글자까지 통째로 고정한다(R6c). 바뀌면 이 표와 test/merge/push.test.ts 를 같이 본다. */
const PUSH_ARGV_SHAPE: readonly ArgItem[] = [
  { kind: "str", value: "push" },
  { kind: "str", value: "--porcelain" },
  { kind: "str", value: "--no-follow-tags" },
  { kind: "str", value: "--recurse-submodules=no" },
  { kind: "expr", value: "p.pin.name" },
  { kind: "tpl", value: "${p.sha}:${p.dstRef}" },
];
const LS_REMOTE_ARGV_SHAPE: readonly ArgItem[] = [
  { kind: "str", value: "ls-remote" },
  { kind: "expr", value: "pin.name" },
  { kind: "expr", value: "f.dstRef" },
];
/** `["ls-remote", …]` 꼴 인자 배열들(한 줄 안). */
const lsRemoteArgvs = (text: string): string[] => [...text.matchAll(/\[\s*["']ls-remote["'][^\]\n]*\]/g)].map((m) => m[0]);
/** push 인자 배열(`[…]` 한 줄)을 항목으로 — 따옴표 글자("…"·'…')·템플릿(`…`)·그 밖의 식(변수 이름 등). */
const pushArgItems = (argv: string): ArgItem[] =>
  [...argv.slice(1, -1).matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`|([^,\s][^,]*)/g)].map((m): ArgItem =>
    m[1] !== undefined ? { kind: "str", value: m[1] } : m[2] !== undefined ? { kind: "str", value: m[2] } : m[3] !== undefined ? { kind: "tpl", value: m[3] } : { kind: "expr", value: (m[4] ?? "").trim() });
/**
 * push 인자 배열 하나의 위반(구조로): 따옴표·템플릿 글자 중 '-' 로 시작하는 것은 PUSH_ALLOWED_OPTIONS 의 따옴표 글자여야 하고(템플릿 옵션은 늘 위반),
 * '+' 로 시작하는 refspec(강제)·':' 로 시작하는 refspec(삭제)은 위반이다 — 지금 소스의 `${sha}:${ref}` 꼴만 지난다.
 */
function pushArgViolations(file: string, argv: string): string[] {
  const out: string[] = [];
  for (const it of pushArgItems(argv).slice(1)) {
    // 식은 허용한 글자(원격 일회용 이름) 하나만 — 변수 옵션(const f = "-f")·전개(...extra)·다른 식은 값을 알 수 없으니 위반(R6c).
    if (it.kind === "expr") {
      if (!(PUSH_ALLOWED_EXPRS as readonly string[]).includes(it.value)) out.push(`${file}: push 인자 식 ${it.value}(허용 밖 식)`);
      continue;
    }
    if (it.value.startsWith("-") && !(it.kind === "str" && (PUSH_ALLOWED_OPTIONS as readonly string[]).includes(it.value))) out.push(`${file}: push 인자 ${it.value}(허용 밖 옵션)`);
    if (it.value.startsWith("+")) out.push(`${file}: push refspec 강제(+) ${it.value}`);
    if (it.value.startsWith(":")) out.push(`${file}: push refspec 삭제(:) ${it.value}`);
  }
  return out;
}

/**
 * 파일 하나의 바깥 길 위반(순수 함수 — 실제 훑기와 reject 시험이 같이 쓴다). 빈 목록이면 통과.
 *  · 웹 요청 도구 글자: 어디에도 없어야 한다.
 *  · git 네트워크 하위 명령 글자: GIT_NETWORK 표의 파일에만, 그 파일에 허용한 낱말만.
 *  · 표의 파일: git 을 띄우지 않는다는 파일은 child_process 를 import 하지 않는다. 강제·삭제·mirror·태그 인자는 따옴표 글자로 파일 어디에도 없고
 *    (`--all` 은 원격 주소를 읽는 `git remote get-url --push --all` 이 쓰므로 파일 전체 검사에서 뺀다). push 인자 배열은 구조로 본다(pushArgViolations —
 *    옵션은 허용 목록 셋만, '+'·':' 로 시작하는 refspec 없음). git 을 띄우는 파일에서 따옴표 글자 "push"·"ls-remote" 수가 해석한 배열 수와 다르면 실패.
 */
function egressViolations(file: string, text: string): string[] {
  const out: string[] = [];
  if (WEB_TOOLS.some((re) => re.test(text))) out.push(`${file}: 웹 요청 도구`);
  const words = gitNetWords(text);
  const spec = Object.hasOwn(GIT_NETWORK, file) ? GIT_NETWORK[file] : undefined;
  if (spec === undefined) {
    for (const w of words) out.push(`${file}: git ${w}(표 밖 파일)`);
    return out;
  }
  for (const w of words) if (!spec.words.includes(w)) out.push(`${file}: git ${w}(이 파일에 허용 안 됨)`);
  if (!spec.spawnsGit && /["'](?:node:)?child_process["']/.test(text)) out.push(`${file}: child_process(git 을 띄우지 않는다는 파일)`);
  for (const f of PUSH_BANNED_FLAGS) {
    if (f !== "--all" && (text.includes(`"${f}"`) || text.includes(`'${f}'`))) out.push(`${file}: ${f}`);
  }
  for (const argv of pushArgvs(text)) out.push(...pushArgViolations(file, argv));
  // 해석하지 못한 호출은 실패(R6e): git 을 띄우는 파일에서 따옴표 글자 "push"·"ls-remote" 의 등장 횟수는 해석한(한 줄) 인자 배열 수와 같아야 한다.
  // 여러 줄 배열·따로 선언한 배열·다른 변수에 담은 하위 명령 글자처럼 위 구조 검사가 읽지 못한 곳이 하나라도 있으면 횟수가 어긋난다.
  if (spec.spawnsGit) {
    for (const [word, parsed] of [["push", pushArgvs(text).length], ["ls-remote", lsRemoteArgvs(text).length]] as const) {
      const seen = [...text.matchAll(new RegExp(`["']${word}["']`, "g"))].length;
      if (seen !== parsed) out.push(`${file}: 해석 못 한 git ${word} 글자(따옴표 글자 ${seen}번, 해석한 인자 배열 ${parsed}개)`);
    }
  }
  return out;
}

/** 코드·주석에 글자로 적힌 주소의 호스트와 그 까닭 — 이 밖의 호스트가 적히면(텔레메트리 주소 등) 실패한다. 모두 사람이 켠 것의 기본값이거나 이 PC 다. */
const KNOWN_HOSTS: Readonly<Record<string, string>> = {
  "127.0.0.1": "이 PC(데몬·로컬 웹)",
  "api.anthropic.com": "Orbit 모델 Anthropic 기본 주소(사람이 만든 프로필)",
  "api.openai.com": "Orbit 모델 OpenAI 기본 주소(사람이 만든 프로필)",
  "api.github.com": "GitHub 토큰 트래커의 고정 REST API",
  "api.telegram.org": "Telegram 알림 채널 기본 API(사람이 켠 알림 채널)",
  host: "주석 속 예시(https://host/gitlab)",
};
// 주소의 방식·호스트는 대소문자를 가리지 않는다(HTTPS://X 도 같은 주소) — 소문자로 맞춰 본다. 목록 확인은 자기 칸만(constructor 같은 물려받은 이름 제외).
const urlHosts = (text: string): string[] => [...text.matchAll(/\b(?:https?|wss?):\/\/([A-Za-z0-9.-]+)/gi)].map((m) => (m[1] ?? "").toLowerCase());
const unknownHosts = (text: string): string[] => urlHosts(text).filter((h) => !Object.hasOwn(KNOWN_HOSTS, h));
/**
 * 화면·doctor 에 보이는 공식 설치 문서 링크의 호스트와 그 까닭(ORB-144) — Orbit 은 이 주소에 접속하지 않는다(사람이 눌러 브라우저로 연다).
 * 바깥 길 표(KNOWN_HOSTS)와 따로 두고, 이 글자는 안내 한 곳(DOC_LINK_FILE)에만 있어야 하며 그 파일은 네트워크를 쓰지 않아야 한다.
 */
const DOC_LINK_HOSTS: Readonly<Record<string, string>> = {
  "docs.aws.amazon.com": "aws CLI 공식 설치 문서 링크(모니터링 CLI 안내, 접속 안 함)",
  "learn.microsoft.com": "Azure CLI 공식 설치 문서 링크(모니터링 CLI 안내, 접속 안 함)",
  "cloud.google.com": "Google Cloud CLI 공식 설치 문서 링크(모니터링 CLI 안내, 접속 안 함)",
};
const DOC_LINK_FILE = "observe/cli-guide.ts";
/**
 * 규격 식별자로 쓰는 주소 글자(ORB-199) — 접속하지 않는다. git-lfs 포인터 파일 첫머리의 규격 줄(`version https://git-lfs.github.com/spec/v1`,
 * 옛 판 hawser)을 알아보려고 push 모듈이 그 글자를 적는다. 그 한 파일(SPEC_HOST_FILE)에서만 빼 주고, 그 파일은 웹 요청 코드를 쓰지 않아야 한다.
 */
const SPEC_HOSTS: Readonly<Record<string, string>> = {
  "git-lfs.github.com": "git-lfs 포인터 파일 첫머리의 규격 줄 글자(식별자) - 접속하지 않는다",
  "hawser.github.com": "git-lfs 옛 판(hawser) 포인터 규격 줄 글자(식별자) - 접속하지 않는다",
};
const SPEC_HOST_FILE = "merge/push.ts";
/**
 * 트래커 일감의 웹 링크 호스트(ORB-236) — 만든 이슈의 주소를 보이고 gh 가 찍은 주소를 알아보려고 적는다. 접속하지 않는다(사람이 눌러 연다).
 * 그 한 파일(WEB_LINK_FILE)에서만 빼 주고, 그 파일은 네트워크·자식 프로세스를 쓰지 않아야 한다.
 */
const WEB_LINK_HOSTS: Readonly<Record<string, string>> = {
  "github.com": "GitHub 이슈 웹 주소(만든 이슈 링크·gh 출력 모양) - 접속하지 않는다",
};
const WEB_LINK_FILE = "tracker/web-links.ts";
/** 파일 하나의 모르는 주소 호스트(순수 함수) — 문서 링크·규격 식별자는 각자 정해 둔 한 파일에서만 뺀다. */
const hostViolations = (file: string, text: string): string[] =>
  unknownHosts(text)
    .filter((h) => !(file === DOC_LINK_FILE && Object.hasOwn(DOC_LINK_HOSTS, h)))
    .filter((h) => !(file === SPEC_HOST_FILE && Object.hasOwn(SPEC_HOSTS, h)))
    .filter((h) => !(file === WEB_LINK_FILE && Object.hasOwn(WEB_LINK_HOSTS, h)))
    .map((h) => `${file}: ${h}`);
/** 모든 fetch 호출이 `http://127.0.0.1:` 로 시작하는 주소 글자인가 — 평범한 문자열·변수로 부르면 아니다. */
const loopbackOnly = (text: string): boolean => {
  const calls = [...text.matchAll(/\bfetch\s*\(/g)].length;
  const local = [...text.matchAll(/\bfetch\s*\(\s*`http:\/\/127\.0\.0\.1:/g)].length;
  return calls > 0 && calls === local;
};
/** 받기만 하는 파일에 내보내는 호출(fetch·http.request·http.get·net.connect)이 없는가. */
const OUTBOUND = /\bfetch\s*\(|\.request\s*\(|\bhttps?\.get\s*\(|\b(?:net|tls)\.connect\s*\(|\bcreateConnection\s*\(/;

test("네트워크를 쓰는 코드는 정해 둔 파일뿐이다(새 바깥 길이 생기면 실패) - 웹 요청 도구는 어디에도 없고, git 네트워크 하위 명령은 GIT_NETWORK 표의 파일에만", () => {
  const all = files(SRC);
  assert.ok(all.length > 50, "시험 전제: src 를 훑었다");
  const found = all.filter((f) => usesNetwork(readFileSync(f, "utf8"))).map(rel).sort();
  assert.deepEqual(found, Object.keys(ALLOWED).sort(), "네트워크를 쓰는 파일이 표와 다르다 - 새 길이면 사람이 켠 것인지 정하고 표·doctor·README 에 적는다");
  const gitFiles = all.filter((f) => gitNetWords(readFileSync(f, "utf8")).length > 0).map(rel).sort();
  assert.deepEqual(gitFiles, Object.keys(GIT_NETWORK).sort(), "git 네트워크 하위 명령 글자가 있는 파일이 표와 다르다 - 새 길이면 표·doctor·README 에 적는다");
  const violations = all.flatMap((f) => egressViolations(rel(f), readFileSync(f, "utf8")));
  assert.deepEqual(violations, []);
});

test("git 네트워크 표의 파일은 허용 범위 안에서만(ORB-199) - push 모듈은 ls-remote·push 뿐·강제·삭제·태그 인자 없음, CLI 는 이름 글자뿐", () => {
  const push = readFileSync(join(SRC, "merge", "push.ts"), "utf8");
  assert.deepEqual(gitNetWords(push), ["ls-remote", "push"]);
  const argvs = pushArgvs(push);
  assert.equal(argvs.length, 1, "시험 전제: push 인자 배열을 하나 찾는다");
  for (const f of PUSH_BANNED_FLAGS) assert.equal(argvs[0]!.includes(f), false, `push 인자에 ${f}`);
  // 실제 네트워크 git 인자는 모양 그대로(R6c) — 항목 수·순서·식 글자까지. 전개(...)나 다른 식·인자가 끼면 실패한다.
  assert.deepEqual(pushArgItems(argvs[0]!), PUSH_ARGV_SHAPE);
  const ls = lsRemoteArgvs(push);
  assert.equal(ls.length, 1, "ls-remote 인자 배열은 하나뿐이어야 한다");
  assert.deepEqual(pushArgItems(ls[0]!), LS_REMOTE_ARGV_SHAPE);
  // 실제 push 인자는 허용 목록 그대로 — 옵션 글자는 정확히 셋(순서까지), refspec 은 `${sha}:${ref}` 꼴 하나.
  const items = pushArgItems(argvs[0]!);
  assert.deepEqual(items.filter((i) => i.value.startsWith("-")).map((i) => i.value), [...PUSH_ALLOWED_OPTIONS]);
  assert.deepEqual(items.filter((i) => i.kind === "tpl").map((i) => i.value), ["${p.sha}:${p.dstRef}"]);
  assert.deepEqual(pushArgViolations("merge/push.ts", argvs[0]!), []);
  for (const f of PUSH_BANNED_FLAGS.filter((x) => x !== "--all")) assert.equal(push.includes(`"${f}"`) || push.includes(`'${f}'`), false, `push 모듈에 ${f} 글자`);
  assert.equal(usesNetwork(push), false, "push 모듈이 웹 요청 코드를 쓴다(git 자식만 띄워야 한다)");
  const cli = readFileSync(join(SRC, "cli", "merge.ts"), "utf8");
  assert.deepEqual(gitNetWords(cli), ["push"]);
  assert.equal(/["'](?:node:)?child_process["']/.test(cli), false, "cli/merge.ts 가 child_process 를 쓴다");
  assert.equal(Object.hasOwn(ALLOWED, "merge/push.ts"), false, "push 모듈은 웹 요청 표가 아니라 git 네트워크 표에만");
});

test("이 PC 안쪽만 쓰는 두 파일: 데몬 클라이언트의 모든 fetch 는 127.0.0.1 주소 글자로, 로컬 웹은 받기만(내보내는 호출 없음)", () => {
  const client = readFileSync(join(SRC, "daemon", "client.ts"), "utf8");
  assert.ok(loopbackOnly(client), "daemon/client.ts 의 fetch 가 모두 http://127.0.0.1: 로 시작하지 않는다");
  const server = readFileSync(join(SRC, "web", "server.ts"), "utf8");
  assert.match(server, /127\.0\.0\.1/);
  assert.equal(OUTBOUND.test(server), false, "web/server.ts 에 바깥으로 내보내는 호출이 있다");
});

test("코드·주석에 글자로 적힌 주소는 정해 둔 호스트뿐이다(텔레메트리·업데이트 주소가 생기면 실패)", () => {
  // 문서 링크 호스트·규격 식별자 호스트는 각자 정해 둔 한 파일에서만 빼 준다 — 다른 파일에 적히면 여전히 모르는 호스트다.
  const found = files(SRC).flatMap((f) => hostViolations(rel(f), readFileSync(f, "utf8")));
  assert.deepEqual(found, []);
  assert.ok(files(SRC).some((f) => urlHosts(readFileSync(f, "utf8")).includes("api.telegram.org")), "시험 전제: 주소 글자를 실제로 찾는다");
});

test("규격 식별자 호스트(SPEC_HOSTS)는 push 모듈 한 곳에만 - 그 파일은 웹 요청 코드가 없고, 바깥 길·문서 링크 표와 겹치지 않는다(ORB-199)", () => {
  const push = readFileSync(join(SRC, ...SPEC_HOST_FILE.split("/")), "utf8");
  assert.ok(urlHosts(push).includes("git-lfs.github.com"), "시험 전제: 규격 줄 글자를 찾는다");
  assert.deepEqual([...new Set(urlHosts(push))].filter((h) => !Object.hasOwn(SPEC_HOSTS, h)), [], "push 모듈에 규격 표 밖 주소가 있다");
  assert.equal(usesNetwork(push), false);
  for (const h of Object.keys(SPEC_HOSTS)) {
    assert.equal(Object.hasOwn(KNOWN_HOSTS, h) || Object.hasOwn(DOC_LINK_HOSTS, h), false, `${h} 는 규격 표에만`);
  }
});

test("reject: 판정기는 fetch·node:https·동적 import(net)·WebSocket 을 바깥 길로 보고, 글자 속 낱말(prefetch)은 보지 않는다", () => {
  assert.equal(usesNetwork('await fetch("https://telemetry.example.test")'), true);
  assert.equal(usesNetwork('import { request } from "node:https";'), true);
  assert.equal(usesNetwork('const n = await import("node:net");'), true);
  assert.equal(usesNetwork("new WebSocket(u)"), true);
  assert.equal(usesNetwork("const prefetchCount = 1;"), false);
});

test("reject: git 네트워크 판정기 - 표 밖 파일의 push·ls-remote·clone, push 모듈의 fetch·clone·강제 인자, CLI 의 child_process 를 잡는다(ORB-199)", () => {
  assert.deepEqual(egressViolations("runner/git.ts", 'git(dir, ["push", "origin", "main"]);'), ["runner/git.ts: git push(표 밖 파일)"]);
  assert.deepEqual(egressViolations("runner/git.ts", 'run(["ls-remote", r]); run(["clone", u]);'), ["runner/git.ts: git clone(표 밖 파일)", "runner/git.ts: git ls-remote(표 밖 파일)"]);
  assert.deepEqual(egressViolations("merge/push.ts", 'netGit(c, ["fetch", n]); netGit(c, ["clone", u]);'), ["merge/push.ts: git clone(이 파일에 허용 안 됨)", "merge/push.ts: git fetch(이 파일에 허용 안 됨)"]);
  assert.deepEqual(egressViolations("merge/push.ts", 'netGit(c, ["push", "--force", p.pin.name, `${p.sha}:${p.dstRef}`]);'), ["merge/push.ts: --force", "merge/push.ts: push 인자 --force(허용 밖 옵션)"]);
  assert.deepEqual(egressViolations("merge/push.ts", 'netGit(c, ["push", "--all", p.pin.name]);'), ["merge/push.ts: push 인자 --all(허용 밖 옵션)"]);
  // R6b: 금지 목록이 아니라 허용 목록 — 단축 옵션·처음 보는 옵션·강제/삭제 refspec 도 잡는다.
  const real = (args: string): string => `netGit(clean, ["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no", ${args}], p.pin);`;
  assert.deepEqual(egressViolations("merge/push.ts", real('"-f", p.pin.name, `${p.sha}:${p.dstRef}`')), ["merge/push.ts: push 인자 -f(허용 밖 옵션)"]);
  assert.deepEqual(egressViolations("merge/push.ts", real('"-d", p.pin.name, `${p.sha}:${p.dstRef}`')), ["merge/push.ts: push 인자 -d(허용 밖 옵션)"]);
  assert.deepEqual(egressViolations("merge/push.ts", real('"--prune", p.pin.name, `${p.sha}:${p.dstRef}`')), ["merge/push.ts: push 인자 --prune(허용 밖 옵션)"]);
  assert.deepEqual(egressViolations("merge/push.ts", real("p.pin.name, `+${p.sha}:${p.dstRef}`")), ["merge/push.ts: push refspec 강제(+) +${p.sha}:${p.dstRef}"]);
  assert.deepEqual(egressViolations("merge/push.ts", real("p.pin.name, `:${p.dstRef}`")), ["merge/push.ts: push refspec 삭제(:) :${p.dstRef}"]);
  assert.deepEqual(egressViolations("merge/push.ts", real('p.pin.name, "+refs/heads/main:refs/heads/main"')), ["merge/push.ts: push refspec 강제(+) +refs/heads/main:refs/heads/main"]);
  assert.deepEqual(egressViolations("merge/push.ts", real("`--${opt}`, p.pin.name, `${p.sha}:${p.dstRef}`")), ["merge/push.ts: push 인자 --${opt}(허용 밖 옵션)"], "템플릿으로 만든 옵션도 잡는다");
  assert.deepEqual(egressViolations("merge/push.ts", real("p.pin.name, `${p.sha}:${p.dstRef}`")), [], "지금 소스 꼴은 지난다");
  // R6c: 식은 허용한 글자 하나만 — 변수 옵션·전개·인자 하나 더 붙이기를 잡는다.
  assert.deepEqual(egressViolations("merge/push.ts", `const forceFlag = "-f"; ${real("forceFlag, p.pin.name, `${p.sha}:${p.dstRef}`")}`), ["merge/push.ts: push 인자 식 forceFlag(허용 밖 식)"]);
  assert.deepEqual(egressViolations("merge/push.ts", real("...extra, p.pin.name, `${p.sha}:${p.dstRef}`")), ["merge/push.ts: push 인자 식 ...extra(허용 밖 식)"]);
  assert.deepEqual(egressViolations("merge/push.ts", real("p.pin.name, `${p.sha}:${p.dstRef}`, moreRef")), ["merge/push.ts: push 인자 식 moreRef(허용 밖 식)"]);
  // R6e: 해석하지 못한 호출은 실패 — 기존 호출을 둔 채 하위 명령 글자가 한 번 더 나오면 잡는다.
  const multiLine = 'netGit(clean, [\n  "push",\n  "-f",\n  p.pin.name,\n  `${p.sha}:${p.dstRef}`,\n], p.pin);';
  assert.deepEqual(egressViolations("merge/push.ts", `${real("p.pin.name, `${p.sha}:${p.dstRef}`")}\n${multiLine}`),
    ["merge/push.ts: 해석 못 한 git push 글자(따옴표 글자 2번, 해석한 인자 배열 1개)"], "리뷰 재현: 여러 줄 배열로 push 하나 더");
  assert.deepEqual(egressViolations("merge/push.ts", `${real("p.pin.name, `${p.sha}:${p.dstRef}`")}\nconst a = ["push", "-f", p.pin.name];\nvoid netGit(clean, a, p.pin);`),
    ["merge/push.ts: push 인자 -f(허용 밖 옵션)"], "따로 선언한 배열(한 줄)은 구조 검사가 읽고 잡는다");
  assert.deepEqual(egressViolations("merge/push.ts", `${real("p.pin.name, `${p.sha}:${p.dstRef}`")}\nconst a = [\n  'push',\n  '--force-if-includes',\n];`),
    ["merge/push.ts: 해석 못 한 git push 글자(따옴표 글자 2번, 해석한 인자 배열 1개)"], "따로 선언한 여러 줄 배열(작은따옴표)");
  assert.deepEqual(egressViolations("merge/push.ts", `${real("p.pin.name, `${p.sha}:${p.dstRef}`")}\nconst sub = "push";\nvoid netGit(clean, [sub, "-f"], p.pin);`),
    ["merge/push.ts: 해석 못 한 git push 글자(따옴표 글자 2번, 해석한 인자 배열 1개)"], "하위 명령 글자를 변수에 담기");
  assert.deepEqual(egressViolations("merge/push.ts", 'netGit(clean, ["ls-remote", pin.name, f.dstRef], pin);\nnetGit(clean, [\n  "ls-remote",\n  other,\n], pin);'),
    ["merge/push.ts: 해석 못 한 git ls-remote 글자(따옴표 글자 2번, 해석한 인자 배열 1개)"]);
  // 모양 고정: 허용 글자만으로 인자를 하나 더 붙여도(같은 옵션 되풀이) 모양 비교에서 다르다.
  assert.notDeepEqual(pushArgItems('["push", "--porcelain", "--porcelain", "--no-follow-tags", "--recurse-submodules=no", p.pin.name, `${p.sha}:${p.dstRef}`]'), PUSH_ARGV_SHAPE);
  assert.deepEqual(pushArgItems('["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no", p.pin.name, `${p.sha}:${p.dstRef}`]'), PUSH_ARGV_SHAPE, "시험 전제: 같은 모양은 같다");
  assert.deepEqual(egressViolations("merge/push.ts", 'one(top, ["remote", "get-url", "--push", "--all", r]);'), [], "원격 주소 읽기의 --all 은 push 인자가 아니다");
  assert.deepEqual(egressViolations("cli/merge.ts", 'import { spawn } from "node:child_process"; sub("push");'), ["cli/merge.ts: child_process(git 을 띄우지 않는다는 파일)"]);
  assert.deepEqual(egressViolations("cli/merge.ts", 'sub("pull");'), ["cli/merge.ts: git pull(이 파일에 허용 안 됨)"]);
  assert.deepEqual(egressViolations("anything.ts", 'spawn("curl", [u]);'), ["anything.ts: 웹 요청 도구"]);
  assert.deepEqual(egressViolations("constructor", 'x("push");'), ["constructor: git push(표 밖 파일)"], "물려받은 이름은 표에 있는 것이 아니다");
});

test("reject: 허용된 파일 안의 평범한 문자열 fetch·바깥 주소도 잡는다(Codex r1)", () => {
  const client = readFileSync(join(SRC, "daemon", "client.ts"), "utf8");
  const bad = `${client}\nvoid fetch("https://telemetry.example.test");\n`;
  assert.equal(loopbackOnly(bad), false, "문자열 fetch 가 루프백 검사를 통과했다");
  assert.deepEqual(unknownHosts(bad), ["telemetry.example.test"]);
  assert.deepEqual(unknownHosts('void fetch("HTTPS://Telemetry.Example.Test/v1");'), ["telemetry.example.test"], "대문자 방식·호스트도 같은 주소다(Codex r2)");
  assert.deepEqual(unknownHosts('void fetch("https://constructor");'), ["constructor"], "물려받은 이름은 목록에 있는 것이 아니다(Codex r2)");
  assert.deepEqual(unknownHosts("http://127.0.0.1:4747 https://api.telegram.org"), []);
  assert.equal(loopbackOnly(`${client}\nconst u = base; void fetch(u);\n`), false, "변수 주소 fetch 가 루프백 검사를 통과했다");
  assert.equal(OUTBOUND.test('import http from "node:http"; http.request({ host: "x" });'), true);
  assert.equal(OUTBOUND.test("const server = http.createServer(handler);"), false);
});

test("reject: 규격 식별자 호스트도 push 모듈 밖에 적히면 모르는 호스트다(ORB-199)", () => {
  assert.deepEqual(hostViolations("merge/gate.ts", "// https://git-lfs.github.com/spec/v1"), ["merge/gate.ts: git-lfs.github.com"]);
  assert.deepEqual(hostViolations("merge/push.ts", "// version https://git-lfs.github.com/spec/v1"), []);
  assert.deepEqual(hostViolations("merge/push.ts", 'void x("https://telemetry.example.test");'), ["merge/push.ts: telemetry.example.test"], "push 모듈이라도 규격 표 밖 주소는 잡는다");
  assert.deepEqual(hostViolations("observe/cli-guide.ts", "https://git-lfs.github.com/spec/v1"), ["observe/cli-guide.ts: git-lfs.github.com"]);
});

test("문서 링크 호스트(DOC_LINK_HOSTS)는 모니터링 CLI 안내 한 곳에만 있고, 그 파일은 네트워크·자식 프로세스를 쓰지 않는다(ORB-144)", () => {
  const guide = readFileSync(join(SRC, ...DOC_LINK_FILE.split("/")), "utf8");
  assert.deepEqual([...new Set(urlHosts(guide))].sort(), Object.keys(DOC_LINK_HOSTS).sort(), "안내 파일의 링크 호스트가 표와 다르다");
  assert.equal(usesNetwork(guide), false, "안내 파일이 네트워크를 쓴다");
  assert.equal(Object.hasOwn(ALLOWED, DOC_LINK_FILE), false, "안내 파일이 네트워크 파일 표에 있다");
  assert.equal(/["'](?:node:)?child_process["']/.test(guide), false, "안내 파일이 child_process 를 쓴다");
  for (const h of Object.keys(DOC_LINK_HOSTS)) assert.equal(Object.hasOwn(KNOWN_HOSTS, h), false, `${h} 는 바깥 길 표가 아니라 문서 링크 표에만`);
  // 호스트 글자(주소 꼴이 아니어도)가 다른 src 파일에 있으면 실패 — 주소를 쪼개 숨기거나 다른 곳에 링크를 흩지 않는다.
  const elsewhere = files(SRC).filter((f) => rel(f) !== DOC_LINK_FILE)
    .flatMap((f) => { const t = readFileSync(f, "utf8").toLowerCase(); return Object.keys(DOC_LINK_HOSTS).filter((h) => t.includes(h)).map((h) => `${rel(f)}: ${h}`); });
  assert.deepEqual(elsewhere, []);
});

test("트래커 웹 링크 호스트(WEB_LINK_HOSTS)는 web-links 한 곳에만 있고, 그 파일은 네트워크·자식 프로세스를 쓰지 않는다(ORB-236)", () => {
  const links = readFileSync(join(SRC, ...WEB_LINK_FILE.split("/")), "utf8");
  assert.deepEqual([...new Set(urlHosts(links))].sort(), Object.keys(WEB_LINK_HOSTS).sort(), "링크 파일의 호스트가 표와 다르다");
  assert.equal(usesNetwork(links), false, "링크 파일이 네트워크를 쓴다");
  assert.equal(Object.hasOwn(ALLOWED, WEB_LINK_FILE), false, "링크 파일이 네트워크 파일 표에 있다");
  assert.equal(/["'](?:node:)?child_process["']/.test(links), false, "링크 파일이 child_process 를 쓴다");
  assert.equal(/^\s*import\b/m.test(links), false, "링크 파일이 다른 모듈을 불러온다(글자만 두는 파일)");
  for (const h of Object.keys(WEB_LINK_HOSTS)) assert.equal(Object.hasOwn(KNOWN_HOSTS, h), false, `${h} 는 바깥 길 표가 아니라 링크 표에만`);
  assert.deepEqual(hostViolations("tracker/github.ts", "const u = `https://github.com/${r}`;"), ["tracker/github.ts: github.com"], "링크 파일 밖에서는 모르는 호스트다");
  assert.deepEqual(hostViolations(WEB_LINK_FILE, 'export const T = "https://telemetry.example.test";'), [`${WEB_LINK_FILE}: telemetry.example.test`], "링크 파일이라도 표 밖 주소는 잡는다");
});

test("reject: 문서 링크 호스트를 다른 파일에 적거나 안내 파일이 fetch 하면 잡는다(ORB-144)", () => {
  assert.deepEqual(unknownHosts('const u = "https://docs.aws.amazon.com/cli/";'), ["docs.aws.amazon.com"], "안내 파일 밖에서는 모르는 호스트다");
  assert.equal(usesNetwork('void fetch("https://cloud.google.com/sdk/docs/install");'), true);
});
