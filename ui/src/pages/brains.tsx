// 두뇌 — 에이전트의 생각을 맡는 칸. 같은 규격에 claude-code·codex·hermes·orbit 자체 두뇌를 꽂는다. 두뇌에게는 토큰을 넘기지 않는다.
import { useState } from "react";
import { BrainCircuit, Plus, Stethoscope, Trash2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { ActionButton, EmptyState, ErrorState, PageHeader, PageSkeleton, StateBadge, Tone } from "@/components/common";
import { useApi } from "@/hooks/use-api";
import { del, enc, post } from "@/lib/api";
import { BRAIN_KIND } from "@/lib/labels";
import { bumpChange, openCreate } from "@/lib/store";
import type { Brain, BrainProbe } from "@/lib/types";

const KIND_GRAD: Record<string, string> = {
  "claude-code": "from-[#ff9a6b] to-[#ff6fb5]",
  codex: "from-[#4fa6f2] to-[#7c5cff]",
  hermes: "from-[#2fbf92] to-[#4fa6f2]",
  orbit: "from-[#7c5cff] to-[#ff6fb5]",
  fake: "from-[#c9c4d8] to-[#9a94b0]",
};

/** orbit 두뇌 주소의 평문 http 표시(서버가 최종 판정 — 막힌 것은 검진·실행에서 이유와 함께 거절된다). */
function plainHttpOf(b: Brain): "allowed" | "blocked" | null {
  const opts = (b as Brain & { options?: Record<string, unknown> }).options;
  const base = opts?.baseUrl;
  if (b.kind !== "orbit" || typeof base !== "string" || !/^http:\/\//i.test(base)) return null;
  let host = "";
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "localhost" || host === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return null;
  return opts?.allowPlainHttp === true ? "allowed" : "blocked";
}

function BrainCard({ b, onChange }: { b: Brain; onChange: () => void }) {
  const [probe, setProbe] = useState<BrainProbe | null>(null);
  const plain = plainHttpOf(b);
  return (
    <article className="surface lift flex flex-col gap-4 p-5">
      <div className="flex items-start gap-3">
        <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-2xl bg-linear-135 text-white shadow-sm", KIND_GRAD[b.kind] ?? KIND_GRAD.fake)}>
          <BrainCircuit className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-mono text-[15px] font-semibold">{b.name}</h2>
          <p className="truncate text-xs text-muted-foreground">{BRAIN_KIND[b.kind] ?? b.kind}</p>
        </div>
        {b.builtin && <Tone tone="muted">기본</Tone>}
      </div>
      <p className="text-sm text-pretty">{b.label}</p>
      <div className="flex flex-wrap gap-1.5 text-xs">
        <Tone tone={b.permission === "read-only" ? "ok" : "warn"}>{b.permission === "read-only" ? "읽기만" : "작업공간 안에서 고침"}</Tone>
        {b.model && <Tone tone="muted">모델 {b.model}</Tone>}
        <Tone tone="muted" className="tnum">
          제한 {b.timeoutSec}초
        </Tone>
        {plain && (
          <Tone tone={plain === "allowed" ? "warn" : "bad"} title={plain === "allowed" ? "키와 작업 내용이 암호화 없이 나가요(allowPlainHttp 켜짐)" : "이 PC 밖 http 주소라 돌리지 않아요 — https 로 바꾸거나 allowPlainHttp"}>
            {plain === "allowed" ? "평문 http(허용됨)" : "평문 http 막힘"}
          </Tone>
        )}
      </div>
      {probe && (
        <div className="space-y-1.5 rounded-2xl bg-muted/60 p-3" role="status">
          <div className="flex items-center gap-2">
            <StateBadge k={probe.status} />
            {probe.version && <span className="font-mono text-xs text-muted-foreground">{probe.version}</span>}
          </div>
          {probe.checks.map((c) => (
            <p key={c.code} className={cn("text-xs break-words", c.level === "error" ? "text-bad" : c.level === "warn" ? "text-warn" : "text-muted-foreground")}>
              <span className="font-mono">{c.code}</span>: {c.message}
            </p>
          ))}
        </div>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        <ActionButton size="sm" variant="secondary" className="rounded-full" onAct={() => post<BrainProbe>(`/api/brains/${enc(b.name)}/probe`, {})} after={setProbe}>
          <Stethoscope /> {probe ? "다시 검진" : "건강검진"}
        </ActionButton>
        {!probe && <span className="text-xs text-muted-foreground">아직 안 함</span>}
        {!b.builtin && (
          <ActionButton
            size="sm"
            variant="ghost"
            className="ml-auto rounded-full text-bad hover:text-bad"
            onAct={() => del(`/api/brains/${enc(b.name)}`)}
            confirmTitle="두뇌를 지울까요?"
            confirm={`두뇌 ${b.name} 을 지웁니다.`}
            confirmLabel="지우기"
            danger
            after={onChange}
          >
            <Trash2 /> 지우기
          </ActionButton>
        )}
      </div>
    </article>
  );
}

export function BrainsPage() {
  const q = useApi<{ brains: Brain[] }>("/api/brains");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  return (
    <div className="space-y-6">
      <PageHeader
        title="두뇌"
        description="에이전트의 생각을 맡는 칸이에요. 같은 규격에 claude-code·codex·hermes·orbit 자체 두뇌를 꽂아요. 두뇌에게는 토큰을 넘기지 않아요."
        actions={
          <Button className="rounded-full" onClick={() => openCreate("brain")}>
            <Plus /> 두뇌 더하기
          </Button>
        }
      />
      {q.data.brains.length === 0 ? (
        <div className="surface">
          <EmptyState title="두뇌가 없어요" />
        </div>
      ) : (
        <div className="stagger grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {q.data.brains.map((b) => (
            <BrainCard key={b.name} b={b} onChange={refresh} />
          ))}
        </div>
      )}
    </div>
  );
}
