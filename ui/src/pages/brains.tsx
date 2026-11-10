// 두뇌 — 에이전트의 생각을 맡는 칸. 같은 규격에 claude-code·codex·hermes·orbit 자체 두뇌를 꽂는다. 두뇌에게는 토큰을 넘기지 않는다.
import { useState } from "react";
import { BrainCircuit, Plus, ShieldCheck, Stethoscope, Trash2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { ActionButton, EmptyState, ErrorState, PageHeader, PageSkeleton, StateBadge, Tone } from "@/components/common";
import { useApi } from "@/hooks/use-api";
import { del, enc, post } from "@/lib/api";
import { BRAIN_KIND } from "@/lib/labels";
import { bumpChange, openCreate, sessionStore, useStore } from "@/lib/store";
import type { Brain, BrainProbe, ReadOnlyStatus } from "@/lib/types";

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

/** 읽기 전용 확인 결과 배지 — 증명됨이어도 지문이 바뀌었으면(current=false) 효력이 없다고 보인다. */
function ReadOnlyBadge({ s }: { s: ReadOnlyStatus | null }) {
  if (s === null) return <Tone tone="muted"><span aria-hidden="true">—</span> 읽기 전용 확인 안 함</Tone>;
  if (!s.current) return <Tone tone="warn" title="확인한 뒤 프로필·CLI 가 바뀌었어요 — 다시 확인해야 믿어요"><span aria-hidden="true">↻</span> 읽기 전용 확인 낡음</Tone>;
  if (s.verdict === "proved") return <Tone tone="ok"><span aria-hidden="true">✓</span> 읽기 전용 증명됨</Tone>;
  return <Tone tone={s.verdict === "failed" ? "bad" : "warn"}><span aria-hidden="true">{s.verdict === "failed" ? "✕" : "?"}</span> {s.verdict === "failed" ? "읽기 전용 실패 — 쓰기가 됐어요" : "읽기 전용 증명 못 함"}</Tone>;
}

function BrainCard({ b, ro, onChange }: { b: Brain; ro: ReadOnlyStatus | null | undefined; onChange: () => void }) {
  const [probe, setProbe] = useState<BrainProbe | null>(null);
  const [windowsSandbox, setWindowsSandbox] = useState<"user" | "unelevated">(b.windowsSandbox ?? "user");
  const plain = plainHttpOf(b);
  return (
    <article className="surface lift flex flex-col gap-4 p-5">
      <div className="flex items-start gap-3">
        <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-2xl bg-linear-135 text-white shadow-sm", KIND_GRAD[b.kind] ?? KIND_GRAD.fake)}>
          <BrainCircuit className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold" title={b.name}>{b.name}</h2>
          <p className="truncate text-xs text-muted-foreground" title={BRAIN_KIND[b.kind] ?? b.kind}>{BRAIN_KIND[b.kind] ?? b.kind}</p>
        </div>
        {b.builtin && <Tone tone="muted"><span aria-hidden="true">●</span> 기본</Tone>}
      </div>
      <p className="text-sm text-pretty">{b.label}</p>
      {b.kind === "codex" && (
        <div className="space-y-2">
          <label className="block text-xs font-medium" htmlFor={`windows-sandbox-${b.name}`}>Windows 샌드박스</label>
          <select id={`windows-sandbox-${b.name}`} className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm" value={windowsSandbox} onChange={(e) => setWindowsSandbox(e.target.value === "unelevated" ? "unelevated" : "user")}>
            <option value="user">내 Codex 설정 그대로(기본)</option>
            <option value="unelevated">unelevated</option>
          </select>
          {windowsSandbox === "unelevated" && <p className="text-xs text-warn">격리 약함(관리자 설정 없는 codex Windows 샌드박스). Orbit의 격리 실행 장소로 치지 않아요.</p>}
          <ActionButton size="sm" variant="secondary" disabled={windowsSandbox === (b.windowsSandbox ?? "user")} onAct={() => {
            const { builtin: _builtin, ...stored } = b;
            return post("/api/brains", { ...stored, windowsSandbox });
          }} after={() => { setProbe(null); onChange(); }}>샌드박스 저장</ActionButton>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5 text-xs">
        <Tone tone={b.permission === "read-only" ? "ok" : "warn"}><span aria-hidden="true">{b.permission === "read-only" ? "●" : "▲"}</span> {b.permission === "read-only" ? "읽기만" : "작업공간 안에서 고침"}</Tone>
        {b.model && <Tone tone="muted">모델 {b.model}</Tone>}
        {b.kind === "codex" && b.windowsSandbox === "unelevated" && <Tone tone="warn"><span aria-hidden="true">▲</span> 격리 약함(관리자 설정 없는 codex Windows 샌드박스)</Tone>}
        <Tone tone="muted" className="tnum">
          제한 {b.timeoutSec}초
        </Tone>
        {ro !== undefined && <ReadOnlyBadge s={ro} />}
        {plain && (
          <Tone tone={plain === "allowed" ? "warn" : "bad"} title={plain === "allowed" ? "키와 작업 내용이 암호화 없이 나가요(allowPlainHttp 켜짐)" : "이 PC 밖 http 주소라 돌리지 않아요 — https 로 바꾸거나 allowPlainHttp"}>
            <span aria-hidden="true">{plain === "allowed" ? "▲" : "■"}</span> {plain === "allowed" ? "평문 http(허용됨)" : "평문 http 막힘"}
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
              {c.message}
            </p>
          ))}
        </div>
      )}
      {ro && ro.reasons.length > 0 && (
        <div className="space-y-1 rounded-2xl bg-muted/60 p-3" role="status">
          {ro.reasons.map((x, i) => (
            <p key={i} className="text-xs break-words text-muted-foreground">
              {x.message}
            </p>
          ))}
        </div>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        <ActionButton size="sm" variant="secondary" className="rounded-full" onAct={() => post<BrainProbe>(`/api/brains/${enc(b.name)}/probe`, {})} after={setProbe}>
          <Stethoscope /> {probe ? "다시 검진" : "건강검진"}
        </ActionButton>
        {!probe && <span className="text-xs text-muted-foreground">아직 안 함</span>}
        {ro !== undefined && (
          <ActionButton
            size="sm"
            variant="secondary"
            className="rounded-full"
            onAct={() => post<{ verdict: string }>(`/api/brains/${enc(b.name)}/readonly-probe`, {})}
            confirmTitle="읽기 전용인지 확인할까요?"
            confirm="두뇌를 한 번 불러 빈 시험 폴더에서 일부러 파일을 쓰게 해 보고, 정말 막혔는지 봐요. 모델 토큰을 쓰고 예산에 잡혀요(1~3분)."
            confirmLabel="확인 시작"
            ok={(r) => (r.verdict === "proved" ? "읽기 전용이 증명됐어요" : r.verdict === "failed" ? { text: "쓰기가 막히지 않았어요 — 읽기 전용 실패", tone: "bad" } : { text: "증명하지 못했어요 — 이유를 보세요", tone: "warn" })}
            after={onChange}
          >
            <ShieldCheck /> 읽기 전용 확인
          </ActionButton>
        )}
        {!b.builtin && (
          <ActionButton
            size="sm"
            variant="ghost"
            className="ml-auto rounded-full text-bad hover:text-bad"
            onAct={() => del(`/api/brains/${enc(b.name)}`)}
            confirmTitle="두뇌를 지울까요?"
            confirm={`두뇌를 지워요 — ${b.name}`}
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
  const q = useApi<{ brains: Brain[]; readOnly?: Record<string, ReadOnlyStatus | null> }>("/api/brains");
  const session = useStore(sessionStore);
  const owner = session?.person.role === "owner";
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
          owner ? (
            <Button className="rounded-full" onClick={() => openCreate("brain")}>
              <Plus /> 두뇌 더하기
            </Button>
          ) : undefined
        }
      />
      {q.data.brains.length === 0 ? (
        <div className="surface">
          <EmptyState title="두뇌가 없어요" />
        </div>
      ) : (
        <div className="stagger grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {q.data.brains.map((b) => (
            <BrainCard key={`${b.name}:${b.windowsSandbox ?? "user"}`} b={b} ro={b.permission === "read-only" ? (q.data?.readOnly?.[b.name] ?? null) : undefined} onChange={refresh} />
          ))}
        </div>
      )}
    </div>
  );
}
