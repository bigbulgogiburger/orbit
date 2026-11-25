// 에이전트 마스코트 - 작은 젤리 행성 몸통 + 점 눈 + 볼터치. 색·장식은 에이전트 id 해시로 고른다.
// 표정은 그대로 두고 실행 중인 몸통만 작게 움직인다. 화면 밖·숨긴 탭·움직임 줄이기에서는 멈춘다.
import { useEffect, useId, useRef } from "react";
import { cn } from "cn";
import type { Mood } from "@/hooks/use-directory";
import { hash, initials } from "@/lib/format";
import { parseOrbLook, type OrbLook } from "../../../src/core/orb-look.ts";

const PALETTE = [
  { base: "#bba8ff", deep: "#7f5cff", accent: "#ffd36e" },
  { base: "#ffc3a3", deep: "#ff8a66", accent: "#8f72ff" },
  { base: "#a2e9cc", deep: "#2fbf92", accent: "#ff8fb1" },
  { base: "#a9d7ff", deep: "#4fa6f2", accent: "#ffb38a" },
  { base: "#ffb9d5", deep: "#ff6fa9", accent: "#7fe0c2" },
  { base: "#ffe38f", deep: "#f2ad24", accent: "#8f72ff" },
  { base: "#dabaff", deep: "#a774ff", accent: "#7dd6ff" },
  { base: "#ffadad", deep: "#ff6b7b", accent: "#ffe08a" },
] as const;

const INK = "#2a2242";

export function paletteOf(seed: string) {
  return PALETTE[hash(seed) % PALETTE.length]!;
}

export function Mascot({
  seed,
  mood = "idle",
  size = 40,
  label,
  className,
  system = false,
  look,
}: {
  seed: string;
  mood?: Mood;
  size?: number;
  /** 있으면 그림에 이름을 붙인다(없으면 옆 글자가 설명하는 장식으로 본다). */
  label?: string;
  className?: string;
  /** Orbit 자신(시스템 소식의 글쓴이). */
  system?: boolean;
  look?: OrbLook | null;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const body = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const el = body.current;
    if (mood !== "working" || !el || typeof IntersectionObserver === "undefined") return;
    el.classList.toggle("mascot-motion-paused", true);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) el.classList.toggle("mascot-motion-paused", !entry.isIntersecting);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.classList.remove("mascot-motion-paused");
    };
  }, [mood]);
  const h = hash(seed);
  const custom = parseOrbLook(look);
  const pal = custom ?? (system ? { base: "#c9b8ff", deep: "#7c5cff", accent: "#ff8fb1" } : PALETTE[h % PALETTE.length]!);
  const accessory = custom ? ["none", "ring", "antenna", "sprout", "sparkle"].indexOf(custom.accessory) : system ? 1 : (h >>> 5) % 5;
  const sleeping = mood === "sleeping" || mood === "retired";
  const cheek = mood === "error" ? "#ff4d6d" : "#ff8fb1";
  return (
    <svg
      ref={body}
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={cn("mascot shrink-0", mood === "retired" && "opacity-60 grayscale", className)}
      data-mood={mood}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <defs>
        <radialGradient id={`g${uid}`} cx="36%" cy="30%" r="78%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.95" />
          <stop offset="34%" stopColor={pal.base} />
          <stop offset="100%" stopColor={pal.deep} />
        </radialGradient>
        <filter id={`b${uid}`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
      </defs>
      {mood === "waiting" && <circle className="m-glow" cx="32" cy="35" r="24" fill="#ffb547" opacity="0.6" filter={`url(#b${uid})`} />}
      {mood === "working" && (
        <g className="m-orbit">
          <circle cx="32" cy="34" r="29" fill="none" stroke={pal.deep} strokeOpacity="0.35" strokeWidth="1.4" strokeDasharray="2 5" />
          <circle cx="61" cy="34" r="3" fill={pal.accent} stroke="#fff" strokeWidth="1" />
        </g>
      )}
      <g className="m-body">
        {accessory === 1 && (
          <ellipse cx="32" cy="37" rx="29" ry="8" fill="none" stroke={pal.accent} strokeWidth="3" strokeLinecap="round" transform="rotate(-14 32 37)" opacity="0.9" />
        )}
        {accessory === 2 && (
          <g>
            <path d="M32 12 Q31 7 34 3.5" fill="none" stroke={pal.deep} strokeWidth="2" strokeLinecap="round" />
            <circle cx="34.5" cy="3.6" r="2.8" fill={pal.accent} />
          </g>
        )}
        {accessory === 3 && (
          <g>
            <path d="M32 12 V7" stroke="#3fb67f" strokeWidth="2" strokeLinecap="round" />
            <path d="M32 8 C27 8 25 4.5 25.5 3 C29 3 32 5 32 8 Z" fill="#5fd39a" />
            <path d="M32 8 C37 7.5 39 4 38.5 2.5 C35 2.5 32 4.5 32 8 Z" fill="#7fe3ad" />
          </g>
        )}
        {accessory === 4 && <path d="M49 7 L50.6 11.4 L55 13 L50.6 14.6 L49 19 L47.4 14.6 L43 13 L47.4 11.4 Z" fill={pal.accent} />}
        <path d="M32 11C45.5 11 54 21 54 34c0 12-8 20-22 20S10 46 10 34C10 21 18.5 11 32 11z" fill={`url(#g${uid})`} />
        {custom && <OrbPattern look={custom} />}
        {accessory === 1 && (
          <path d="M3.4 37 A29 8 0 0 0 60.6 37" fill="none" stroke={pal.accent} strokeWidth="3" strokeLinecap="round" transform="rotate(-14 32 37)" />
        )}
        <ellipse cx="23" cy="20.5" rx="5.2" ry="2.8" fill="#ffffff" opacity="0.55" transform="rotate(-28 23 20.5)" />
        {sleeping || custom?.eyes === "sleepy" ? (
          <g stroke={INK} strokeWidth="1.9" strokeLinecap="round" fill="none">
            <path d="M21.5 33.5 q3.5 2.6 7 0" />
            <path d="M35.5 33.5 q3.5 2.6 7 0" />
          </g>
        ) : custom && custom.eyes !== "dot" ? <OrbEyes eyes={custom.eyes} /> : (
          <g className="m-eyes">
            <ellipse cx="25" cy="33" rx="3" ry="3.7" fill={INK} />
            <ellipse cx="39" cy="33" rx="3" ry="3.7" fill={INK} />
            <circle cx="26.1" cy="31.6" r="1.15" fill="#fff" />
            <circle cx="40.1" cy="31.6" r="1.15" fill="#fff" />
          </g>
        )}
        <ellipse cx="18.6" cy="39.6" rx="3.7" ry="2.3" fill={cheek} opacity={mood === "error" ? 0.8 : 0.5} />
        <ellipse cx="45.4" cy="39.6" rx="3.7" ry="2.3" fill={cheek} opacity={mood === "error" ? 0.8 : 0.5} />
        {mood === "waiting" ? (
          <ellipse cx="32" cy="41.6" rx="2" ry="2.4" fill={INK} />
        ) : mood === "error" ? (
          <path d="M28.2 42.4 q1.9-1.9 3.8 0 q1.9 1.9 3.8 0" fill="none" stroke={INK} strokeWidth="1.8" strokeLinecap="round" />
        ) : mood === "loading" ? (
          <path d="M28 42 h.1 m3.9 0 h.1 m3.9 0 h.1" fill="none" stroke={INK} strokeWidth="1.8" strokeLinecap="round" />
        ) : mood === "unknown" ? (
          <path d="M29 42 q3-2 6 0" fill="none" stroke={INK} strokeWidth="1.8" strokeLinecap="round" />
        ) : sleeping ? (
          <path d="M30 41.4 h4" stroke={INK} strokeWidth="1.8" strokeLinecap="round" />
        ) : (
          <path d="M28.8 40.2 q3.2 3.3 6.4 0" fill="none" stroke={INK} strokeWidth="1.9" strokeLinecap="round" />
        )}
        {custom && <OrbAccessory look={custom} />}
      </g>
      {mood === "error" && <path className="m-sweat" d="M50 15.5 q3.6 5 0 7.4 q-3.6-2.4 0-7.4z" fill="#7cc8ff" stroke="#fff" strokeWidth="0.8" />}
      {mood === "sleeping" && (
        <text className="m-zz" x="47" y="14" fontSize="10" fontWeight="700" fill={pal.deep} fontFamily="inherit">
          z
        </text>
      )}
    </svg>
  );
}

function OrbAccessory({ look: { accessory, accent, deep } }: { look: OrbLook }) {
  const edge = { stroke: deep, strokeWidth: 1.4, strokeLinejoin: "round" as const };
  switch (accessory) {
    case "crown": return <g {...edge} fill={accent}><path d="M20 15 18 5 26 10 32 3 38 10 46 5 44 15Z" /><path d="M22 17H42" /><circle cx="32" cy="11" r="1.8" fill="#fff" stroke="none" /></g>;
    case "bow": return <g {...edge} fill={accent}><path d="M32 13Q17 0 19 12Q18 23 32 13Q46 0 45 12Q47 23 32 13Z" /><circle cx="32" cy="13" r="3" /></g>;
    case "headphones": return <g {...edge}><path d="M12 32C6 0 58 0 52 32" fill="none" stroke={accent} strokeWidth="4" /><rect x="8" y="26" width="8" height="16" rx="4" fill={accent} /><rect x="48" y="26" width="8" height="16" rx="4" fill={accent} /></g>;
    case "glasses": return <g stroke={deep} strokeWidth="2" fill="none"><rect x="17" y="27" width="15" height="13" rx="5" /><rect x="33" y="27" width="15" height="13" rx="5" /><path d="M31 31Q32 29 34 31M13 29H17M48 29H51" /></g>;
    case "hat": return <g {...edge} fill={accent}><path d="M20 14 23 3H41L44 14Z" /><ellipse cx="32" cy="15" rx="21" ry="4" /><path d="M22 10H42" strokeWidth="3" /></g>;
    case "flower": return <g fill={accent} {...edge}><circle cx="44" cy="8" r="4" /><circle cx="51" cy="12" r="4" /><circle cx="48" cy="19" r="4" /><circle cx="40" cy="18" r="4" /><circle cx="37" cy="11" r="4" /><circle cx="44" cy="13" r="4" fill="#ffe38f" /></g>;
    case "halo": return <ellipse cx="32" cy="6" rx="15" ry="3.5" fill="none" stroke={accent} strokeWidth="3" />;
    case "scarf": return <g {...edge} fill={accent}><path d="M20 47 17 60 26 58 29 49Z" /><path d="M12 45Q32 54 52 45L49 51Q32 60 15 51Z" /><path d="M19 55 25 54" /></g>;
    default: return null;
  }
}

function OrbEyes({ eyes }: { eyes: OrbLook["eyes"] }) {
  return <g className="m-eyes" fill={INK}>
    {eyes === "sparkle" ? [25, 39].map(x => <path key={x} d={`M${x} 27l1.8 4.2 3.7 1.8-3.7 1.8L${x} 39l-1.8-4.2-3.7-1.8 3.7-1.8Z`} />)
      : eyes === "heart" ? [25, 39].map(x => <path key={x} d={`M${x} 38c-11-6-4-14 0-8 4-6 11 2 0 8Z`} fill="#e34f85" />)
      : <><ellipse cx="25" cy="33" rx="3" ry="3.7" /><circle cx="26.1" cy="31.6" r="1.15" fill="#fff" /><path d="m35 31 6 2-6 2" fill="none" stroke={INK} strokeWidth="2" strokeLinecap="round" /></>}
  </g>;
}

function OrbPattern({ look: { pattern, accent } }: { look: OrbLook }) {
  switch (pattern) {
    case "freckles": return <g fill={accent}>{[17, 21, 43, 47].map((x, i) => <circle key={x} cx={x} cy={i % 2 ? 42 : 44} r="1" />)}</g>;
    case "spots": return <g fill={accent} opacity="0.5"><ellipse cx="16" cy="28" rx="3" ry="5" /><circle cx="44" cy="22" r="4" /><ellipse cx="37" cy="48" rx="5" ry="2.5" /></g>;
    case "stripes": return <g stroke={accent} strokeWidth="3" opacity="0.6" strokeLinecap="round"><path d="m25 14 2 6m5-7v6m7-5-2 6M12 31l5 1m30 0 5-1" /></g>;
    case "stars": return <g fill={accent}><path d="m39 18 1.5 3 3.5.5-2.5 2.5.6 3.5-3.1-1.6-3.1 1.6.6-3.5-2.5-2.5 3.5-.5Z" /><path d="m19 44 1 2.2 2.5.3-1.8 1.7.4 2.4-2.1-1.1-2.1 1.1.4-2.4-1.8-1.7 2.5-.3Z" /></g>;
    default: return null;
  }
}

/** 사람은 이니셜 원형 아바타. */
export function PersonAvatar({ name, size = 32, className, label }: { name: string; size?: number; className?: string; label?: string }) {
  // 작은 원(28px 아래)에는 두 글자가 들어가지 않는다 - 첫 글자만. 글이 줄바꿈돼 세로로 쪼개지지 않게 한 줄로 고정한다(목록 줄의 20px 아바타가 'O/W'로 갈라졌다)
  const full = initials(name);
  const text = size < 28 ? Array.from(full)[0] ?? "" : full;
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-muted leading-none font-medium whitespace-nowrap text-foreground ring-2 ring-card select-none", className)}
      style={{ width: size, height: size, fontSize: Math.max(12, Math.round(size * (text.length > 1 ? 0.36 : 0.44))) }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {text}
    </span>
  );
}
