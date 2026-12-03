// ORB-271 - 시각 표기 한 꼴: 기한은 이 PC 시각 + 지남/남음(홈 알림·일감 상세 같은 꼴), 서버 본문의 "이름: ISO/(UTC)" 줄은 화면이 바꿔 보이고
// 로그 조각의 시각은 그대로, 초·밀리초 원값은 '20분'·'약 9초', 관측 자료는 상대 시각, 공수 날짜는 'UTC 기준'.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { absTime, deadlineText, localStamp, localizeTimes, span } from "../../ui/src/lib/format.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z/;

test("ORB-271 같은 기한은 한 꼴 - 홈 알림 본문의 '(UTC)' 줄과 이슈 상세의 기한이 같은 글, ISO·UTC 원문이 남지 않는다", () => {
  const deadline = "2026-11-14T21:23:00.000Z";
  const body = "해결 기한: 2026-11-14 21:23 (UTC)\n우선순위 P1";
  const shown = localizeTimes(body).split("\n")[0]!;
  assert.equal(shown, `해결 기한: ${localStamp(deadline)}`);
  assert.ok(deadlineText(deadline, Date.parse(deadline) + 3_600_000).text.startsWith(localStamp(deadline)), "이슈 상세와 알림이 다른 꼴");
  assert.doesNotMatch(shown, /UTC|T\d{2}:/);
  assert.match(localStamp(deadline), /\d+월 \d+일 \([월화수목금토일]\) (오전|오후) \d+:\d{2}/);
  // 관측 일감 본문(src/observe/group.ts incidentBody)의 처음·마지막 ISO 줄
  const inc = localizeTimes("모니터링 자료 - …\n소스: web-1\n처음: 2026-11-14T19:45:50.190Z\n마지막: 2026-11-14T20:16:44.723Z\n횟수: 3");
  assert.doesNotMatch(inc, ISO);
  assert.match(inc, /^처음: \d+월/m);
  // 이름표 없는 줄(로그 조각)의 시각은 증거라 그대로
  const log = "[자료: 가린 로그, 최대 50줄]\n2026-11-14T19:45:50.190Z ERROR db timeout\nat: 2026-11-14T19:45:50Z";
  assert.equal(localizeTimes(log), log);
  // 로그 안의 한국어 "이름: 시각" 줄도 증거 - 자료 표시 뒤·울타리 안은 그대로(Codex r1 MAJOR)
  const evidence = "처음: 2026-11-14T19:45:50.190Z\n[자료: 가린 로그, 최대 50줄]\n발생 시각: 2026-11-14T19:45:50.190Z";
  const out = localizeTimes(evidence).split("\n");
  assert.match(out[0]!, /^처음: \d+월/);
  assert.equal(out[2], "발생 시각: 2026-11-14T19:45:50.190Z");
  const fenced = "```\n발생 시각: 2026-11-14T19:45:50.190Z\n```\n해결 기한: 2026-11-14T21:23:00Z";
  const f = localizeTimes(fenced).split("\n");
  assert.equal(f[1], "발생 시각: 2026-11-14T19:45:50.190Z");
  assert.match(f[3]!, /^해결 기한: \d+월/);
  // 긴 울타리 안의 짧은 ``` 는 내용 - 닫지 않는다(Codex r2 MAJOR) · CRLF 줄도 같은 판정(r2 MINOR)
  const nested = ["````text", "```", "발생 시각: 2026-11-14T19:45:50.190Z", "```", "````", "처음: 2026-11-14T19:45:50.190Z"].join("\n");
  const n = localizeTimes(nested).split("\n");
  assert.equal(n[2], "발생 시각: 2026-11-14T19:45:50.190Z");
  assert.match(n[5]!, /^처음: \d+월/, "울타리를 닫은 뒤 줄은 다시 바꾼다");
  assert.match(localizeTimes("~~~\n발생 시각: 2026-11-14T19:45:50Z\n~~~"), /발생 시각: 2026-11-14T19:45:50Z/);
  // 닫는 줄에 다른 울타리 글자가 섞이면 내용 - 닫지 않는다(Codex r3 MAJOR)
  const mixed = ["~~~text", "~~~```", "발생 시각: 2026-11-14T19:45:50.190Z", "~~~", "처음: 2026-11-14T19:45:50.190Z"].join("\n").split("\n");
  assert.equal(localizeTimes(mixed.join("\n")).split("\n")[2], "발생 시각: 2026-11-14T19:45:50.190Z");
  assert.match(localizeTimes(mixed.join("\n")).split("\n")[4]!, /^처음: \d+월/);
  assert.match(localizeTimes("해결 기한: 2026-11-14T21:23:00Z\r\n우선순위 P1"), /^해결 기한: \d+월[^\n]*\n우선순위 P1$/);
  assert.equal(localizeTimes("기한: 아직 없음"), "기한: 아직 없음");
});

test("ORB-271 기한 지남·남음 · 걸린 시간은 '20분'·'약 9초' (원값 초·ms 없음)", () => {
  const at = Date.parse("2026-11-15T00:00:00Z");
  assert.deepEqual([deadlineText("2026-11-15T00:00:00Z", at + 3 * 3_600_000).past, /3시간 지남$/.test(deadlineText("2026-11-15T00:00:00Z", at + 3 * 3_600_000).text)], [true, true]);
  assert.match(deadlineText("2026-11-15T00:00:00Z", at - 20 * 60_000).text, /20분 남음$/);
  assert.equal(deadlineText("모름", at).text, "모름");
  assert.equal(span(1_200_000), "20분");
  assert.equal(span(8853), "약 9초");
  assert.equal(span(1101), "약 1초");
  assert.equal(span(200), "1초 안");
  assert.equal(span(65 * 60_000), "1시간 5분");
  assert.equal(span(50 * 3_600_000), "2일 2시간");
  assert.equal(span(Number.NaN), "모름");
});

test("ORB-271 화면 자리: 이슈 상세 기한·본문, 홈 알림 본문, 승인 카드 본문, 모니터링 자료, 스킬 시험 시간, 공수 날짜", () => {
  const w = ui("pages/work.tsx");
  assert.match(w, /w\.slaResolveBy \? \["해결 기한", <Deadline iso=\{w\.slaResolveBy\} \/>\] : null/);
  assert.match(w, /function Deadline\(\{ iso \}: \{ iso: string \}\) \{[\s\S]{0,200}deadlineText\(iso, Math\.max\(now, Date\.now\(\)\)\)[\s\S]{0,200}d\.past \? "font-medium text-bad"/);
  assert.match(w, /<Markdown text=\{localizeTimes\(w\.body\)\} \/>/);
  assert.match(ui("pages/home.tsx"), /\{localizeTimes\(item\.body\)\}/);
  const a = ui("pages/approvals.tsx");
  const cardBody = ui("components/card-body.tsx");
  // 본문 추출에는 원문을 쓴다. 화면 서식과 별도 시각 필드는 표시할 때 현지 시각으로 읽는다.
  assert.match(a, /<CardBody a=\{a\} \/>/);
  assert.match(cardBody, /approvalBodyView\(a\.kind, a\.body, a\.payload\)/);
  assert.match(cardBody, /function cardTimes\(kind: string, text: string\): string \{[\s\S]*?return localizeTimes\(text\);\n\}/);
  assert.match(cardBody, /<Markdown text=\{cardTimes\(a\.kind, summary\)\} \/>/);
  assert.match(a, /기한: <When iso=\{a\.expiresAt\} \/>/);
  assert.match(a, /\["만든 이",[\s\S]{0,140}<When iso=\{a\.createdAt\}/);
  assert.match(a, /<DecisionTimes received=\{a\.answeredAt\} applied=\{a\.appliedAt\} \/>/);
  const result = ui("components/approval-decision.tsx");
  // ORB-510 R15: 배포 카드 접수 · 적용 시각은 다른 지난 시각과 같은 공용 When(상대 시각 + 날짜 풍선) - 따로 짓던 24시 시각 꼴은 없다
  assert.match(result, /\{received && <When iso=\{received\} prefix="접수 " \/>\}/);
  assert.match(result, /\{applied && <When iso=\{applied\} prefix="적용 " \/>\}/);
  assert.doesNotMatch(result, /toLocaleTimeString\("en-GB"/);
  assert.match(ui("components/common.tsx"), /export function When\([\s\S]{0,850}<time dateTime=\{iso\}[^>]*tabIndex=\{0\}[\s\S]{0,220}<TooltipContent>\{absTime\(iso\)\}/);
  const approvedAt = "2026-11-14T21:23:00Z";
  assert.equal(absTime(approvedAt), new Date(approvedAt).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "medium" }));
  assert.doesNotMatch(absTime(approvedAt), ISO);
  const o = ui("pages/observe.tsx");
  assert.match(o, /<When iso=\{d\.incident\.firstAt\} prefix="처음 " [^>]*\/>\n\s+\{" · "\}\n\s+<When iso=\{d\.incident\.lastAt\} prefix="마지막 "/);
  assert.doesNotMatch(o, /처음 \{d\.incident\.firstAt\}/);
  const sd = ui("pages/skill-draft.tsx");
  assert.doesNotMatch(sd, /\}ms</, "ms 원값이 화면 글에 남았다");
  assert.doesNotMatch(sd, /\(s\.averageMs\)\}ms|averageMs\)\}ms/);
  assert.match(sd, /\{span\(cell\.durationMs\)\}/);
  assert.match(ui("pages/sism.tsx"), /\{ name: "date", label: "날짜\(UTC 기준\)", value: today\(\)[^}]*hint: "날짜는 UTC 기준이에요/);
});

test("ORB-271 배포 승인 카드 본문의 기한은 '20분'(초 원값 없음) - 카드 ttl 1200초와 같은 값", () => {
  const c = src("deploy/card.ts");
  assert.match(c, /기한 20분 · 적용된 카드로/);
  assert.doesNotMatch(c, /기한 \d+초/);
  assert.match(c, /ttlSec: 1200/);
  assert.equal(span(1200 * 1000), "20분");
});
