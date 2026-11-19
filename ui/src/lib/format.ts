// 시간·글자 다듬기.

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const d = (now - Date.parse(iso)) / 1000;
  if (!Number.isFinite(d)) return "";
  if (d < 0) {
    const f = -d;
    if (f < 60) return "곧";
    if (f < 3600) return `${Math.floor(f / 60)}분 뒤`;
    if (f < 86400) return `${Math.floor(f / 3600)}시간 뒤`;
    return `${Math.round(f / 86400)}일 뒤`;
  }
  if (d < 45) return "방금";
  if (d < 3600) return `${Math.max(1, Math.floor(d / 60))}분 전`;
  if (d < 86400) return `${Math.floor(d / 3600)}시간 전`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)}일 전`;
  return new Date(iso).toLocaleDateString("ko-KR");
}

export function absTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? iso : t.toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "medium" });
}

export const short = (s: string | null | undefined, n = 10): string => (typeof s === "string" ? s.slice(0, n) : "");

export function greeting(d = new Date()): string {
  const h = d.getHours();
  if (h < 5) return "늦은 밤이에요";
  if (h < 11) return "좋은 아침이에요";
  if (h < 17) return "좋은 오후예요";
  if (h < 21) return "좋은 저녁이에요";
  return "편안한 밤이에요";
}

/** 문자열 → 0..2^32 (FNV-1a). 색·모양 고르기에만 쓴다. */
export function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function initials(name: string): string {
  const t = name.trim();
  if (t === "") return "?";
  const words = t.split(/[\s._-]+/).filter(Boolean);
  if (/^[가-힣]/.test(t)) return t.length >= 3 ? t.slice(1, 3) : t.slice(0, 2);
  if (words.length >= 2) return (words[0]!.charAt(0) + words[1]!.charAt(0)).toUpperCase();
  return t.slice(0, 2).toUpperCase();
}

export const usd = (n: number) => `$${n.toFixed(n >= 1 ? 2 : 4)}`;
export const num = (n: number) => n.toLocaleString("ko-KR");

/** 다음 UTC 자정을 이 PC 시간대로 알려 준다. 날짜 경계는 서버 기준을 유지한다. */
export function utcWindowNote(now: string): string {
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return "하루와 한 달은 UTC 기준이에요. 다음 시작 시각은 확인 못 했어요.";
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
  return `하루와 한 달은 UTC 기준이에요. 다음 하루는 이 PC 시각 ${localStamp(next.toISOString())}에 시작해요.`;
}

/** 기한·시각을 화면 한 꼴로(ORB-271) — 이 PC 시각, "11월 15일 (토) 오전 6:23". 못 읽으면 원문. */
export function localStamp(iso: string): string {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? iso : t.toLocaleString("ko-KR", { month: "long", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** 기한 = 한 꼴 시각 + 지남/남음. past 는 색(지남이면 경고)에 쓴다. */
export function deadlineText(iso: string, now = Date.now()): { text: string; past: boolean } {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return { text: iso, past: false };
  const past = at <= now;
  return { text: `${localStamp(iso)} · ${past ? `${span(now - at)} 지남` : `${span(at - now)} 남음`}`, past };
}

/** 걸린·남은 시간(밀리초) → "약 9초"·"20분"·"1시간 5분"·"2일 3시간". 0.5초 밑은 "1초 안". */
export function span(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "모름";
  if (ms < 500) return "1초 안";
  const s = Math.round(ms / 1000);
  if (s < 60) return `약 ${s}초`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 === 0 ? `${h}시간` : `${h}시간 ${m % 60}분`;
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? `${d}일` : `${d}일 ${h % 24}시간`;
}

const ISO_AT = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?Z`;
const UTC_AT = String.raw`\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})? \(UTC\)`;
// 뒤에 ' — 설명'이 붙은 줄도 같은 꼴(기억 결정 줄 '적용: <시각> — 배포 승인을 적용했어요', ORB-315 재확인)
const LABELED = new RegExp(String.raw`^([가-힣][가-힣 ]{0,15}): (${ISO_AT}|${UTC_AT})( - .*)?$`);

/**
 * 서버가 쓴 본문의 "이름: 시각" 줄(처음·마지막·해결 기한 …)만 이 PC 시각 한 꼴로 바꾼다 — ISO 원문·"(UTC)" 꼴 둘 다.
 * 증거는 그대로 둔다: "[자료…]" 표시 줄 뒤(관측 로그 조각 — src/observe/group.ts incidentBody)와 ``` 울타리 안은 바꾸지 않는다
 * (로그의 "발생 시각: …" 같은 줄도 초·시간대가 사라지면 안 된다, Codex ORB-271 r1 MAJOR).
 */
/**
 * 예산 창 끝처럼 서버가 날짜만 UTC 로 쓴 글("2026-11-16 0시(UTC)")을 이 PC 시각으로(ORB-291 Z-31). 그 밖의 글은 그대로.
 */
export function localizeDayStarts(text: string): string {
  return text.replace(/(\d{4}-\d{2}-\d{2}) 0시\(UTC\)/g, (all, day: string) => {
    const stamp = localStamp(`${day}T00:00:00Z`);
    return stamp === `${day}T00:00:00Z` ? all : stamp;
  });
}

export function localizeTimes(text: string): string {
  let evidence = false;
  // 열린 울타리(``` 또는 ~~~, 길이 포함) — 같은 글자로 같거나 더 긴 줄만 닫는다(CommonMark). 안쪽의 짧은 ``` 는 내용(Codex r2 MAJOR).
  let fence: string | null = null;
  return text
    .split(/\r?\n/) // CRLF 본문도 같은 줄 판정(Codex r2 MINOR)
    .map((line) => {
      const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence === null && mark !== undefined) {
        fence = mark;
        return line;
      }
      if (fence !== null) {
        // 닫는 줄은 여는 글자 하나로만(섞이면 내용) — Codex r3 MAJOR
        const close = fence[0] === "`" ? /^\s{0,3}(`+)\s*$/.exec(line) : /^\s{0,3}(~+)\s*$/.exec(line);
        if (close !== null && close[1]!.length >= fence.length) fence = null;
        return line;
      }
      if (/^\[자료/.test(line)) evidence = true;
      if (evidence) return line;
      const m = LABELED.exec(line);
      if (!m) return localizeDayStarts(line);
      const raw = m[2]!;
      const iso = raw.endsWith("(UTC)") ? `${raw.slice(0, -6).replace(" ", "T")}Z` : raw;
      const stamp = localStamp(iso);
      return stamp === iso ? line : `${m[1]}: ${stamp}${m[3] ?? ""}`; // GUARD:orb315-labeled-tail
    })
    .join("\n");
}
