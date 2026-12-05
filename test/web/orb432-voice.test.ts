// ORB-432 - 사람 말투: 틀린 말(추천 이유 · 홈 '권장:' · 역할 이름 · 조사 · 없는 대상과 읽기 실패가 겹침)부터 바로잡는다.
// 글만 바꾼다. 판정 · 효력 · 막힘 논리와 서버 카드 화면(해시)에 든 글은 그대로다 - 화면에서만 바꿔 보인다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { bannedHits } from "../helpers/voice.ts";
export { bannedHits } from "../helpers/voice.ts";
import { DEFAULT_OPTIONS, applyApproval, issueApproval, receiveApproval, registerApprovalKind } from "../../src/approvals/approvals.ts";
import { CHECK_CONDITION_NOTE, START_OPTIONS } from "../../src/delegate/start-card.ts";
import { addPerson } from "../../src/org/projects.ts";
import { questionText } from "../../src/web/attention.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { createProject } from "../../src/org/projects.ts";
import { approvalBodyView, effectText, kindLabel, reasonText, subjectParts } from "../../ui/src/lib/card-text.ts";
import { APPROVAL_KIND, noticeText, recommendLine, roleName } from "../../ui/src/lib/labels.ts";
import { ESTOP_PAST_TAIL, nextSteps } from "../../ui/src/lib/plain.ts";
import { ESTOP_BAND_PAST } from "../../ui/src/lib/clarify.ts";
import { att, headline, home } from "./home-render.ts";
import { JENKINS_NEEDS } from "../../ui/src/lib/deploy-guide.ts";
import { SANDBOX_TEXT, runLine, storedSummaryText } from "../../ui/src/lib/run-text.ts";
import { cleanup, memApp } from "./helpers.ts";

test.after(cleanup);
registerApprovalKind("t-orb432", { label: "시험 결정", apply: () => "적용" });

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
/** 주석 줄(//, /* …, * …, {/* …)을 뺀 소스 - 화면에 나가는 글만 본다. */
const noComments = (s: string) => s.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\/\*|\*|\{\/\*)/.test(l)).join("\n");
const code = (p: string) => noComments(ui(p));

// 서버 결정 카드(src/runner/card.ts)의 승인 추천 이유 - 카드 화면 해시에 들어 있어 서버 글은 바꾸지 않는다.
const APPROVE_PLAIN = "검사 통과·빈틈 없음. 단 AI 지적 없음은 승인 근거가 아니니 내용을 직접 보고 정하세요";
const APPROVE_HUMAN = "검사 통과·사람 검토 기록 있음·빈틈 없음. 그래도 내용을 직접 보고 정하세요";

test("ORB-432 F6 추천 이유: 같은 카드에 AI 지적이 있으면 'AI 지적 없음'이라 말하지 않고 지적 수를 말한다", () => {
  const withFindings = reasonText(APPROVE_PLAIN, { total: 2 });
  assert.doesNotMatch(withFindings, /지적 없음/);
  assert.match(withFindings, /AI 지적 2개/);
  assert.match(withFindings, /직접 보고 정해 주세요$/);
  for (const t of [reasonText(APPROVE_PLAIN, { total: 0 }), reasonText(APPROVE_PLAIN)]) {
    assert.doesNotMatch(t, /지적 없음/, "지적이 0개여도 'AI 지적 없음은 승인 근거가 아니니' 꼴로 읽히지 않는다");
    assert.match(t, /AI 리뷰 결과만으로 정하지 말고/, "AI 리뷰만으로 정하지 말라는 뜻은 남는다");
  }
  assert.match(reasonText(APPROVE_HUMAN, { total: 0 }), /사람 검토 기록이 있어요/);
  assert.match(reasonText(APPROVE_HUMAN, { total: 0 }), /따로 확인할 항목이 없어요/, "빈틈 없음이라는 사실이 빠지지 않는다");
  assert.equal(reasonText("처음 보는 이유", { total: 3 }), "처음 보는 이유", "모르는 글은 지어내지 않고 그대로");
  assert.match(ui("pages/repo.tsx"), /reasonText\(v\.recommend\.reason, v\.ai\)/, "저장소 화면이 같은 카드의 AI 리뷰를 넘긴다");
});

test("ORB-432 F7 홈 피드: 서버의 '권장: <한글 답>'도 '추천: …'으로 - 승인 카드 목록과 같은 말", () => {
  assert.equal(recommendLine("권장: 보류"), "추천: 보류");
  assert.equal(recommendLine("권장: 거절"), "추천: 거절");
  assert.equal(recommendLine("권장: approve"), "추천: 승인", "옛 빌드의 영어 원값도 한국어로");
  assert.equal(recommendLine("권장: constructor"), "추천: constructor", "객체 원형의 이름을 답 이름으로 읽지 않는다");
  assert.equal(recommendLine("결정해 주세요"), "결정해 주세요");
  const home = ui("pages/home.tsx");
  assert.match(home, /recommendLine\(attentionBody\(/);
  assert.doesNotMatch(home, /권장: \(\\w\+\)/, "한글을 못 잡는 \\w 정규식이 남지 않는다");
});

test("ORB-432 F8 이슈 대화 칸: 역할 이름은 위임 칸과 같은 표, 읽어 주는 이름은 보이는 이름, 영어 'Grilling' 없음, 조사 맞춤", () => {
  assert.equal(roleName("builder"), "구현");
  assert.equal(roleName("lead"), "담당");
  assert.equal(roleName("toString"), "toString", "원형 이름은 표에 없는 값처럼 그대로");
  const chat = ui("components/work-chat.tsx");
  assert.match(chat, /\{a\.name\} · \{roleName\(a\.role\)\}/);
  assert.doesNotMatch(chat, /\{a\.name\} · \{a\.role\}/, "원값 builder · lead 를 그대로 보이지 않는다");
  assert.doesNotMatch(chat, /aria-label="정리할 에이전트"/, "보이는 이름(대화할 에이전트)과 다른 이름으로 읽지 않는다");
  const work = ui("pages/work.tsx");
  assert.match(work, /\{a\.name\} · \{roleName\(a\.role\)\}/);
  for (const p of ["components/work-chat.tsx", "pages/work.tsx", "lib/audit-text.ts"]) assert.doesNotMatch(code(p), /Grilling/, `${p}: 화면 글에 'Grilling' 없음`);
  assert.match(chat, /질문으로 이슈 다듬기/);
  const draft = ui("components/work-draft-card.tsx");
  assert.doesNotMatch(draft, /\[위임\]를/, "'위임'에는 '을'");
  assert.match(draft, /「위임」을 눌러 주세요/);
});

test("ORB-432 F13 없는 이슈 · 프로젝트 주소: '찾지 못했어요' 하나만 - 읽기 실패 띠를 겹쳐 그리지 않는다", () => {
  for (const [file, text] of [["pages/work.tsx", "이슈 상태를 읽지 못했어요."], ["pages/projects.tsx", "프로젝트를 읽지 못했어요."]] as const) {
    const line = ui(file).split("\n").find((l) => l.includes(text)) ?? "";
    assert.match(line, /if \(q\.error\) return <>\{!errorView\(q\.error\)\.notFound && <StatusStrip /, `${file}: 없는 대상이면 읽기 실패 띠 생략`);
    assert.match(line, /<ErrorState error=\{q\.error\}/, `${file}: 찾지 못함 · 읽지 못함 안내는 그대로`);
  }
});

test("ORB-432 F2 승인 카드 새 알림은 '승인 카드:'로 - 옛 알림의 '결정 카드:'는 저장 글은 두고 화면에서만 바꿔 보인다", () => {
  const app = memApp();
  const p = createProject(app, { name: "voice" }, "test");
  const a = issueApproval(app, { kind: "t-orb432", projectId: p.id, subjectKey: "voice-1", title: "공수 확정", body: "본문", createdBy: "test" });
  const n = listNotifications(app, {}).find((x) => x.ref === `#/approvals/${a.id}`);
  assert.equal(n?.title, "승인 카드: 공수 확정");
  assert.doesNotMatch(n?.body ?? "", /Orbit 웹의|하세요/, "웹 안에서 'Orbit 웹의', 명령형 '-하세요'를 쓰지 않는다");
  // 옛 빌드가 저장한 알림 - 글은 그대로, 보일 때만 지금 말로
  const old = { kind: "approval.new", title: "결정 카드: 공수 확정", body: "Orbit 웹의 승인 카드에서 보고 답하세요. 답은 적용해야 확정돼요." };
  const expected = { title: "승인 카드: 공수 확정", body: "승인 카드에서 내용을 보고 정해 주세요." };
  assert.deepEqual(noticeText(old), expected);
  assert.deepEqual(noticeText({ ...old, title: expected.title, body: "승인 카드에서 답한 뒤 「적용」을 눌러 주세요." }), expected);
  assert.equal(n?.body, expected.body, "새 알림과 옛 두 알림이 같은 글로 보인다");
  assert.deepEqual(noticeText({ ...old, kind: "delegate.held" }), { title: old.title, body: old.body }, "다른 종류의 알림은 건드리지 않는다(머지 결정 카드 알림 등)");
  // ORB-537-4: 에이전트 소식은 열린 카드 목록을 함께 넘겨 시작 카드 제목만 접는다 - 제목 글은 그대로 copy.title
  assert.match(ui("pages/home.tsx"), /const copy = noticeText\(n\);[\s\S]*const copy = feedNotice\(n, dir\.approvals\);[\s\S]*title: copy\.title,/);
});

test("ORB-432 F1 · F4 같은 것은 한 이름으로: 이 PC 무인 실행 허용 · 모두 멈춤 · 추천 · 효력 · 버튼 · 실행 환경", () => {
  assert.equal(APPROVAL_KIND["unattended-local"], "이 PC 무인 실행 허용");
  assert.equal(kindLabel("unattended-local", { allow: false }, APPROVAL_KIND), "이 PC 무인 실행 끄기");
  assert.ok(nextSteps("no_isolated_executor", "prj-1").some((s) => s.text === "이 PC 무인 실행 허용 요청"), "다음 길 이름이 프로젝트 화면 버튼 이름과 같다");
  const hb = code("pages/heartbeat.tsx");
  assert.match(hb, /aria-hidden="true" \/> 모두 멈춤\n/, "모두 멈춤 칸 제목이 버튼 이름과 같다");
  assert.doesNotMatch(hb, /비상 정지|무인 허용 카드|격리 장소/);
  assert.match(code("components/clarify-chat.tsx"), />\(추천\)</);
  assert.doesNotMatch(code("components/clarify-chat.tsx"), /\(권장\)/);
  assert.doesNotMatch(code("pages/channels.tsx"), /단추/, "알림 채널 화면은 '버튼'");
  assert.doesNotMatch(code("lib/setup.ts") + code("pages/org.tsx") + code("lib/decision.ts"), /효과가|효과는|의 효과/, "효력 · 작동으로 - '효과'를 섞지 않는다");
  const server = (p: string) => noComments(readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8"));
  assert.doesNotMatch(server("heartbeat/gates.ts"), /무인 로컬 실행 허용|격리 장소/);
  assert.doesNotMatch(server("exec/doctor.ts") + server("exec/store.ts"), /docker 장소만|이 장소의/);
  assert.doesNotMatch(server("org/projects.ts"), /결정 카드로만 켜요/, "승인 카드를 결정 카드라 부르지 않는다");
});

// 화면 낱말은 「버튼」(2026-11-25 사용자 결정 - 개발자가 평소 쓰는 말). 보이는 글 · 주석 · CSS 모두 본다.
test("ORB-432 화면 낱말은 「버튼」 - ui/src 의 어느 파일(주석 · CSS 포함)에도 「단추」가 없다", () => {
  const root = new URL("../../ui/src/", import.meta.url);
  const hits: string[] = [];
  let n = 0;
  const walk = (dir: URL, rel: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { walk(new URL(`${e.name}/`, dir), `${rel}${e.name}/`); continue; }
      n++;
      readFileSync(new URL(e.name, dir), "utf8").split(/\r?\n/).forEach((l, i) => { if (l.includes("단추")) hits.push(`${rel}${e.name}:${i + 1}`); });
    }
  };
  walk(root, "");
  assert.ok(n > 100, `시험 전제: 화면 파일 ${n}개`);
  assert.deepEqual(hits, []);
});

// 서버 글도 화면과 터미널에 그대로 나온다(리뷰 D9 낮음 1 - 위 시험이 ui/src 만 봐서 src/web/api/core.ts 의 오류 글을 「단추」로 되돌려도 통과했다).
// 옛 글을 읽어야 하는 자리(저장된 옛 카드 · 알림을 알아보는 표)가 생기면 파일 + 까닭을 이 표에 적는다 - 표에 없는 파일의 「단추」는 실패.
const SRC_DANCHU_ALLOW: Record<string, string> = {};
test("ORB-436 서버 글의 낱말도 「버튼」 - src 의 어느 파일(주석 포함)에도 「단추」가 없다(허용 목록의 파일 · 까닭만 예외)", () => {
  const root = new URL("../../src/", import.meta.url);
  const hits = new Map<string, number[]>();
  let n = 0;
  const walk = (dir: URL, rel: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { walk(new URL(`${e.name}/`, dir), `${rel}${e.name}/`); continue; }
      n++;
      readFileSync(new URL(e.name, dir), "utf8").split(/\r?\n/).forEach((l, i) => {
        if (l.includes("단추")) hits.set(`${rel}${e.name}`, [...(hits.get(`${rel}${e.name}`) ?? []), i + 1]);
      });
    }
  };
  walk(root, "");
  assert.ok(n > 150, `시험 전제: 서버 파일 ${n}개`);
  const unexpected = [...hits].filter(([file]) => !(file in SRC_DANCHU_ALLOW)).map(([file, lines]) => `${file}:${lines.join(",")}`);
  assert.deepEqual(unexpected, [], "허용 목록에 없는 서버 파일에 「단추」가 있어요");
  for (const [file, why] of Object.entries(SRC_DANCHU_ALLOW)) {
    assert.ok(why.trim().length > 0, `${file}: 허용 까닭이 비었어요`);
    assert.ok(hits.has(file), `${file}: 이제 「단추」가 없어요 - 허용 목록에서 빼 주세요`);
  }
});

// 옛 빌드가 낸 승인 카드의 기본 선택지 글(카드 줄에 저장돼 있고 확인값의 입력이다)
const OLD_DEFAULT = [
  { answer: "approve", label: "승인", effect: "접수한 뒤 적용할 때 조건을 다시 확인하고 효과를 냅니다." },
  { answer: "reject", label: "거절", effect: "거절로 기록합니다. 효과는 없습니다." },
  { answer: "hold", label: "보류", effect: "보류로만 기록합니다. 다시 정하려면 새 카드를 받으세요." },
];

test("ORB-432 F5 옛 승인 카드: 저장된 글 · 확인값 그대로 답하고 적용된다 - 새 카드만 새 글, 화면에서는 둘이 같은 글", () => {
  const app = memApp();
  const p = createProject(app, { name: "카드" }, "test");
  const owner = addPerson(app, { name: "주인" }, "test");
  const old = issueApproval(app, { kind: "t-orb432", projectId: p.id, subjectKey: "old", title: "옛 카드", body: "본문", options: OLD_DEFAULT, createdBy: "test" });
  // 새 빌드에서 다시 읽어도 옛 카드의 글과 확인값은 그대로 - 옛 확인값으로 답하고 적용할 수 있다
  const answered = receiveApproval(app, { id: old.id, answer: "approve", personId: owner.id, seenViewHash: old.viewHash, channel: "web", identityVerified: true });
  assert.equal(answered.viewHash, old.viewHash);
  assert.deepEqual(answered.options, OLD_DEFAULT, "옛 카드에 저장된 선택지 글을 바꿨다");
  assert.equal(applyApproval(app, old.id, "test").status, "applied");
  // 새 카드는 새 글(해요체)
  const fresh = issueApproval(app, { kind: "t-orb432", projectId: p.id, subjectKey: "new", title: "새 카드", body: "본문", createdBy: "test" });
  assert.ok(fresh.options.every((o) => !/니다/.test(o.effect)), "새 카드 선택지 글이 해요체가 아니다");
  // 화면은 옛 카드 글을 새 카드 글로 바꿔 보인다
  OLD_DEFAULT.forEach((o, i) => assert.equal(effectText(o.effect), DEFAULT_OPTIONS[i]!.effect, o.answer));
  assert.doesNotMatch(effectText(OLD_DEFAULT[1]!.effect), /효과/);
});

test("ORB-432 F5 착수 카드 글은 확인값 입력이라 서버 글을 두고 화면에서만 바꿔 보인다 - '이미 거절함'(start-card.ts 179-181) 판단을 지킨다", () => {
  assert.deepEqual(START_OPTIONS.map((o) => o.effect), [
    "적용하면 착수 대기열에 들어가고, 다음 하트비트 틱에 이 스냅샷 그대로 위임을 시작합니다.",
    "거절로 기록합니다. 시작하지 않습니다.",
    "보류로만 기록합니다. 시작하지 않습니다.",
  ], "착수 카드 선택지 글을 바꾸면 사람이 이미 거절한 착수 카드를 다시 조른다");
  assert.match(CHECK_CONDITION_NOTE, /^격리 실행 환경이 있으면 그 안에서, 적용된 무인 로컬 실행 허용 카드가 있으면 이 PC 에서 검사해요\./, "착수 카드 본문 글");
  assert.equal(effectText(START_OPTIONS[0]!.effect), "적용하면 다음 정기 확인 때 이 카드 내용 그대로 위임을 시작해요.");
  for (const o of START_OPTIONS) assert.doesNotMatch(effectText(o.effect), /니다|대기열|틱|스냅샷/);
});

test("ORB-432 F5 결정 카드(merge) 글은 카드 화면 해시라 서버 글 그대로 - 화면 표 · 홈 피드에서 새 말로", () => {
  const card = noComments(readFileSync(new URL("../../src/runner/card.ts", import.meta.url), "utf8"));
  const RUNNER = [
    "승인으로 접수하고, 적용할 때 변경이 그대로인지 다시 확인합니다. 이것은 이 tree·정책에 대한 사람의 승인 기록이며 머지를 허용하는 것이 아닙니다(머지해도 되는지는 머지 게이트가 따로 판정합니다).",
    "거절로 접수합니다. 이 tree 는 머지 게이트가 거절로 막습니다. 뒤집으려면 같은 사람이 새 카드 버전에서 승인해야 합니다.",
  ];
  for (const e of RUNNER) assert.ok(card.includes(e), "결정 카드 서버 글(해시 입력)을 바꿨다");
  assert.ok(card.includes('question: "이 변경을 머지해도 되는지 정해 주세요"'));
  for (const e of RUNNER) {
    assert.doesNotMatch(effectText(e), /tree|머지를|머지해도|니다/);
    assert.match(effectText(e), /merge/);
  }
  assert.equal(questionText("이 변경을 머지해도 되는지 정해 주세요"), "이 변경을 merge 할지 정해 주세요");
  assert.equal(questionText("모르는 질문"), "모르는 질문", "모르는 글은 그대로");
});

test("ORB-432 F5 다른 승인 카드: 새 카드 서버 글 = 옛 카드의 화면 글(스킬 · 예산 · 멈춤 카드)", () => {
  const src = (p: string) => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");
  const PAIRS: [string, string, string][] = [
    ["skills/skills.ts", "적용할 때 기준 판과 제안 바이트가 그대로인지 다시 확인하고 켭니다. 같은 이름의 옛 판은 은퇴합니다.", "적용할 때 기준 판과 제안한 스킬 파일 내용이 그대로인지 다시 확인하고 켜요. 같은 이름의 이전 판은 꺼져요."],
    ["budget/budget.ts", "적용 직전에 조건을 다시 보고, 맞으면 이 예산의 한도만 바꾸고 이 사건만 풉니다.", "적용 직전에 조건을 다시 확인해요. 맞으면 이 예산의 한도만 올리고 이번 멈춤만 풀어요."],
    ["budget/budget.ts", "기록만 해요. 창이 넘어가면 저절로 풀려요.", "기록만 해요. 다음 집계 기간이 시작되면 저절로 풀려요."],
    ["budget/budget.ts", "기록만 해요. 한도가 0 이라 창이 넘어가도 저절로 풀리지 않아요.", "기록만 해요. 한도가 0 이라 다음 집계 기간이 시작돼도 저절로 풀리지 않아요."],
    ["heartbeat/gates.ts", "멈춤을 풀고 실패 횟수를 0 으로 돌립니다. 다음 틱부터 다시 돕니다.", "멈춤을 풀고 실패 횟수를 0 으로 돌려요. 다음 정기 확인부터 다시 돌아요."],
  ];
  for (const [file, before, after] of PAIRS) {
    assert.equal(effectText(before), after, before);
    assert.ok(src(file).includes(`"${after}"`), `${file}: 새 카드 글`);
    assert.ok(!src(file).includes(`"${before}"`), `${file}: 옛 글이 새 카드에 남았다`);
  }
});

test("ORB-432 F5 스킬 카드 파일 목록 머리: 새 머리 '── 파일 목록 ──' · 옛 머리 둘 다 표로 읽는다", () => {
  const hash = `sha256:${"a".repeat(64)}`;
  const body = (header: string) => `설명: 자료\n범위: 전체(모든 프로젝트)\n출처: 사람이 직접 씀\n제안 해시: ${hash}\n\n${header}\nSKILL.md | 110B | aabbccddeeff\n\n── SKILL.md 미리보기 ──\n그대로`;
  for (const header of ["── 파일 목록 ──", "── 모든 파일 · 경로 | 바이트 | sha256 앞 12자 ──"]) {
    assert.deepEqual(approvalBodyView("skill-activate", body(header)).files, [["SKILL.md", "110B", "aabbccddeeff", ""]], header);
  }
  assert.ok(readFileSync(new URL("../../src/skills/skills.ts", import.meta.url), "utf8").includes('"── 파일 목록 ──"'));
});

test("ORB-432 F5 예산: '창' · '사건' 대신 '집계 기간' · '멈춤' - 화면과 서버 글이 한 이름", () => {
  const ui = (code("pages/budget.tsx") + code("lib/budget-view.ts") + code("lib/run-text.ts") + code("lib/deploy-text.ts")).replace(/ \/\/ .*$/gm, ""); // 줄 끝 주석 빼고
  assert.doesNotMatch(ui, /창이 |이 창에|예산 창|창 끝|이번 창|다음 창|지표·창|"사건"/);
  assert.match(code("pages/budget.tsx"), /<Section title="멈춤 기록"/);
  const server = noComments(readFileSync(new URL("../../src/budget/budget.ts", import.meta.url), "utf8"));
  assert.doesNotMatch(server, /창이 |이 창에|예산 창|지표·창|사건 카드|이 사건|사건이 /);
  assert.deepEqual(subjectParts({ kind: "budget-raise", subjectKey: "inc-1", title: "팀 예산: 예산 한도에 닿았어요 - 토큰 하루" }, () => null), [{ text: "팀 예산" }, { text: "토큰 하루 멈춤" }]);
});

const NOTE = "worktree 는 보안 샌드박스가 아니에요 - 모델은 내 OS 계정 권한으로 돌아요"; // 서버 delegate.ts SANDBOX_NOTE(A1 레인 파일 - 그대로)
const OLD_NOTE = "후보 작업공간(worktree)은 보안 샌드박스가 아니다 — 두뇌는 내 OS 계정 권한으로 돈다"; // 옛 빌드가 저장한 요약

test("ORB-432 F3 샌드박스 고지는 한 말씨로 세 자리(착수 카드 · 이슈 위임 칸 · 첫 세팅)에 한 번씩", () => {
  assert.equal(SANDBOX_TEXT, "작업 폴더(worktree)는 보안 샌드박스가 아니에요. 모델은 내 계정 권한으로 돌아요.");
  // 이슈 위임 칸 - 한 번(확인창에 같은 말을 또 하지 않는다)
  const work = code("pages/work.tsx");
  assert.equal((work.match(/\{SANDBOX_TEXT\}/g) ?? []).length, 1, "이슈 위임 칸의 고지가 한 번이 아니다");
  assert.doesNotMatch(work, /샌드박스/, "다른 말씨의 고지가 남았다(확인창 줄 등)");
  // 첫 세팅 - 같은 말
  assert.match(code("components/first-setup.tsx"), /\$\{SANDBOX_TEXT\}/);
  assert.doesNotMatch(code("components/first-setup.tsx"), /worktree 는 보안 샌드박스/);
  // 착수 카드 - 서버 본문(확인값 입력)은 두고 화면에서 같은 말로
  const body = ["이슈: x (우선순위 1 · 기능 · 1번째 판)", "담당 에이전트: a · 모델: m", "저장소: r · 기본 브랜치 main 의 커밋 abc 에서 시작", "출처: 직접 · 만든 이: 나", "", "시작하면 …", `${NOTE}.`, "후보 검사: …"].join("\n");
  const view = approvalBodyView("delegate-start", body);
  assert.ok(view.rest.split("\n").includes(SANDBOX_TEXT), view.rest);
  assert.ok(!view.rest.includes(NOTE));
});

test("ORB-432 F3 실행 줄(홈 · 실행 기록 · 이슈 기록)에서는 고지를 뺀다 - 이미 저장된 옛 요약도 화면에서 걷는다", () => {
  assert.equal(storedSummaryText(`일을 마쳤어요 - ${NOTE}`), "일을 마쳤어요");
  assert.equal(storedSummaryText(NOTE), "");
  assert.equal(storedSummaryText(OLD_NOTE), "", "옛 빌드 요약(표의 열쇠)도 걷는다");
  assert.equal(storedSummaryText("다른 요약"), "다른 요약", "모르는 글은 그대로");
  const line = runLine({ kind: "delegate", status: "running", summary: NOTE });
  assert.doesNotMatch(line.text, /샌드박스/);
  assert.notEqual(line.text.trim(), "", "고지만 있던 줄이 빈 줄이 됐다");
  assert.doesNotMatch(code("pages/runs.tsx"), /샌드박스|WORKTREE_NOTE/, "실행 기록 화면에 고지가 남았다");
});

test("ORB-432 F4 무인 실행 조건: 상태 한 문장 + 다음 행동 - 서버 · 화면 네 말씨를 한 이름으로", () => {
  const gates = noComments(readFileSync(new URL("../../src/heartbeat/gates.ts", import.meta.url), "utf8"));
  assert.ok(gates.includes('"무인 실행 조건이 없어요. 실행 환경을 docker 로 정하거나 이 PC 무인 실행을 허용해 주세요."'));
  const hb = code("pages/heartbeat.tsx");
  assert.match(hb, /no_isolated_executor: "무인 실행 조건이 없어 건너뛰었어요\. 검사는 사람이 시작해 주세요\."/);
  assert.match(hb, /NO_UNATTENDED_TEXT = "무인 실행 조건이 없어요\. 새 변경은 알리기만 하고 검사는 사람이 시작해요\."/);
  assert.match(code("lib/run-text.ts"), /no_isolated_executor: "무인 실행 조건이 없어요\. 실행 환경을 docker로 정하거나 이 PC 무인 실행을 허용해 주세요\."/);
  assert.doesNotMatch(hb + code("lib/run-text.ts"), /격리 실행 환경도|누르세요/);
});

test("ORB-432 F9 · F10 · F11 · F12 다음 행동 · 원값 · 풍선말", () => {
  // F11: 무엇을 다시 할지
  assert.equal(ESTOP_PAST_TAIL, "지금은 풀렸어요. 같은 일을 다시 시작해 주세요");
  assert.match(ESTOP_BAND_PAST, /같은 질문을 다시 보내 주세요$/, "대화 띠는 '다시 보내' 로 바꿔 쓴다(치환이 빗나가면 안 된다)");
  const gitlab = readFileSync(new URL("../../src/tracker/gitlab.ts", import.meta.url), "utf8");
  assert.match(gitlab, /GitLab 이 토큰을 받지 않았어요\(\$\{res\.status\}\)\. 트래커 화면에서 토큰 환경변수 이름과 토큰 권한을 확인해 주세요\./);
  const doctor = readFileSync(new URL("../../src/exec/doctor.ts", import.meta.url), "utf8");
  assert.match(doctor, /이 PC에서 \$\{tool\} 실행 파일을 찾지 못했어요\. \$\{tool\}\$\{josa\(tool, "을", "를"\)\} 설치하고 Orbit을 다시 띄워 주세요\. 실행 환경에서 「연결 확인」을 눌러 주세요\./);
  assert.match(doctor, /if \(!r\.started\) return no\(missingTool\(tool\)\);/);
  // F9: 사람처럼 말하지 않기 · 토큰 두 값의 뜻
  assert.match(readFileSync(new URL("../../src/org/runs.ts", import.meta.url), "utf8"), /"실행이 끝났다는 신호 없이 멈췄어요\. 결과는 쓰지 않고 실패로 닫았어요\."/);
  assert.match(code("pages/runs.tsx"), /토큰 입력 \{num\(r\.usage\.in\)\} · 출력 \{num\(r\.usage\.out\)\}/);
  // F10: ESTOP_WAIT 는 비교에만, 보이는 글에는 틱 · 긴 줄표 없음
  const work = code("pages/work.tsx");
  assert.match(work, /x\.result === ESTOP_WAIT/);
  assert.match(work, /"시작 카드가 적용됐지만 모두 멈춤 중이라 시작하지 않아요\. 모두 멈춤을 풀면 다음 정기 확인 때 시작해요\."/);
  assert.doesNotMatch(work.replace(/const ESTOP_WAIT = "[^"]*";/, "").replace(/ \/\/ .*$/gm, ""), /다음 틱|하트비트 틱/);
  // F12: '오늘 0/20' 의 뜻을 보이는 글로
  const ch = code("pages/channels.tsx");
  assert.match(ch, /오늘 보낸 알림 \{t\.nonUrgentSent\}\/\{t\.cap\}\(긴급 제외\)/);
  assert.match(ch, /label: "하루 알림 상한\(긴급 제외\)"/);
});

// ── F15 금지 낱말(ORB-291 hold-text 방식) - 화면 글(주석 아닌 줄의 문자열 · JSX 글)에 옛 이름 · 긴 줄표가 다시 들어오면 알린다 ──
// 빼는 것: A2 레인 파일(observe · exec · deploy - 미룬 글), 바꿔 보이기 표의 열쇠(옛 서버 글 그대로여야 한다), 정규식 · DB 고정 표지(ESTOP_WAIT).
const LANE_A2 = /^pages\/(observe|exec)\.tsx$|^components\/deploy\.tsx$|^lib\/observe\.ts$|^components\/ui\//;
test("ORB-432 F15 화면 글에 금지 낱말이 없다 - 장소 · 비상 정지 · 권장 · 문장 안 머지 · 긴 줄표", () => {
  const root = new URL("../../ui/src/", import.meta.url);
  const files: string[] = [];
  const walk = (dir: URL, rel: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(new URL(`${e.name}/`, dir), `${rel}${e.name}/`);
      else if (/\.(ts|tsx)$/.test(e.name)) files.push(`${rel}${e.name}`);
    }
  };
  walk(root, "");
  assert.ok(files.length > 50, `시험 전제: 화면 파일 ${files.length}개`);
  const hits = files.filter((f) => !LANE_A2.test(f)).flatMap((f) => bannedHits(f, readFileSync(new URL(f, root), "utf8")));
  assert.deepEqual(hits, []);
  // 약화 사본: 금지 낱말을 하나씩 넣은 글은 잡는다(시험이 무디지 않은지)
  for (const bad of ['text: "비상 정지"', 'hint: "격리 장소에서 돌아요"', 'label: "(권장)"', 'why: "머지해도 돼요"', 'why: "멈췄어요 — 다시 해 주세요"']) {
    assert.equal(bannedHits("x.tsx", `  const a = { ${bad} };`).length, 1, bad);
  }
  assert.equal(bannedHits("x.tsx", '  "옛 글 — 머지": "새 글",').length, 0, "표의 열쇠는 옛 글 그대로");
  assert.equal(bannedHits("x.tsx", '  const t = ok ? "머지해도 돼요" : "아니에요";').length, 1, "삼항식의 앞 글은 열쇠가 아니다");
  assert.equal(bannedHits("x.tsx", "        답하면 접수만 돼요. 머지하려면 「적용」을 눌러 주세요.").length, 1, "따옴표 없는 JSX 글 줄");
  assert.equal(bannedHits("x.tsx", "        저장소를 붙였어요.").length, 0, "'저장소'는 '장소'가 아니다");
  assert.equal(bannedHits("x.tsx", '  if (g === "옛 글 — 머지") return x;').length, 0, "저장된 옛 글과의 비교는 그대로");
  // ORB-436: {식} 곁에 붙은 JSX 글도 화면 글이다(전에는 >…< 사이에 {식}이 있으면 그 줄 글을 통째로 건너뛰었다)
  assert.equal(bannedHits("x.tsx", "      <p>대상 {name} 장소에서 돌아요</p>").length, 1, "{식} 뒤의 글");
  assert.equal(bannedHits("x.tsx", "      <span>권장 {n}개 {x}</span>").length, 1, "{식} 앞의 글");
  assert.equal(bannedHits("x.tsx", "      <p>{n}건 — 끝났어요</p>").length, 1, "{식} 곁의 긴 줄표");
  assert.equal(bannedHits("x.tsx", "      {ok && <b>{a}</b>} 머지해도 돼요").length, 1, "줄 끝까지 이어지는 글");
  assert.equal(bannedHits("x.tsx", "  } else { return 장소; }").length, 0, "한글이 든 코드 조각이 아니라 글만 - 식별자는 아니다");
  assert.equal(bannedHits("x.tsx", '  const f = (d) => d.replace(/^옛 글 — 머지/, "새 글");').length, 0, "=> 뒤의 정규식(옛 글 알아보기)은 화면 글이 아니다");
  assert.equal(bannedHits("x.tsx", '  const old = (d) => /^옛 글 — 머지/.test(d);').length, 0, "=> 의 > 는 태그 끝이 아니다");
  assert.equal(bannedHits("x.tsx", '  if (x) { y } else s = s.replace(/옛 글 — 머지/, "새 글");').length, 0, "} 뒤의 정규식 리터럴은 글이 아니다");
  assert.equal(bannedHits("x.tsx", '      <Why why={w} />저장소 {n}개').length, 0, "스스로 닫는 태그 뒤 글은 읽되 '저장소'는 '장소'가 아니다");
  assert.equal(bannedHits("x.tsx", '      <Why why={w} />격리 장소 {n}개').length, 1, "스스로 닫는 태그 뒤 글");
  // 리뷰 C 낮음: 「: /경로 …</p>」를 정규식으로 읽어 닫는 태그까지 지우면 글이 사라진다 - 닫는 / 뒤가 . , ) ; ] · 줄 끝일 때만 정규식
  assert.equal(bannedHits("x.tsx", "      <p>경로: /var 격리 장소</p>").length, 1, ": 뒤의 경로는 글이다");
  assert.equal(bannedHits("x.tsx", "      <p>(/etc 아래 격리 장소)</p>").length, 1, "( 뒤의 경로는 글이다");
  assert.equal(bannedHits("x.tsx", "      <p>a, /b 격리 장소</p>").length, 1, ", 뒤의 경로는 글이다");
  assert.equal(bannedHits("x.tsx", '  const ok = [/옛 글 — 머지/, /권장/];').length, 0, "] , 앞에서 끝나는 정규식 리터럴은 그대로 지운다");
  assert.equal(bannedHits("x.tsx", '  // 주석의 비상 정지').length, 0, "주석은 화면 글이 아니다");
});

test("ORB-432 기준서 50개 남은 것 - 읽는 사람을 '사람'이라 부르지 않기 · 명사 서술 · 무엇을 가렸는지 · 이중 부정 · 내부 구조 말", () => {
  const items = Array.from({ length: 29 }, (_, i) => att("decide", `#/approvals/${i}`, `카드 ${i}`));
  assert.equal(headline(home({ dir: { attention: { items } } })), "결정 29건이 기다려요");
  assert.doesNotMatch(code("pages/home.tsx"), /사람이 볼 일/);
  assert.match(code("pages/approvals.tsx"), /선택한 답은 접수한 뒤 적용해요\. 적용해야 효력이 생겨요\./); // 18번
  const changes = code("components/repo-changes.tsx");
  assert.match(changes, /비밀이거나 비밀인지 확인하지 못한 줄은 이 화면에서만 가려요\./); // 31번
  assert.doesNotMatch(changes, /가림은 이 화면에만 적용돼요/);
  const repo = code("pages/repo.tsx");
  assert.match(repo, /이 카드는 시작과 끝 커밋 사이의 변경만 다뤄요\./); // 32번
  assert.doesNotMatch(repo, /그 두 커밋 사이로 와요|알려진 미확인 항목 없음/); // 32 · 33번
  assert.match(repo, /title="따로 확인할 항목이 없어요"/);
  assert.match(code("components/provenance.tsx"), /note="Orbit 이 이 변경으로 직접 돌린 검사예요\. 판정 규칙을 통과한 것만 통과로 쳐요\."/); // 34번
  assert.match(code("components/merge-gate.tsx"), /검사 통과, 리뷰, 지적 처리, 승인 적용이 모두 지금 변경과 정책 기준이에요\./); // 36번
  const decision = code("lib/decision.ts");
  assert.doesNotMatch(decision, /머지 게이트의 입력/); // 35번과 같은 말씨
  assert.match(decision, /적용해도 merge 게이트가 '사람 승인'으로 세지 않아요/);
  assert.match(code("pages/heartbeat.tsx"), /<Section title="프로젝트별 담당"/); // 46번
  assert.deepEqual(JENKINS_NEEDS.slice(0, 2), [
    "job에 ORBIT_DEPLOYMENT_ID와 ORBIT_COMMIT을 하나씩 추가해 주세요.",
    "두 이름에는 문자열 매개변수를 써 주세요. 선택이나 텍스트는 안 돼요.",
  ]); // 49번
  assert.doesNotMatch(code("lib/deploy-guide.ts"), /파라미터 ORBIT_/);
});

test("ORB-432 F9 실행 줄: 요약 끝 '(failed)' 원값은 표지로만, 끝 신호 없는 실행은 한 말씨로", () => {
  const base = { kind: "delegate", refs: {} };
  // 홈 · 이슈 기록도 쓰는 runLine - 문장 안 영어 원값을 걷고 코드 표지로
  const failed = runLine({ ...base, status: "failed", outcome: "brain:failed", summary: "모델이 일을 마치지 못했어요(failed)", error: null });
  assert.equal(failed.text, "모델이 일을 마치지 못했어요");
  assert.equal(failed.code, "failed");
  // 서버 이유 글과 머리 글이 같은 사건을 두 말씨로 말하지 않는다 - 같은 첫 문장은 한 번만
  const lease = runLine({ ...base, status: "failed", outcome: "lease-expired", summary: "", error: "실행이 끝났다는 신호 없이 멈췄어요. 결과는 쓰지 않고 실패로 닫았어요." });
  assert.deepEqual([lease.text, lease.code, lease.reason], ["실행이 끝났다는 신호 없이 멈췄어요", "lease-expired", "결과는 쓰지 않고 실패로 닫았어요."]);
  // 이미 저장된 옛 서버 글도 같은 말씨로 보인다(저장 글은 그대로)
  const old = runLine({ ...base, status: "failed", outcome: "lease-expired", summary: "", error: "실행이 끝을 알리지 못하고 사라졌어요 - 결과를 믿지 않아요" });
  assert.equal(old.reason, "결과는 쓰지 않고 실패로 닫았어요.");
  const orphan = runLine({ ...base, status: "failed", outcome: "orphaned", summary: "", error: "실행이 끝났다는 신호 없이 멈췄어요. 결과는 쓰지 않고 실패로 닫았어요." });
  assert.equal(orphan.text, "실행하던 프로그램이 사라졌어요");
  assert.doesNotMatch(`${orphan.text} ${orphan.reason}`, /닫았어요[^]*닫았어요/, "'닫았어요'를 두 번");
  // 모르는 이유 글은 그대로(사실을 지우지 않는다)
  assert.equal(runLine({ ...base, status: "failed", outcome: "lease-expired", summary: "", error: "다른 이유예요" }).reason, "다른 이유예요");
});
