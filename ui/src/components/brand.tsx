// Orbit 로고 - 가운데 행성과 그 둘레를 도는 작은 위성.
import { cn } from "cn";

export function OrbitLogo({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} className={cn("shrink-0", className)} aria-hidden="true">
      <defs>
        <linearGradient id="orbit-logo-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#7c5cff" />
          <stop offset="60%" stopColor="#ff6fb5" />
          <stop offset="100%" stopColor="#ffb38a" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="9" fill="url(#orbit-logo-g)" />
      <ellipse cx="16" cy="16" rx="11" ry="5.2" fill="none" stroke="#fff" strokeOpacity="0.55" strokeWidth="1.4" transform="rotate(-24 16 16)" />
      <circle cx="16" cy="16" r="5" fill="#fff" />
      <circle cx="13.9" cy="14.4" r="1.4" fill="#ffffff" opacity="0.6" />
      <g className="orbit-track" style={{ transformOrigin: "16px 16px", ["--orbit-dur" as string]: "6s" }}>
        <circle cx="26.2" cy="11.5" r="2.2" fill="#fff4c2" stroke="#fff" strokeWidth="0.8" />
      </g>
    </svg>
  );
}
