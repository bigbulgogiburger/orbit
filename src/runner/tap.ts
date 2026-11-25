// TAP 요약을 직접 읽는다 - 종료 코드 0 을 성공으로 치지 않기 위해서다.
// node:test 의 요약: `# tests N` = pass + fail + cancelled + skipped + todo (실측).
import type { ReportCounts } from "../contract/types.ts";

export type TapResult = { parsed: true; counts: ReportCounts } | { parsed: false; reason: string };

const KEYS = ["tests", "pass", "fail", "cancelled", "skipped", "todo"] as const;

export function parseTap(text: string): TapResult {
  // `npm test` 같은 실행기는 TAP 앞에 안내 줄(`> test`)을 찍는다 - 첫 `TAP version N` 줄부터 읽는다.
  const all = text.split(/\r?\n/);
  const start = all.findIndex((l) => /^TAP version \d+\s*$/.test(l));
  if (start === -1) return { parsed: false, reason: "TAP 머리 줄이 없어요" };
  const lines = all.slice(start);

  const seen = new Map<string, number[]>();
  for (const line of lines) {
    const m = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (m === null) continue;
    const key = m[1] as string;
    const list = seen.get(key) ?? [];
    list.push(Number(m[2]));
    seen.set(key, list);
  }
  const n: Record<(typeof KEYS)[number], number> = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  for (const k of KEYS) {
    const values = seen.get(k);
    if (values === undefined) return { parsed: false, reason: `요약 줄 '# ${k}' 가 없어요` };
    // 같은 요약이 둘 이상이면 어느 쪽이 진짜인지 알 수 없다(테스트 출력이 흉내 낸 경우 포함).
    if (values.length > 1) return { parsed: false, reason: `요약 줄 '# ${k}' 가 ${values.length}번 나와요` };
    const v = values[0] as number;
    if (!Number.isSafeInteger(v)) return { parsed: false, reason: `요약 줄 '# ${k}' 값이 너무 커요` };
    n[k] = v;
  }
  // 본문 맨 앞 줄의 `not ok`(TODO·SKIP 지시어가 없는 것)가 있는데 요약은 실패 0 이면 서로 모순이다.
  const notOk = lines.filter((l) => /^not ok\b/.test(l) && !/#\s*(?:TODO|SKIP)\b/i.test(l)).length;
  if (notOk > 0 && n.fail + n.cancelled === 0) return { parsed: false, reason: `본문에 실패(not ok ${notOk}건)가 있는데 요약 fail 은 0 이에요` };
  const sum = n.pass + n.fail + n.cancelled + n.skipped + n.todo;
  if (n.tests !== sum) return { parsed: false, reason: `요약이 서로 안 맞아요(tests ${n.tests} ≠ 합 ${sum})` };
  return { parsed: true, counts: { run: n.tests, passed: n.pass, failed: n.fail + n.cancelled, skipped: n.skipped + n.todo } };
}
