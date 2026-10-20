// 서버와 화면이 함께 쓰는 자료 검사. 그림·주소·스타일은 입력으로 받지 않는다.
export const ORB_ACCESSORIES = ["none", "ring", "antenna", "sprout", "sparkle", "crown", "bow", "headphones", "glasses", "hat", "flower", "halo", "scarf"] as const;
export const ORB_EYES = ["dot", "sparkle", "sleepy", "wink", "heart"] as const;
export const ORB_PATTERNS = ["none", "freckles", "stars", "spots", "stripes"] as const;
export type OrbLook = {
  v: 1;
  base: string;
  deep: string;
  accent: string;
  accessory: (typeof ORB_ACCESSORIES)[number];
  eyes: (typeof ORB_EYES)[number];
  pattern: (typeof ORB_PATTERNS)[number];
};
const KEYS = ["v", "base", "deep", "accent", "accessory", "eyes", "pattern"];
const member = <T extends string>(v: unknown, xs: readonly T[]): v is T => typeof v === "string" && xs.includes(v as T);

/** 빠진 키도 거절한다. 허용하는 정규화는 6자리 색의 소문자화 하나뿐이다. */
export function parseOrbLook(value: unknown): OrbLook | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).length !== KEYS.length || KEYS.some(k => !Object.hasOwn(v, k)) || Object.keys(v).some(k => !KEYS.includes(k))) return null;
  if (v.v !== 1 || ![v.base, v.deep, v.accent].every(c => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c))) return null;
  if (!member(v.accessory, ORB_ACCESSORIES) || !member(v.eyes, ORB_EYES) || !member(v.pattern, ORB_PATTERNS)) return null;
  return { v: 1, base: (v.base as string).toLowerCase(), deep: (v.deep as string).toLowerCase(), accent: (v.accent as string).toLowerCase(), accessory: v.accessory, eyes: v.eyes, pattern: v.pattern };
}
