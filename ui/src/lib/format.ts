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
    return `${Math.floor(f / 86400)}일 뒤`;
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
