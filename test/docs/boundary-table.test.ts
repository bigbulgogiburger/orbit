// 공개 데이터 경계표(docs/data-boundary/boundary-table.md)가 표 모양·칸 단위 근거·금지어 규칙을 지키는지 본다.
// 검사 함수는 실제 표와, 실제 표를 메모리에서 한 곳만 망가뜨린 사본 양쪽에 쓴다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const TABLE = readFileSync(new URL("../../docs/data-boundary/boundary-table.md", import.meta.url), "utf8");

const SECTIONS = ["scope", "local", "agent", "host", "tls", "outbound", "not-yet", "protection", "update"] as const;
const SUBJECT_SECTIONS = ["local", "agent", "host", "tls", "outbound"] as const;
const OUTBOUND_SUBJECTS = ["Telegram", "Slack", "일반 webhook", "ssh 실행 장소", "docker 실행 장소"];
const HEADER = "| 무엇 | 누가 보나 | 보이는 필드 | 저장 여부·기간 | 키 위치 | 근거 |";
const NOT_YET = "아직 없음 — 만들기 전 이 표를 먼저 갱신";

// ── 작은 검사 함수 (내보내지 않음) ──────────────────────────────

/** 표식 `<!-- sec:name -->` 부터 다음 `<!-- sec:` 표식 앞까지. 없으면 "". */
function section(text: string, name: string): string {
  const marker = `<!-- sec:${name} -->`;
  const start = text.indexOf(marker);
  if (start < 0) return "";
  const next = text.indexOf("<!-- sec:", start + marker.length);
  return text.slice(start, next < 0 ? text.length : next);
}

/** 구분 행은 모든 칸이 `---`·`:---:` 꼴이다. 첫 칸만 `---` 로 시작하는 데이터 행은 구분 행이 아니다. */
const isSeparator = (line: string) => splitRow(line).every((c) => /^:?-{3,}:?$/.test(c));

/**
 * 표 본문: 구분 행(파이프가 든 줄) 뒤에서 첫 빈 줄 앞까지. GFM 처럼 선행 파이프가 없어도, 1~3칸 들여써도 행이다
 * (4칸 이상·탭은 숨김 검사가 막는다). 구분 행이 없으면 표가 아니라 본문도 없다.
 */
function bodyLines(sec: string): string[] {
  const lines = sec.split("\n").map((l) => l.trim());
  const sep = lines.findIndex((l) => l.includes("|") && isSeparator(l));
  if (sep < 0) return [];
  const body: string[] = [];
  for (let i = sep + 1; i < lines.length && lines[i] !== ""; i++) body.push(lines[i] ?? "");
  return body;
}

/** 표의 데이터 행 원문(머리·구분 행 제외). */
const rowLines = bodyLines;

/** 이스케이프된 파이프(`\|`)는 칸 경계가 아니다. */
function splitRow(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return inner.replace(/\\\|/g, "\u0000").split("|").map((c) => c.replace(/\u0000/g, "\\|").trim());
}

/** 표의 데이터 행을 칸 배열로. */
function rows(sec: string): string[][] {
  return rowLines(sec).map(splitRow);
}

const joinRow = (cells: string[]) => `| ${cells.join(" | ")} |`;

/** 표식 9개가 각각 정확히 한 번, 선언한 순서대로 있고 알 수 없는 표식이 없어야 한다(중복 표식은 절을 둘로 쪼개 뒤쪽 행을 검사에서 뺀다). */
function missingSections(text: string): string[] {
  const problems: string[] = [];
  let last = -1;
  for (const s of SECTIONS) {
    const marker = `<!-- sec:${s} -->`;
    const count = text.split(marker).length - 1;
    if (count === 0) problems.push(`sec:${s}`);
    else if (count > 1) problems.push(`중복 sec:${s}`);
    else {
      const at = text.indexOf(marker);
      if (at < last) problems.push(`순서 sec:${s}`);
      last = at;
    }
  }
  for (const m of text.match(/<!-- sec:[a-z-]+ -->/g) ?? []) {
    if (!SECTIONS.some((s) => m === `<!-- sec:${s} -->`)) problems.push(`알 수 없는 표식 ${m}`);
  }
  return problems;
}

function missingVersions(text: string): string[] {
  const scope = section(text, "scope");
  const want: [string, RegExp][] = [
    ["Claude Code", /Claude Code [0-9]+\.[0-9]+/],
    ["Codex CLI", /Codex CLI [0-9]+\.[0-9]+/],
    ["GitHub REST API", /GitHub REST API [0-9]{4}-[0-9]{2}-[0-9]{2}/],
    ["GitLab API", /GitLab API v[0-9]+/],
  ];
  return want.filter(([, re]) => !re.test(scope)).map(([name]) => name);
}

function missingSubjects(text: string, sec: string, names: string[]): string[] {
  const subjects = rows(section(text, sec)).map((c) => c[0] ?? "");
  return names.filter((n) => !subjects.some((s) => s.startsWith(n)));
}

const isBlank = (cell: string | undefined) => cell === undefined || /^-*$/.test(cell.trim());

/** 보이는 필드(2)·저장(3)·키 위치(4) 칸 중 하나라도 비었거나 `-` 뿐인 행. */
function emptyCellRows(text: string, sec: string): string[] {
  return rows(section(text, sec))
    .filter((c) => isBlank(c[2]) || isBlank(c[3]) || isBlank(c[4]))
    .map((c) => c[0] ?? "");
}

/** 열 개수가 expected 가 아닌 행(칸이 밀렸거나 파이프가 섞인 행). */
function badColumnRows(text: string, sec: string, expected: number): string[] {
  return rows(section(text, sec))
    .filter((c) => c.length !== expected)
    .map((c) => c[0] ?? "");
}

const DATE = "20[0-9]{2}-[0-9]{2}-[0-9]{2}";
const LINK = "\\[[^\\]]+\\]\\(https://[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+(?:/[^)\\s]*)?\\)";
// 미확인 사유는 한글·영문·숫자가 4자 이상이어야 한다("미확인 - !"·"미확인 - ㅇㅇ" 같은 빈 사유 거부).
const SINGLE = new RegExp(
  `^(?:공식 문서 ${LINK}(?: · ${LINK})* \\((${DATE}) 확인\\)|실측 \\((${DATE})\\)|미확인 — (?:[^가-힣A-Za-z0-9]*[가-힣A-Za-z0-9]){4})`,
);
const PER_CELL = /^필드: (.+?) ; 저장: (.+?) ; 키: (.+)$/;

/** 달력에 있는 날짜인가(2026-02-31·2026-99-99 거부). */
function realDate(d: string): boolean {
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(d);
}

/** 근거 한 덩어리(3종 중 하나로 시작)가 규칙에 맞고 확인일이 실제 날짜이며 HTML 표기(`<`·`>`·`&`)가 없는가. */
function singleOk(part: string): boolean {
  const m = SINGLE.exec(part.trim());
  const date = m?.[1] ?? m?.[2];
  return m !== null && !/[<>&]/.test(part) && (date === undefined || realDate(date));
}

/** 근거 칸 규칙 1(단일)·2(칸별 - 라벨 3개 모두, 각 근거가 3종으로 시작) 중 하나에 맞는가. */
function evidenceOk(cell: string, allowPerCell = true): boolean {
  const ev = cell.trim();
  if (allowPerCell && ev.startsWith("필드:")) {
    const m = PER_CELL.exec(ev);
    return m !== null && [m[1], m[2], m[3]].every((part) => singleOk(part ?? ""));
  }
  return singleOk(ev);
}

/** 근거 칸(마지막 칸)이 규칙에 맞지 않는 행. */
function badEvidenceRows(text: string, sec: string): string[] {
  return rows(section(text, sec))
    .filter((c) => !evidenceOk(c[c.length - 1] ?? ""))
    .map((c) => c[0] ?? "");
}

/** 1인 repo 보호 표: 막는다·못 막는다 행이 각각 1개 이상, 모든 행 근거가 단일 형식. */
function protectionProblems(text: string): string[] {
  const rs = rows(section(text, "protection"));
  const problems: string[] = [];
  if (!rs.some((c) => c[1] === "막는다")) problems.push("막는다 행 없음");
  if (!rs.some((c) => c[1] === "못 막는다")) problems.push("못 막는다 행 없음");
  for (const c of rs) {
    if (c[1] !== "막는다" && c[1] !== "못 막는다") problems.push(`막는가 칸 이상: ${c[0]}`);
    if (!evidenceOk(c[2] ?? "", false)) problems.push(`근거 이상: ${c[0]}`);
  }
  return problems;
}

const PROMISE_LINE = "약속: Orbit 서버는 공용 GitHub App 키를 갖지 않는다.";

// '아직 없는 주체' 절은 줄 단위로 고정한다. 새 주체를 만들 때는 표를 먼저 고치고 이 목록도 같이 고친다(갱신 규칙 5).
// Telegram 은 v2 에서 표(⑤절)로 옮겼다 - 이 절에 다시 나타나면 실패한다.
const NOT_YET_LINES = [
  "## 아직 없는 주체",
  `- 중계 서버 — ${NOT_YET}`,
  "메신저(Telegram·Slack·일반 webhook)에 무엇이 보이는지는 ⑤절 표에 적었다.",
  PROMISE_LINE,
];

/** 절의 줄이 정해진 목록과 같고, 문서 전체에서 'GitHub App' 이 든 줄은 약속 줄 하나뿐이어야 한다(철회·반대 문장을 덧붙이면 실패). */
function promiseProblems(text: string): string[] {
  const lines = section(text, "not-yet")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("<!-- sec:"));
  const problems: string[] = [];
  if (lines.join("\n") !== NOT_YET_LINES.join("\n")) problems.push("sec:not-yet 의 줄이 정해진 목록과 다르다");
  const appLines = text.split("\n").filter((l) => l.includes("GitHub App"));
  if (appLines.length !== 1 || appLines[0]?.trim() !== PROMISE_LINE) problems.push("'GitHub App' 이 든 줄은 약속 줄 하나뿐이어야 한다");
  return problems;
}

const CARD_WHO = "호스트 저장소 읽기 권한자(공개 저장소면 누구나)";
const CARD_DEFAULT = "기본 = 없음(호스트로 아무것도 안 나감)";
const CARD_OPTION = "선택 = 숨김/제목/요약 3단계(프로젝트별, 실제 카드 예시를 보고 고름)";
const CARD_FIELD = `${CARD_DEFAULT}. ${CARD_OPTION}`;
const CARD_STORE = "호스트가 보관(코멘트 편집·삭제 이력 규칙은 위 GitHub·GitLab 행을 따른다)";

/** 결정 카드 행: 누가 보나·보이는 필드·저장 세 칸이 정해진 문장과 같다(부정·덧붙임 거부). */
function cardProblems(text: string): string[] {
  const cards = rows(section(text, "host")).filter((c) => (c[0] ?? "").includes("결정 카드"));
  if (cards.length === 0) return ["결정 카드 행 없음"];
  const problems: string[] = [];
  for (const c of cards) {
    if (c[1] !== CARD_WHO) problems.push("누가 보나가 정해진 문장과 다르다");
    if (c[2] !== CARD_FIELD) problems.push("보이는 필드가 정해진 문장과 다르다");
    if (c[3] !== CARD_STORE) problems.push("저장 칸이 정해진 문장과 다르다");
  }
  return problems;
}

const PROTECTION_HEADER = "| 무엇 | 막는가 | 근거 |";
const BLOCK_START = /^(?:>|[-*+]\s|[0-9]+[.)]\s|#{1,6}\s)/;

/**
 * 표마다 머리 행 바로 아래에 열 수가 맞는 구분 행이 있고, 본문이 1행 이상이며, 그 절의 다른 파이프 줄이
 * 표 밖(머리 앞·본문 뒤 - 빈 줄로 떨어져 나간 행)에 없어야 한다. 아니면 표로 렌더링되지 않거나 행이 검사에서 빠진다.
 */
function tableProblems(text: string): string[] {
  const tables: [string, string, number][] = [...SUBJECT_SECTIONS.map((s): [string, string, number] => [s, HEADER, 6]), ["protection", PROTECTION_HEADER, 3]];
  const problems: string[] = [];
  for (const [sec, header, n] of tables) {
    const body = section(text, sec);
    const lines = body.split("\n").map((l) => l.trim());
    const h = lines.indexOf(header);
    const sep = lines[h + 1] ?? "";
    const end = h + 2 + bodyLines(body).length;
    const stray = lines.some((l, i) => l.includes("|") && (i < h || i >= end));
    const otherBlock = bodyLines(body).some((l) => BLOCK_START.test(l)); // 인용문·목록·제목으로 바뀐 줄은 표 행이 아니다
    if (h < 0 || !isSeparator(sep) || splitRow(sep).length !== n || end === h + 2 || stray || otherBlock) problems.push(`sec:${sec}`);
  }
  return problems;
}

/**
 * 표를 가리거나 화면과 다르게 보이게 하는 표기: 표식 말고 HTML 주석, 코드 블록 울타리, 줄 머리의 HTML 줄(HTML 블록),
 * 표 안의 HTML 태그, HTML 엔티티, 4칸 이상 들여쓴 표 줄(코드 블록). 이 표는 순수 Markdown 만 쓴다.
 */
function hiddenProblems(text: string): string[] {
  const rest = text.replace(/<!-- sec:[a-z-]+ -->/g, "");
  const problems: string[] = [];
  if (rest.includes("<!--") || rest.includes("-->")) problems.push("표식이 아닌 HTML 주석");
  if (/^\s*(?:```|~~~)/m.test(rest)) problems.push("코드 블록 울타리");
  if (/^[ \t]*</m.test(rest)) problems.push("줄 머리의 HTML");
  if (/<\/?(?:br|pre|code|span|div|a|img|script|style|table|tr|td|th|b|i|em|strong|details|summary|p)\b[^>]*>/i.test(rest)) problems.push("HTML 태그");
  if (/&(?:#[0-9]+|#x[0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]*);/.test(rest)) problems.push("HTML 엔티티");
  if (/^(?:[ \t]*\t[ \t]*| {4,})\|/m.test(rest)) problems.push("4칸 이상(또는 탭이 든) 들여쓴 표 줄"); // 탭이 든 들여쓰기는 뒤에 공백이 와도 4칸 이상이다
  return problems;
}

// 사용자 경로는 드라이브 문자 + Users(백슬래시·슬래시 모두), UNC 공유(\\호스트\C$\Users·\\호스트\Users),
// /home/<이름>, /Users/<이름> 을 잡는다. 이름은 ASCII 로 한정하지 않는다(한글 사용자명).
const FORBIDDEN =
  /수리엔|스탠리|surien|stanley|DB ?Inc|zscaler|netskope|forcepoint|fortinet|fortigate|palo ?alto|symantec|bluecoat|workers\.cloudflare\.com|[A-Za-z]:[\\/]+Users[\\/]|[\\/]{2,}[^\\/\s]+[\\/]+(?:[A-Za-z]\$[\\/]+)?Users[\\/]|\/home\/[^\s/]|\/Users\/[^\s/]/gi;
const IPV4 = /[0-9]{1,3}(\.[0-9]{1,3}){3}/g;

/** 회사·고객 이름, TLS 장비 제품명, PC 실측 흔적. 루프백 127.x 는 뺀다. 강조(`*`)·백틱·취소선(`~`)으로 단어를 쪼갠 표기도 잡으려고 그것들을 뗀 글에 건다. */
function forbiddenHits(text: string): string[] {
  const plain = text.replace(/[*`~]/g, "");
  const words = plain.match(FORBIDDEN) ?? [];
  const ips = (plain.match(IPV4) ?? []).filter((ip) => !ip.startsWith("127."));
  return [...words, ...ips];
}

/** 원본에 `from` 이 있어야만 바꾼다(조용한 무변경 금지). */
function replaceOnce(text: string, from: string, to: string): string {
  assert.ok(from.length > 0 && text.includes(from), `망가뜨릴 대상이 원본에 없음: ${from.slice(0, 60)}`);
  return text.replace(from, () => to);
}

/** 절 안에서 조건에 맞는 데이터 행을 모두 지운 사본. */
function dropRows(text: string, sec: string, pred: (cells: string[]) => boolean): string {
  const body = section(text, sec);
  const targets = rowLines(body).filter((l) => pred(splitRow(l)));
  assert.ok(targets.length > 0, `지울 행이 없음: sec:${sec}`);
  const kept = body.split("\n").filter((l) => !targets.includes(l.trim())).join("\n");
  return replaceOnce(text, body, kept);
}

/** 절의 n 번째 데이터 행의 칸 하나를 바꾼 사본. */
function editCell(text: string, sec: string, n: number, col: number, value: string): string {
  const line = rowLines(section(text, sec))[n];
  assert.ok(line !== undefined, `sec:${sec} 에 ${n} 번째 행 없음`);
  const cells = splitRow(line);
  const idx = col < 0 ? cells.length + col : col;
  cells[idx] = value;
  return replaceOnce(text, line, joinRow(cells));
}

// ── 통과 케이스 16건 (실제 표) ──────────────────────────────────

test("필수 절 표식 9개가 모두 있다", () => {
  assert.deepEqual(missingSections(TABLE), []);
});

test("표 6개(5주체 + 보호)마다 머리 행 바로 아래에 열 수가 맞는 구분 행이 있다", () => {
  assert.deepEqual(tableProblems(TABLE), []);
});

test("5주체 절의 모든 행이 6열이고 보이는 필드·저장·키 위치 세 칸이 채워져 있다", () => {
  for (const s of SUBJECT_SECTIONS) {
    assert.ok(rows(section(TABLE, s)).length >= 1, `sec:${s} 데이터 행 없음`);
    assert.deepEqual(badColumnRows(TABLE, s, 6), [], `sec:${s}`);
    assert.deepEqual(emptyCellRows(TABLE, s), [], `sec:${s}`);
  }
});

test("5주체 절의 모든 행 근거가 칸 단위 근거 규칙을 지킨다", () => {
  for (const s of SUBJECT_SECTIONS) {
    assert.deepEqual(badEvidenceRows(TABLE, s), [], `sec:${s}`);
  }
});

test("sec:scope 에 대상 버전 4종과 '미조사' 가 있다", () => {
  assert.deepEqual(missingVersions(TABLE), []);
  assert.ok(section(TABLE, "scope").includes("미조사"));
});

test("sec:agent 에 Claude Code 행과 Codex CLI 행이 있다", () => {
  assert.deepEqual(missingSubjects(TABLE, "agent", ["Claude Code", "Codex CLI"]), []);
});

test("sec:host 에 GitHub 행과 GitLab 행이 있다", () => {
  assert.deepEqual(missingSubjects(TABLE, "host", ["GitHub", "GitLab"]), []);
});

test("아직 없는 주체(중계 서버) 줄과 공용 App 키 약속이 sec:not-yet 에 있고, 만든 Telegram 은 '아직 없음' 이 아니다", () => {
  const lines = section(TABLE, "not-yet").split("\n");
  assert.ok(lines.some((l) => l.includes("중계 서버") && l.includes(NOT_YET)), "중계 서버");
  assert.ok(!lines.some((l) => l.includes("Telegram") && l.includes(NOT_YET)), "만든 Telegram 이 아직 없는 주체로 남았다");
  assert.deepEqual(promiseProblems(TABLE), []);
});

test("sec:outbound 에 Telegram·Slack·일반 webhook·ssh·docker 행이 있다", () => {
  assert.deepEqual(missingSubjects(TABLE, "outbound", OUTBOUND_SUBJECTS), []);
});

test("결정 카드 행: 기본 = 없음, 숨김/제목/요약, 저장 = 호스트가 보관", () => {
  assert.deepEqual(cardProblems(TABLE), []);
});

test("TLS 절은 일반화돼 있고 doctor 행 근거는 구현 전 설계 의도다", () => {
  const sec = section(TABLE, "tls");
  assert.ok(sec.includes("평문"));
  assert.ok(sec.includes("재서명"));
  const doctor = rows(sec).filter((c) => (c[0] ?? "").includes("doctor"));
  assert.ok(doctor.length >= 1, "doctor 행 없음");
  for (const c of doctor) {
    assert.ok((c[c.length - 1] ?? "").startsWith("미확인 — 구현 전 설계 의도"), c[0] ?? "");
  }
});

test("1인 repo 보호 표에 막는다·못 막는다 행이 있고 3열이며 근거가 단일 형식이다", () => {
  assert.deepEqual(badColumnRows(TABLE, "protection", 3), []);
  assert.deepEqual(protectionProblems(TABLE), []);
});

test("갱신 규칙: 표를 먼저, data-boundary-v2, 이름 변경", () => {
  const sec = section(TABLE, "update");
  for (const word of ["표를 먼저", "data-boundary-v2", "이름"]) {
    assert.ok(sec.includes(word), word);
  }
});

test("표 전체에 금지어(회사·장비명·PC 실측 흔적)가 0건이다", () => {
  assert.deepEqual(forbiddenHits(TABLE), []);
});

test("표 파일 줄 끝이 LF 로 고정돼 있다(CR 없음)", () => {
  assert.equal(TABLE.includes("\r"), false);
});

test("표에 표식 말고 HTML 주석·코드 블록 울타리가 없다(표를 숨길 수 없다)", () => {
  assert.deepEqual(hiddenProblems(TABLE), []);
});

test("루프백 표기는 금지어가 아니다", () => {
  assert.deepEqual(forbiddenHits("127.0.0.1 · ::1 · localhost"), []);
});

// ── 거부 케이스 28건 (망가뜨린 사본) ────────────────────────────

test("reject: 회사 이름", () => {
  assert.ok(forbiddenHits(`${TABLE}\nSurien\n`).length >= 1);
});

test("reject: 사설 IPv4", () => {
  assert.ok(forbiddenHits(`${TABLE}\n10.0.0.5\n`).length >= 1);
});

test("reject: 표식 누락", () => {
  const broken = replaceOnce(TABLE, "<!-- sec:tls -->", "");
  assert.ok(missingSections(broken).includes("sec:tls"));
});

test("reject: GitHub REST API 버전 없음", () => {
  const line = TABLE.split("\n").find((l) => l.includes("대상 버전:")) ?? "";
  const ver = /GitHub REST API [0-9]{4}-[0-9]{2}-[0-9]{2}/.exec(line)?.[0] ?? "";
  const broken = replaceOnce(TABLE, line, line.replace(ver, ""));
  assert.ok(missingVersions(broken).includes("GitHub REST API"));
});

test("reject: GitLab API 버전 없음", () => {
  const line = TABLE.split("\n").find((l) => l.includes("대상 버전:")) ?? "";
  const ver = /GitLab API v[0-9]+/.exec(line)?.[0] ?? "";
  const broken = replaceOnce(TABLE, line, line.replace(ver, ""));
  assert.ok(missingVersions(broken).includes("GitLab API"));
});

test("reject: Codex CLI 행 없음", () => {
  const broken = dropRows(TABLE, "agent", (c) => (c[0] ?? "").startsWith("Codex CLI"));
  assert.deepEqual(missingSubjects(broken, "agent", ["Claude Code", "Codex CLI"]), ["Codex CLI"]);
});

test("reject: GitLab 행 없음", () => {
  const broken = dropRows(TABLE, "host", (c) => (c[0] ?? "").startsWith("GitLab"));
  assert.deepEqual(missingSubjects(broken, "host", ["GitHub", "GitLab"]), ["GitLab"]);
});

test("reject: 빈 칸 행", () => {
  const broken = editCell(TABLE, "agent", 0, 4, "-");
  assert.ok(emptyCellRows(broken, "agent").length >= 1);
});

test("reject: 근거 없는·추정 행", () => {
  const first = editCell(TABLE, "agent", 0, -1, "");
  const broken = editCell(first, "agent", 1, -1, "추정");
  assert.equal(badEvidenceRows(broken, "agent").length, 2);
});

test("reject: 칸별 근거 라벨 빠짐·덩어리 하나가 틀림", () => {
  const field = "필드: 공식 문서 [x](https://x.example/a) (2026-10-01 확인)";
  const bad = (cell: string) => badEvidenceRows(editCell(TABLE, "agent", 0, -1, cell), "agent").length;
  assert.equal(bad(`${field} ; 저장: 미확인 — 문서에 없음 ; 키: 미확인 — 문서에 없음`), 0); // 완전한 칸별 근거는 통과한다
  assert.ok(bad(`${field} ; 저장: 미확인 — 문서에 없음`) >= 1); // 키 라벨 없음
  assert.ok(bad(`${field} ; 저장: 추정 ; 키: 미확인 — 문서에 없음`) >= 1); // 덩어리 하나가 3종이 아님
});

test("reject: 보호 절 근거 없음", () => {
  const broken = editCell(TABLE, "protection", 0, -1, "");
  assert.ok(protectionProblems(broken).length >= 1);
});

test("reject: 카드 저장 표기 없음", () => {
  const card = rowLines(section(TABLE, "host")).find((l) => splitRow(l)[0]?.includes("결정 카드")) ?? "";
  assert.ok(card.includes("호스트가 보관"), "결정 카드 행에 '호스트가 보관' 이 없음");
  const broken = replaceOnce(TABLE, card, card.replace("호스트가 보관", "보관"));
  assert.ok(cardProblems(broken).length >= 1);
});

// Codex 1·2·3·4·5라운드(ORB-9)가 실제로 통과시킨 반례들 - 아래 15건이 막는다.

test("reject: 열 수가 다른 행", () => {
  const first = rowLines(section(TABLE, "agent"))[0] ?? "";
  const broken = replaceOnce(TABLE, first, joinRow([...splitRow(first), "여분 칸"]));
  assert.ok(badColumnRows(broken, "agent", 6).length >= 1);
});

test("reject: 이스케이프 파이프로 가린 빈 칸", () => {
  const first = splitRow(rowLines(section(TABLE, "agent"))[0] ?? "");
  const withPipe = editCell(TABLE, "agent", 0, 1, `${first[1] ?? ""} \\| 덧붙임`);
  const broken = editCell(withPipe, "agent", 0, 4, "-");
  assert.deepEqual(badColumnRows(broken, "agent", 6), []); // 이스케이프된 파이프는 칸 경계가 아니라 열 수는 그대로다
  assert.ok(emptyCellRows(broken, "agent").length >= 1); // 그래도 비운 키 칸은 잡힌다
});

test("reject: 약속 문장 뒤집힘·부정·철회", () => {
  assert.deepEqual(promiseProblems(TABLE), []); // 원본은 통과해야 아래 실패가 약속 검사 때문이라고 말할 수 있다
  const sentence = PROMISE_LINE.replace("갖지 않는다", "갖는다");
  const variants = [
    replaceOnce(TABLE, PROMISE_LINE, sentence),
    replaceOnce(TABLE, PROMISE_LINE, "약속: Orbit 서버는 공용 GitHub App 키를 갖지 않는다는 보장은 하지 않는다."),
    replaceOnce(TABLE, PROMISE_LINE, `${PROMISE_LINE}\n\n다만 Orbit 서버는 공용 GitHub App 키를 갖기로 했다.`),
    replaceOnce(TABLE, PROMISE_LINE, `${PROMISE_LINE}\n\n다만 위 약속은 철회한다. Orbit 서버는 공용 앱 키를 갖는다.`), // App 이라는 말 없이 철회
    replaceOnce(TABLE, PROMISE_LINE, ""),
    `${TABLE}\n\nOrbit 서버는 공용 GitHub App 키를 갖는다. 앞의 약속은 철회한다.\n`, // 다른 절의 반대 문장
  ];
  for (const broken of variants) assert.ok(promiseProblems(broken).length >= 1);
});

test("reject: 다른 표기의 사용자 경로", () => {
  const leaks = [
    "C:/Users/Alice/private.pem",
    "/home/alice/private.pem",
    "/Users/alice/key",
    "/Users/홍길동/private.pem",
    "/home/홍길동/private.pem",
    "\\\\fileserver\\C$\\Users\\Alice\\private.pem",
    "//fileserver/C$/Users/alice/private.pem",
  ];
  for (const leak of leaks) assert.ok(forbiddenHits(`${TABLE}\n${leak}\n`).length >= 1, leak);
});

test("reject: 결정 카드에서 프로젝트별·예시 확인이 빠지거나 부정됨", () => {
  assert.deepEqual(cardProblems(TABLE), []);
  const card = rowLines(section(TABLE, "host")).find((l) => splitRow(l)[0]?.includes("결정 카드")) ?? "";
  const phrase = "프로젝트별, 실제 카드 예시를 보고 고름";
  assert.ok(card.includes(phrase), "결정 카드 행에 프로젝트별·예시 문구가 없음");
  for (const swap of ["고름", "프로젝트별이 아니고 예시 없이 고름", `${phrase}은 하지 않는다`]) {
    const broken = replaceOnce(TABLE, card, card.replace(phrase, swap));
    assert.ok(cardProblems(broken).length >= 1, swap);
  }
  // 정해진 문구를 통째로 담고 있어도 앞뒤에 부정·반대 문장을 붙이면 실패한다(기본값 쪽만 깨뜨리는 변형 포함)
  for (const [from, to] of [
    [CARD_OPTION, `${CARD_OPTION}은 하지 않는다`],
    [CARD_DEFAULT, `${CARD_DEFAULT}은 잘못된 설명이다. 기본 = 전체 공개`],
    [CARD_DEFAULT, "기본 = 전체 공개"],
    [CARD_STORE, "호스트가 보관하지 않음(코멘트 편집·삭제 이력 규칙은 위 GitHub·GitLab 행을 따른다)"],
    [CARD_WHO, "아무도 못 봄"],
  ] as const) {
    assert.ok(cardProblems(replaceOnce(TABLE, card, card.replace(from, to))).length >= 1, to);
  }
});

test("reject: 무의미한 미확인 사유와 불가능한 확인일", () => {
  const bad = (cell: string) => badEvidenceRows(editCell(TABLE, "agent", 0, -1, cell), "agent").length;
  for (const junk of ["미확인 — !", "미확인 — ㅇㅇㅇㅇ", "미확인 — **", "미확인 — 몰라"]) {
    assert.ok(bad(junk) >= 1, junk);
  }
  for (const day of ["2026-99-99", "2026-02-31", "2026-13-01"]) {
    assert.ok(bad(`공식 문서 [x](https://x.example/a) (${day} 확인)`) >= 1, day);
  }
  assert.equal(bad("공식 문서 [x](https://x.example/a) (2026-02-28 확인)"), 0); // 실제 있는 날짜·정상 주소는 통과한다
  assert.ok(bad("공식 문서 [x](https://??) (2026-10-01 확인)") >= 1); // 호스트 모양이 아닌 주소
});

test("reject: 첫 칸이 --- 인 데이터 행이 구분 행으로 오인돼 검사를 피함", () => {
  const sneaky = "| ---가려진 행 | 누구나 | x | x | x | 추정 |";
  const first = rowLines(section(TABLE, "agent"))[0] ?? "";
  const broken = replaceOnce(TABLE, first, `${first}\n${sneaky}`);
  assert.ok(badEvidenceRows(broken, "agent").length >= 1);
  assert.equal(isSeparator("|---|:---:|---:|---|---|---|"), true); // 진짜 구분 행은 그대로 구분 행이다
});

test("reject: HTML 주석·코드 블록 안에 숨긴 표", () => {
  const body = section(TABLE, "agent");
  const commented = replaceOnce(TABLE, body, `<!-- sec:agent -->\n<!--\n${body.replace("<!-- sec:agent -->", "")}\n-->\n`);
  assert.ok(hiddenProblems(commented).length >= 1);
  const fenced = replaceOnce(TABLE, "<!-- sec:tls -->", "<!-- sec:tls -->\n```\n| 가 | 나 | 다 | 라 | 마 | 바 |\n```");
  assert.ok(hiddenProblems(fenced).length >= 1);
});

test("reject: 들여쓴 잘못된 데이터 행이 검사를 피함", () => {
  const first = rowLines(section(TABLE, "agent"))[0] ?? "";
  const wrong = "| 잘못된 행 | 누구나 | x | x | - | 추정 | 여분 칸 |";
  for (const indent of [" ", "  "]) {
    const broken = replaceOnce(TABLE, first, `${first}\n${indent}${wrong}`);
    assert.ok(badColumnRows(broken, "agent", 6).length >= 1, `${indent.length}칸 들여쓰기: 열 수`);
    assert.ok(badEvidenceRows(broken, "agent").length >= 1, `${indent.length}칸 들여쓰기: 근거`);
  }
  const code = replaceOnce(TABLE, first, `${first}\n    ${wrong}`);
  assert.ok(hiddenProblems(code).length >= 1); // 4칸 들여쓰기는 코드 블록이라 숨김 검사가 잡는다
  const sec = section(TABLE, "agent");
  for (const lead of ["\t", " \t", "\t "]) {
    // 표 줄 전체를 탭(공백+탭·탭+공백)으로 들여쓴 편집 - 탭이 든 들여쓰기는 4칸 이상이라 코드 블록이 된다
    const tabbed = sec.split("\n").map((l) => (l.trim().startsWith("|") ? `${lead}${l.trim()}` : l)).join("\n");
    assert.ok(hiddenProblems(replaceOnce(TABLE, sec, tabbed)).length >= 1, JSON.stringify(lead));
  }
  const headerOnly = replaceOnce(TABLE, sec, sec.replace(HEADER, `	 ${HEADER}`)); // 머리 행 하나만 - 표가 통째로 사라진다
  assert.ok(hiddenProblems(headerOnly).length >= 1);
});

test("reject: 구분 행이 없거나 표 전체를 HTML 블록으로 감싼 껍데기", () => {
  assert.deepEqual(tableProblems(TABLE), []);
  const noSeparators = TABLE.split("\n")
    .filter((l) => !(l.trim().startsWith("|") && isSeparator(l.trim())))
    .join("\n");
  assert.notEqual(noSeparators, TABLE);
  assert.equal(tableProblems(noSeparators).length, 6); // 표 6개 모두
  const agent = section(TABLE, "agent"); // 같은 구분 행이 절마다 있으므로 agent 절 안에서만 바꾼다
  const agentSep = agent.split("\n").map((l) => l.trim()).find((l) => l.includes("|") && isSeparator(l)) ?? "";
  assert.deepEqual(tableProblems(replaceOnce(TABLE, agent, agent.replace(agentSep, "|---|---|---|"))), ["sec:agent"]); // 열 수가 맞지 않는 구분 행
  assert.ok(hiddenProblems(`<pre>\n${TABLE}\n</pre>\n`).length >= 1);
});

test("reject: 엔티티·강조·태그로 가린 금지어와 사유", () => {
  assert.deepEqual(hiddenProblems(TABLE), []);
  assert.ok(hiddenProblems(`${TABLE}\nSur&#105;en\n`).length >= 1);
  assert.ok(hiddenProblems(`${TABLE}\nC:&#92;Users&#92;Alice\n`).length >= 1);
  assert.ok(hiddenProblems(editCell(TABLE, "agent", 0, 1, "누구나<br>x")).length >= 1); // 칸 안의 태그
  assert.ok(forbiddenHits(`${TABLE}\nSu**ri**en\n`).length >= 1);
  assert.ok(forbiddenHits(`${TABLE}\nSu\`ri\`en\n`).length >= 1);
  assert.ok(forbiddenHits(`${TABLE}\nSu~~ri~~en\n`).length >= 1);
  for (const junk of ["미확인 — <br><br>", "미확인 — &#xAC00;"]) {
    assert.ok(badEvidenceRows(editCell(TABLE, "agent", 0, -1, junk), "agent").length >= 1, junk);
  }
});

test("reject: 선행 파이프가 없는 잘못된 데이터 행이 검사를 피함", () => {
  const first = rowLines(section(TABLE, "agent"))[0] ?? "";
  const cells = splitRow(first);
  const noLead = (c: string[]) => `${c.join(" | ")} |`; // 선행 파이프 없는 행(GFM 은 허용)
  const sameRows = rows(section(TABLE, "agent")).length;
  // 선행 파이프만 뺀 올바른 행은 같은 행 수로 세고 모든 검사를 통과해야 한다(아래 실패가 선행 파이프 때문이 아님을 보인다)
  const valid = replaceOnce(TABLE, first, noLead(cells));
  assert.equal(rows(section(valid, "agent")).length, sameRows);
  assert.deepEqual(badEvidenceRows(valid, "agent"), []);
  assert.deepEqual(emptyCellRows(valid, "agent"), []);
  assert.deepEqual(badColumnRows(valid, "agent", 6), []);
  // 같은 모양에서 근거를 `추정` 으로, 키 칸을 `-` 로 하면 각각 잡혀야 한다
  const wrongEvidence = replaceOnce(TABLE, first, noLead([...cells.slice(0, -1), "추정"]));
  assert.ok(badEvidenceRows(wrongEvidence, "agent").length >= 1);
  const emptyKey = replaceOnce(TABLE, first, noLead(cells.map((c, i) => (i === 4 ? "-" : c))));
  assert.ok(emptyCellRows(emptyKey, "agent").length >= 1);
});

test("reject: 구분 행 뒤 빈 줄로 본문이 사라지거나 행이 표 밖으로 밀림", () => {
  const sec = section(TABLE, "agent");
  const lines = sec.split("\n");
  const sepAt = lines.findIndex((l) => l.includes("|") && isSeparator(l.trim()));
  assert.ok(sepAt > 0);
  const insertBlank = (at: number) => replaceOnce(TABLE, sec, [...lines.slice(0, at), "", ...lines.slice(at)].join("\n"));
  assert.ok(tableProblems(insertBlank(sepAt + 1)).includes("sec:agent")); // 본문 0행
  assert.ok(tableProblems(insertBlank(sepAt + 3)).includes("sec:agent")); // 본문 둘째 행 뒤 - 나머지 행이 표 밖
  const headerOnly = replaceOnce(TABLE, sec, `${lines.slice(0, sepAt + 1).join("\n")}\n\n`); // 행을 전부 지운 빈 표
  assert.deepEqual(tableProblems(headerOnly), ["sec:agent"]);
  const withProse = replaceOnce(TABLE, sec, `${sec}\n| 표 밖의 행 | x | x | x | x | 추정 |\n`); // 빈 줄 뒤에 떨어진 파이프 줄
  assert.ok(tableProblems(withProse).includes("sec:agent"));
});

test("reject: 표식 중복·순서 바뀜·알 수 없는 표식", () => {
  assert.deepEqual(missingSections(TABLE), []);
  const sec = section(TABLE, "agent");
  const lines = sec.split("\n");
  // 행 묶음을 복사하다 같은 표식이 표 중간에 들어간 사고 - 뒤쪽 행이 다른 절로 잘려 검사에서 빠진다
  const dup = replaceOnce(TABLE, sec, [...lines.slice(0, 15), "<!-- sec:agent -->", ...lines.slice(15)].join("\n"));
  assert.deepEqual(missingSections(dup), ["중복 sec:agent"]);
  const swapped = TABLE.replace("<!-- sec:local -->", "@@A@@").replace("<!-- sec:agent -->", "<!-- sec:local -->").replace("@@A@@", "<!-- sec:agent -->");
  assert.ok(missingSections(swapped).some((p) => p.startsWith("순서")));
  const extra = replaceOnce(TABLE, "<!-- sec:update -->", "<!-- sec:update -->\n<!-- sec:extra -->");
  assert.ok(missingSections(extra).includes("알 수 없는 표식 <!-- sec:extra -->"));
});

test("reject: 표 행이 인용문·목록·제목으로 바뀌어 표에서 밀려남", () => {
  assert.deepEqual(tableProblems(TABLE), []);
  const sec = section(TABLE, "agent");
  const row = rowLines(sec)[12] ?? "";
  assert.ok(row.startsWith("|"));
  for (const lead of ["> ", "- ", "* ", "1. ", "# "]) {
    const broken = replaceOnce(TABLE, sec, sec.replace(row, row.replace(/^\|\s*/, lead)));
    assert.deepEqual(tableProblems(broken), ["sec:agent"], lead);
  }
});

test("reject: 만든 창구(Telegram) 행이 빠지거나 '아직 없는 주체' 로 되돌아감", () => {
  const noRow = dropRows(TABLE, "outbound", (c) => (c[0] ?? "").startsWith("Telegram"));
  assert.deepEqual(missingSubjects(noRow, "outbound", OUTBOUND_SUBJECTS), ["Telegram"]);
  const back = replaceOnce(TABLE, `- 중계 서버 — ${NOT_YET}`, `- 중계 서버 — ${NOT_YET}\n- Telegram — ${NOT_YET}`);
  assert.ok(promiseProblems(back).length >= 1, "Telegram 을 다시 '아직 없음' 으로 적었는데 통과했다");
});
