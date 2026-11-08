// 바깥으로 나가는 코드의 자리(ORB-17) — Orbit 이 네트워크를 쓰는 곳은 아래 표의 파일뿐이다. 새 파일이 바깥에 닿으면(텔레메트리·업데이트 확인 등)
// 이 시험이 실패한다 — 그 길이 사람이 켠 것인지 정하고 표·`orbit doctor` 의 "바깥으로 보낼 수 있는 곳"·README 에 같이 적어야 통과한다.
// 그 밖의 바깥 도구(gh·ssh·docker·두뇌 CLI)는 사람이 만든 설정(트래커·실행 장소·두뇌)으로만 띄우고 doctor 가 목록에 보인다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

/** 네트워크를 쓰는 파일과 그 까닭 — 이 밖에는 없어야 한다. */
const ALLOWED: Readonly<Record<string, string>> = {
  "deploy/transport.ts": "사람이 고정한 Jenkins HTTPS 또는 소유한 loopback SSH 터널만",
  "observe/deploy-tunnel.ts": "사용자가 등록한 SSH 원천의 loopback 포트 예약만",
  "brains/orbit.ts": "Orbit 두뇌 — 사람이 만든 프로필의 모델 API 로만",
  "gateway/http.ts": "알림 창구 — 사람이 켠 창구로만",
  "tracker/gitlab.ts": "GitLab 트래커 — 사람이 붙인 트래커로만",
  "tracker/jira.ts": "Jira Cloud 트래커 — 사람이 붙인 사이트로만, 읽기 요청만",
  "tracker/github-rest.ts": "GitHub 토큰 트래커 — 사람이 붙인 저장소, api.github.com 에만",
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
/** 어디에도 없어야 하는 것 — 웹 요청 도구와 git 의 네트워크 하위 명령. */
const NEVER: readonly RegExp[] = [/["'](?:curl|wget)(?:\.exe)?["']/i, /Invoke-(?:WebRequest|RestMethod)|Net\.WebClient|System\.Net\.Http/, /["'](?:fetch|pull|push|clone|ls-remote|submodule|archive)["']/];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}
const rel = (p: string): string => relative(SRC, p).replace(/\\/g, "/");
const usesNetwork = (text: string): boolean => NETWORK.some((re) => re.test(text));

/** 코드·주석에 글자로 적힌 주소의 호스트와 그 까닭 — 이 밖의 호스트가 적히면(텔레메트리 주소 등) 실패한다. 모두 사람이 켠 것의 기본값이거나 이 PC 다. */
const KNOWN_HOSTS: Readonly<Record<string, string>> = {
  "127.0.0.1": "이 PC(데몬·로컬 웹)",
  "api.anthropic.com": "Orbit 두뇌 Anthropic 기본 주소(사람이 만든 프로필)",
  "api.openai.com": "Orbit 두뇌 OpenAI 기본 주소(사람이 만든 프로필)",
  "api.github.com": "GitHub 토큰 트래커의 고정 REST API",
  "api.telegram.org": "Telegram 창구 기본 API(사람이 켠 창구)",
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
  "docs.aws.amazon.com": "aws CLI 공식 설치 문서 링크(관측 CLI 안내, 접속 안 함)",
  "learn.microsoft.com": "Azure CLI 공식 설치 문서 링크(관측 CLI 안내, 접속 안 함)",
  "cloud.google.com": "Google Cloud CLI 공식 설치 문서 링크(관측 CLI 안내, 접속 안 함)",
};
const DOC_LINK_FILE = "observe/cli-guide.ts";
/** 모든 fetch 호출이 `http://127.0.0.1:` 로 시작하는 주소 글자인가 — 평범한 문자열·변수로 부르면 아니다. */
const loopbackOnly = (text: string): boolean => {
  const calls = [...text.matchAll(/\bfetch\s*\(/g)].length;
  const local = [...text.matchAll(/\bfetch\s*\(\s*`http:\/\/127\.0\.0\.1:/g)].length;
  return calls > 0 && calls === local;
};
/** 받기만 하는 파일에 내보내는 호출(fetch·http.request·http.get·net.connect)이 없는가. */
const OUTBOUND = /\bfetch\s*\(|\.request\s*\(|\bhttps?\.get\s*\(|\b(?:net|tls)\.connect\s*\(|\bcreateConnection\s*\(/;

test("네트워크를 쓰는 코드는 정해 둔 파일뿐이다(새 바깥 길이 생기면 실패) — 웹 요청 도구·git 네트워크 하위 명령은 어디에도 없다", () => {
  const all = files(SRC);
  assert.ok(all.length > 50, "시험 전제: src 를 훑었다");
  const found = all.filter((f) => usesNetwork(readFileSync(f, "utf8"))).map(rel).sort();
  assert.deepEqual(found, Object.keys(ALLOWED).sort(), "네트워크를 쓰는 파일이 표와 다르다 — 새 길이면 사람이 켠 것인지 정하고 표·doctor·README 에 적는다");
  const never = all.flatMap((f) => (NEVER.some((re) => re.test(readFileSync(f, "utf8"))) ? [rel(f)] : []));
  assert.deepEqual(never, []);
});

test("이 PC 안쪽만 쓰는 두 파일: 데몬 클라이언트의 모든 fetch 는 127.0.0.1 주소 글자로, 로컬 웹은 받기만(내보내는 호출 없음)", () => {
  const client = readFileSync(join(SRC, "daemon", "client.ts"), "utf8");
  assert.ok(loopbackOnly(client), "daemon/client.ts 의 fetch 가 모두 http://127.0.0.1: 로 시작하지 않는다");
  const server = readFileSync(join(SRC, "web", "server.ts"), "utf8");
  assert.match(server, /127\.0\.0\.1/);
  assert.equal(OUTBOUND.test(server), false, "web/server.ts 에 바깥으로 내보내는 호출이 있다");
});

test("코드·주석에 글자로 적힌 주소는 정해 둔 호스트뿐이다(텔레메트리·업데이트 주소가 생기면 실패)", () => {
  // 문서 링크 호스트는 안내 한 곳에서만 빼 준다 — 다른 파일에 적히면 여전히 모르는 호스트다.
  const found = files(SRC).flatMap((f) => unknownHosts(readFileSync(f, "utf8"))
    .filter((h) => !(rel(f) === DOC_LINK_FILE && Object.hasOwn(DOC_LINK_HOSTS, h))).map((h) => `${rel(f)}: ${h}`));
  assert.deepEqual(found, []);
  assert.ok(files(SRC).some((f) => urlHosts(readFileSync(f, "utf8")).includes("api.telegram.org")), "시험 전제: 주소 글자를 실제로 찾는다");
});

test("reject: 판정기는 fetch·node:https·동적 import(net)·WebSocket 을 바깥 길로 보고, 글자 속 낱말(prefetch)은 보지 않는다", () => {
  assert.equal(usesNetwork('await fetch("https://telemetry.example.test")'), true);
  assert.equal(usesNetwork('import { request } from "node:https";'), true);
  assert.equal(usesNetwork('const n = await import("node:net");'), true);
  assert.equal(usesNetwork("new WebSocket(u)"), true);
  assert.equal(usesNetwork("const prefetchCount = 1;"), false);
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

test("문서 링크 호스트(DOC_LINK_HOSTS)는 관측 CLI 안내 한 곳에만 있고, 그 파일은 네트워크·자식 프로세스를 쓰지 않는다(ORB-144)", () => {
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

test("reject: 문서 링크 호스트를 다른 파일에 적거나 안내 파일이 fetch 하면 잡는다(ORB-144)", () => {
  assert.deepEqual(unknownHosts('const u = "https://docs.aws.amazon.com/cli/";'), ["docs.aws.amazon.com"], "안내 파일 밖에서는 모르는 호스트다");
  assert.equal(usesNetwork('void fetch("https://cloud.google.com/sdk/docs/install");'), true);
});
