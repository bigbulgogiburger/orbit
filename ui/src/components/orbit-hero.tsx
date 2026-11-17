// 홈 히어로의 궤도 그림 — 가운데 나(또는 프로젝트)를 두고 담당 에이전트들이 궤도를 돈다.
import { PersonAvatar, Mascot } from "@/components/mascot";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MOOD_TEXT, type Mood } from "@/hooks/use-directory";
import type { Agent } from "@/lib/types";

const STARS: [number, number, number][] = [
  [8, 14, 0],
  [86, 10, 0.6],
  [94, 64, 1.2],
  [12, 82, 1.8],
  [60, 4, 2.2],
  [36, 94, 0.9],
  [74, 90, 1.5],
];

export function OrbitHero({ me, agents, moodOf, size = 240 }: { me: string; agents: Agent[]; moodOf: (a: Agent) => Mood; size?: number }) {
  const inner = agents.slice(0, 3);
  const outer = agents.slice(3, 9);
  const r1 = size * 0.29;
  const r2 = size * 0.45;
  const sat = Math.round(size * 0.17);
  const ring = (list: Agent[], r: number, dur: number, offset: number, reverse = false) => (
    <div
      className="orbit-track absolute inset-0"
      style={{ ["--orbit-dur" as string]: `${dur}s`, animationDirection: reverse ? "reverse" : undefined }}
      aria-hidden={list.length === 0 ? true : undefined}
    >
      {list.map((a, i) => {
        const deg = offset + (360 / list.length) * i;
        return (
          <div
            key={a.id}
            className="absolute top-1/2 left-1/2"
            style={{ transform: `rotate(${deg}deg) translateX(${r}px) rotate(${-deg}deg)`, width: sat, height: sat, marginLeft: -sat / 2, marginTop: -sat / 2 }}
          >
            <div className="orbit-upright size-full" style={{ ["--orbit-dur" as string]: `${dur}s`, animationDirection: reverse ? "reverse" : undefined }}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <a href={`#/agents/${encodeURIComponent(a.id)}`} className="block size-full rounded-full transition-transform hover:scale-110" aria-label={`${a.name} - ${MOOD_TEXT[moodOf(a)]}`}>
                    <Mascot look={a.look} seed={a.id} mood={moodOf(a)} size={sat} />
                  </a>
                </TooltipTrigger>
                <TooltipContent>
                  {a.name} · {MOOD_TEXT[moodOf(a)]}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
        );
      })}
    </div>
  );
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      {STARS.map(([x, y, d], i) => (
        <span
          key={i}
          aria-hidden="true"
          className="twinkle absolute size-1 rounded-full bg-primary/60 dark:bg-white/70"
          style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${d}s` }}
        />
      ))}
      <div aria-hidden="true" className="absolute rounded-full border border-dashed border-primary/25" style={{ inset: size / 2 - r1 }} />
      <div aria-hidden="true" className="absolute rounded-full border border-dashed border-primary/15" style={{ inset: size / 2 - r2 }} />
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
        <div className="orbit-core rounded-full bg-brand p-[3px]">
          <PersonAvatar name={me} size={Math.round(size * 0.24)} className="ring-0" label={`나 · ${me}`} />
        </div>
      </div>
      {ring(inner, r1, 36, -90)}
      {ring(outer, r2, 64, -60, true)}
      {agents.length === 0 && (
        <div className="orbit-track absolute inset-0" style={{ ["--orbit-dur" as string]: "48s" }} aria-hidden="true">
          {[0, 120, 240].map((deg) => (
            <span
              key={deg}
              className="absolute top-1/2 left-1/2 rounded-full border-2 border-dashed border-primary/30"
              style={{ width: sat * 0.7, height: sat * 0.7, marginLeft: -sat * 0.35, marginTop: -sat * 0.35, transform: `rotate(${deg}deg) translateX(${r1}px)` }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
