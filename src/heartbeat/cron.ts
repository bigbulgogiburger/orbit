// 5칸 cron 일정(분 시 일 월 요일) - 자체 해석, 시각은 UTC. 쓸 수 있는 글자는 `*`·숫자·`,`·`-`·`/` 뿐이다(이름·L·W·#·? 없음).
// 일과 요일이 둘 다 `*` 로 시작하지 않으면 둘 중 하나만 맞아도 되고, 하나라도 `*` 로 시작하면 둘 다 맞아야 한다(Vixie cron). 요일 7 은 일요일(0)과 같다.
import { OrbitError } from "../core/errors.ts";

export type Cron = { text: string; minute: Set<number>; hour: Set<number>; dom: Set<number>; month: Set<number>; dow: Set<number>; domStar: boolean; dowStar: boolean };

const FIELDS: readonly [string, number, number][] = [
  ["분", 0, 59],
  ["시", 0, 23],
  ["일", 1, 31],
  ["월", 1, 12],
  ["요일", 0, 7],
];

const bad = (msg: string): OrbitError => new OrbitError("BAD_INPUT", `일정(cron) ${msg}`);

function field(s: string, [name, min, max]: readonly [string, number, number]): Set<number> {
  const out = new Set<number>();
  for (const part of s.split(",")) {
    const m = /^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/.exec(part);
    if (m === null) throw bad(`${name} 칸을 읽지 못했어요: ${part}`);
    const range = m[1] as string;
    const step = m[2] === undefined ? 1 : Number(m[2]);
    let lo = min;
    let hi = max;
    if (range !== "*") {
      const [a, b] = range.split("-");
      lo = Number(a);
      hi = b !== undefined ? Number(b) : m[2] !== undefined ? max : lo;
    }
    if (lo < min || hi > max || lo > hi) throw bad(`${name} 칸은 ${min}~${max} 이에요: ${part}`);
    if (step < 1) throw bad(`${name} 칸의 간격은 1 이상이에요: ${part}`);
    for (let v = lo; v <= hi; v += step) out.add(name === "요일" && v === 7 ? 0 : v);
  }
  return out;
}

export function parseCron(text: unknown): Cron {
  if (typeof text !== "string") throw bad("은 글이어야 해요");
  const t = text.trim();
  if (t.length === 0 || t.length > 100) throw bad("은 1~100자예요");
  const parts = t.split(/\s+/);
  if (parts.length !== 5) throw bad(`은 분 시 일 월 요일 5칸으로 적어요. 지금은 ${parts.length}칸이에요`);
  const [mi, ho, dm, mo, dw] = parts.map((p, i) => field(p, FIELDS[i] as [string, number, number]));
  return {
    text: parts.join(" "),
    minute: mi as Set<number>,
    hour: ho as Set<number>,
    dom: dm as Set<number>,
    month: mo as Set<number>,
    dow: dw as Set<number>,
    domStar: (parts[2] as string).startsWith("*"),
    dowStar: (parts[4] as string).startsWith("*"),
  };
}

// 보통 cron(Vixie)과 같다: 일·요일 칸 중 하나라도 `*` 로 시작하면(`*/2` 포함) 둘 다 맞아야 하고, 아니면 하나만 맞아도 된다.
// `*` 로 시작해도 칸의 값 집합은 그대로 본다 - `*/2` 를 "매일" 로 넘기지 않는다(Codex r1).
function dayMatches(c: Cron, t: Date): boolean {
  const d = c.dom.has(t.getUTCDate());
  const w = c.dow.has(t.getUTCDay());
  return c.domStar || c.dowStar ? d && w : d || w;
}

const YEARS = 5;

/** after 보다 뒤(분 단위)의 첫 시각. 5년 안에 오지 않는 일정(예: 2월 30일)이면 null. */
export function nextRun(c: Cron, after: Date): Date | null {
  const t = new Date(after.getTime());
  t.setUTCSeconds(0, 0);
  t.setUTCMinutes(t.getUTCMinutes() + 1);
  const limit = after.getTime() + YEARS * 366 * 24 * 3600_000;
  while (t.getTime() <= limit) {
    if (!c.month.has(t.getUTCMonth() + 1)) {
      t.setUTCMonth(t.getUTCMonth() + 1, 1);
      t.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(c, t)) {
      t.setUTCDate(t.getUTCDate() + 1);
      t.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!c.hour.has(t.getUTCHours())) {
      t.setUTCHours(t.getUTCHours() + 1, 0, 0, 0);
      continue;
    }
    if (!c.minute.has(t.getUTCMinutes())) {
      t.setUTCMinutes(t.getUTCMinutes() + 1, 0, 0);
      continue;
    }
    return t;
  }
  return null;
}
