// ORB-266 - 디자인 일관성: 머리 순서(제목 → 부제 → 상태 칩) · 만들기 주 버튼은 머리 오른쪽 하나(양식으로 초점 이동) ·
// 위 막대 제목 = 사이드바 이름 · 사이드바 아이콘 서로 다름 · 양식 모양(칸 이름 13px·알약 고르기 상자·오른쪽 주 버튼) ·
// 고정폭은 id 에만 · 홈 피드 오브 움직임 상한. 화면 시험은 React 없이 소스를 읽고, 순수 함수는 직접 부른다(ui/CLAUDE.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FEED_MOTION_MAX, feedMotion, repeatsAuthor } from "../../ui/src/lib/feed-motion.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const headerOf = (src: string): string => {
  const at = src.indexOf("<PageHeader");
  assert.ok(at >= 0, "PageHeader 가 없다");
  const end = src.indexOf("\n      />", at);
  assert.ok(end > at, "PageHeader 끝을 못 찾았다");
  return src.slice(at, end);
};

test("ORB-266 머리: 부제가 상태 칩보다 먼저 · 승인 카드 상세에 장식 아이콘 타일 없음(에이전트 얼굴은 대상 자신이라 둔다)", () => {
  const c = ui("components/common.tsx");
  const h = c.slice(c.indexOf("export function PageHeader"), c.indexOf("export function Section"));
  assert.ok(h.indexOf("{description &&") < h.indexOf("{meta &&"), "상태 칩 줄이 부제보다 먼저 온다");
  const ap = ui("pages/approvals.tsx");
  const detail = ap.slice(ap.indexOf('crumbs={[{ label: "승인 카드"'), ap.indexOf("meta={", ap.indexOf('crumbs={[{ label: "승인 카드"')));
  assert.ok(detail.length > 0);
  assert.doesNotMatch(detail, /icon=\{/, "승인 카드 상세에 장식 아이콘 타일이 남았다");
  assert.doesNotMatch(ap, /<Stamp\b/);
  // ORB-295 Z-22: 에이전트 얼굴은 머리 왼쪽 타일(icon)이 아니라 상태 줄(meta) 맨 앞 - 이동 경로·제목이 다른 상세와 같은 자리에서 시작
  const org = ui("pages/org.tsx");
  const head = org.slice(org.indexOf('crumbs={[{ label: "에이전트·조직도"'), org.indexOf("actions={", org.indexOf('crumbs={[{ label: "에이전트·조직도"')));
  assert.ok(head.length > 0);
  assert.doesNotMatch(head, /icon=\{/, "에이전트 상세 머리에 왼쪽 그림이 남아 제목이 밀린다");
  assert.match(head, /meta=\{\s*<>[\s\S]{0,300}<Mascot look=\{a\.look\} seed=\{a\.id\} mood=\{mood\} size=\{56\}/, "에이전트 상세의 얼굴이 빠졌다");
});

test("ORB-266 위 막대 제목 = 사이드바 이름, 사이드바 아이콘은 화면마다 다르다(모니터링 ≠ 실행 기록)", () => {
  const app = ui("app.tsx");
  const side = ui("components/app-sidebar.tsx");
  const label = (key: string): string => new RegExp(`key: "${key}", label: "([^"]+)"`).exec(side)![1]!;
  assert.match(app, new RegExp(`agent: "${label("org")}",`), "에이전트 상세 위 막대가 사이드바 이름과 다르다");
  assert.match(app, new RegExp(`repo: "${label("projects")}",`), "변경 화면 위 막대가 사이드바 이름과 다르다");
  const icons = [...side.matchAll(/\{ key: "([^"]+)", label: "[^"]+", href: "[^"]+", icon: (\w+)/g)].map((m) => [m[1]!, m[2]!] as const);
  assert.ok(icons.length >= 15, `사이드바 항목을 다 못 읽었다: ${icons.length}`);
  const seen = new Map<string, string>();
  for (const [key, icon] of icons) {
    assert.equal(seen.get(icon), undefined, `${key} 와 ${seen.get(icon)} 가 같은 아이콘 ${icon}`);
    seen.set(icon, key);
  }
});

test("ORB-266 만들기 주 버튼은 머리 오른쪽(채운 알약) - 양식이 본문에 있으면 jumpToForm 으로 그 칸에 초점, 칸 머리의 투명 '추가' 없음", () => {
  for (const [page, id] of [["pages/trackers.tsx", "add-tracker"], ["pages/heartbeat.tsx", "routines"], ["pages/budget.tsx", "new-policy"], ["pages/skills.tsx", "skill-draft"], ["pages/memory.tsx", "memo-new"]] as const) {
    const src = ui(page);
    const head = headerOf(src);
    if (page === "pages/trackers.tsx") {
      // ORB-510 R14: 머리 버튼은 목록이 있을 때만(빈 목록이면 빈 상태 안에 같은 열기) - 열기(openAdd)가 양식 칸으로 초점을 옮긴다
      assert.match(head, /actions=\{canAdd && ts\.length > 0 && \(\s*<Button[^>]*onClick=\{openAdd\}/);
      assert.match(src, new RegExp(`const openAdd = \\(\\) => \\{ setAdding\\(true\\); requestAnimationFrame\\(\\(\\) => jumpToForm\\("${id}"\\)\\); \\};`));
      assert.match(src, /showAdd && <Section variant="boxed"/);
    } else if (["pages/budget.tsx", "pages/skills.tsx", "pages/memory.tsx"].includes(page)) {
      assert.match(head, /actions=[\s\S]*<Button[\s\S]*set(?:Creating|NoteOpen)\(\(v\) => !v\)/, `${page}: 머리 버튼이 만들기를 열지 않는다`);
      assert.match(head, new RegExp(`jumpToForm\\("${id}"\\)`), `${page}: 열 때 양식 칸으로 초점을 옮기지 않는다`);
      assert.doesNotMatch(head, /variant="ghost"[\s\S]*새 스킬 만들기|variant="ghost"[\s\S]*메모 남기기/);
    } else if (page === "pages/heartbeat.tsx") {
      assert.match(head, /actions=[\s\S]*<Button[\s\S]*setAdding\(true\)[\s\S]*jumpToForm\("routines"\)/);
    } else {
      assert.match(head, new RegExp(`actions=[\\s\\S]*<Button\\s+size="sm"\\s+className="rounded-full"[\\s\\S]*jumpToForm\\("${id}"\\)`), `${page}: 머리 주 버튼이 양식(${id})으로 가지 않는다`);
    }
    assert.match(src, new RegExp(`<Section[^>]*\\bid="${id}"`), `${page}: 양식 칸에 id=${id} 가 없다`);
  }
  assert.match(headerOf(ui("pages/exec.tsx")), /actions=[\s\S]*<Button asChild[\s\S]*<a href="#\/exec\/new"><Plus \/> 실행 환경 만들기/);
  assert.match(ui("lib/route.ts"), /\["execAdd", "\/exec\/new"\]/);
  assert.match(ui("app.tsx"), /case "execAdd": return <ExecAddPage query=\{r\.query\} \/>/);
  assert.match(ui("app.tsx"), /getElementById\("view"\)[\s\S]*main\?\.focus\(\{ preventScroll: true \}\)/);
  const hb = ui("pages/heartbeat.tsx");
  assert.doesNotMatch(hb, /variant="ghost"[^>]*>\s*<CalendarClock \/> \{adding \? "닫기" : "점검 추가"\}/, "하트비트 '점검 추가'가 아직 칸 머리 투명 버튼이다");
  const st = ui("pages/settings.tsx");
  assert.match(headerOf(st), /actions=[\s\S]*openCreate\("person"\)[\s\S]*사람 추가/, "사람 추가가 머리에 없다");
  assert.doesNotMatch(st, /variant="ghost"[^>]*onClick=\{\(\) => openCreate\("person"\)\}/, "사람 칸 머리의 투명 '추가'가 남았다");
  const c = ui("components/common.tsx");
  assert.match(c, /export function jumpToForm\(id: string\): void \{[\s\S]{0,200}closest\("section"\)[\s\S]{0,300}\.focus\(\{ preventScroll: true \}\)/);
});

test("ORB-266 양식 모양: 배포·모니터링·하트비트의 칸 이름 13px 굵게 · 고르기 상자 알약 36px · 제출 버튼 오른쪽 알약", () => {
  const d = ui("components/deploy.tsx");
  assert.equal((d.match(/<form (?:ref=\{formRef\} )?className=\{DEPLOY_FORM\}/g) ?? []).length, 2, "배포 양식 둘이 공통 템플릿을 쓰지 않는다");
  const form = /const DEPLOY_FORM =\s*"([^"]+)"/.exec(d)?.[1] ?? "";
  // ORB-510 R13: 배포 칸 고르기는 공용 NativeSelect - 상자 모양(h-8 · rounded-md · bg-card)은 양식이 아니라 그 부품이 가진다
  assert.match(d, /<Field label="대상 이름"/); assert.ok(form.split(" ").includes("[&_button[type=submit]]:justify-self-end"), "배포 양식에 [&_button[type=submit]]:justify-self-end 없음"); assert.doesNotMatch(form, /rounded-4xl|rounded-full/);
  const nativeSelect = /<select\s+data-slot="native-select"[\s\S]*?className="([^"]+)"/.exec(ui("components/ui/native-select.tsx"))?.[1] ?? "";
  for (const cls of ["h-8", "rounded-md", "bg-card"]) assert.ok(nativeSelect.split(" ").includes(cls), `공용 고르기 상자에 ${cls} 없음`);
  assert.doesNotMatch(d, /<select\b/, "배포 양식에 맨 select 가 남았다");
  const o = ui("pages/observe.tsx");
  // 2026-11 디자인 기준(ORB-367): 모니터링 양식은 공용 Field(칸 이름 13px/500 은 Field 가 그린다)와 공용 NativeSelect(모양은 레인 F) -
  // 화면이 따로 지은 알약 고르기 상자·지역 칸 이름은 남지 않는다.
  assert.match(o, /import \{[^}]*\bField\b[^}]*\} from "@\/components\/common";/);
  assert.match(o, /import \{ NativeSelect, NativeSelectOption \} from "@\/components\/ui\/native-select";/);
  assert.doesNotMatch(o, /function Field\(|const selectClass|rounded-4xl|<select\b/);
  const hb = ui("pages/heartbeat.tsx");
  const rt = hb.slice(hb.indexOf('id="rt-project"') - 400, hb.indexOf("</form>", hb.indexOf('id="rt-project"')));
  assert.doesNotMatch(rt, /text-\[(?:10|11)px\]/, "양식에 12px 미만 글자");
  assert.equal((rt.match(/<Field label=/g) ?? []).length, 4);
  assert.match(rt, /className="rounded-md px-5"/);
  assert.match(ui("components/spec-form.tsx"), /<Field key=\{f\.name\} label=\{f\.label\} htmlFor=\{id\}/, "기준(SpecForm)이 바뀌었다면 이 시험의 기준도 다시 보라");
});

test("ORB-266 고정폭은 id 에만 - 실행 환경 요약 문장 줄은 보통 글꼴 · 프로젝트 카드 꼬리는 이름과 숫자가 갈라지지 않음", () => {
  const e = ui("pages/exec.tsx");
  assert.match(e, /<p className="break-words">\{summary\(l\)\}<\/p>/);
  assert.doesNotMatch(e, /font-mono[^"]*" title=\{summary\(l\)\}/);
  const p = ui("pages/projects.tsx");
  assert.match(p, /meta=\{`저장소 \$\{p\.repos\.length\}개 · 에이전트/);
  assert.match(p, /명 · 열린 이슈 \$\{work\}/);
  assert.match(p, /<ListRow key=\{p\.id\}/);

});

test("ORB-266 홈 피드 오브: 움직이는 오브는 위에서 상한개까지, 같은 에이전트가 이어지면 둘째부터 가만히·표정 없이", () => {
  assert.equal(FEED_MOTION_MAX, 3);
  assert.deepEqual(feedMotion(["a", "a", "a", "b", "c", "d", "e"]), [true, false, false, true, true, false, false]);
  assert.deepEqual(feedMotion(["a", "b", "a", "b"], 10), [true, true, true, true], "이어지지 않으면 같은 에이전트라도 움직인다");
  assert.deepEqual(feedMotion([]), []);
  const many = feedMotion(Array.from({ length: 160 }, (_, i) => `x${i}`));
  assert.equal(many.filter(Boolean).length, FEED_MOTION_MAX, "160장이어도 움직이는 오브는 상한개");
  assert.equal(repeatsAuthor(["a", "a"], 1), true);
  assert.equal(repeatsAuthor(["a", "b"], 1), false);
  assert.equal(repeatsAuthor(["a"], 0), false);
  const h = ui("pages/home.tsx");
  assert.match(h, /const motion = feedMotion\(authors\);/);
  // 카드가 목록 줄이 됐어도(ORB-363) 같은 규칙: 움직임 상한·이어지는 같은 에이전트는 표정 없이
  assert.match(h, /<FeedCard key=\{it\.key\} item=\{it\} still=\{!motion\[i\]\} repeat=\{repeatsAuthor\(authors, i\)\} wrap=\{wrap\} \/>/);
  assert.match(h, /className=\{cn\("shrink-0", still && "mascot-still"\)\}/);
  assert.match(h, /mood=\{face\}/);
  const css = ui("index.css");
  assert.match(css, /\.mascot-still \.mascot,\n\.mascot-still \.mascot \* \{\n {2}animation: none !important;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,200}animation-iteration-count: 1 !important;/);
});
