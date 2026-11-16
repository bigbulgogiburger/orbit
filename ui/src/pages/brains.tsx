// 두뇌 — 에이전트가 생각할 때 쓰는 AI. Claude Code·Codex·API 직접 가운데 사용자가 만들고 고치고 지운다. 응답 읽기·표시 결정은 lib/brains.ts.
import { span } from "@/lib/format";
import { useState } from "react";
import { BrainCircuit, Pencil, Plus, ShieldCheck, Stethoscope, Trash2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { ActionButton, EmptyState, ErrorState, PageHeader, PageSkeleton, StateBadge, Tone, When, Why } from "@/components/common";
import { whyNot } from "@/lib/permissions";
import { useApi } from "@/hooks/use-api";
import { del, enc, post } from "@/lib/api";
import { OWNER_ONLY_REASON, WINDOWS_SANDBOX_HINT, WINDOWS_SANDBOX_OPTIONS, PROBE_STATE, authChip, brainCardKey, brainDeleteErrorText, brainDescription, brainKeyState, brainKindText, isUnsupported, keyChip, loginView, readBrains, readProbe, savedProbe, showWindowsSandbox, storedProfile } from "@/lib/brains";
import { useDir } from "@/hooks/use-directory";
import { brainDeleteConfirm } from "@/lib/confirm";
import { bumpChange, openCreate, sessionStore, useStore } from "@/lib/store";
import type { Brain, BrainProbe, ReadOnlyStatus } from "@/lib/types";

const KIND_GRAD: Record<string, string> = {
  "claude-code": "from-[#ff9a6b] to-[#ff6fb5]",
  codex: "from-[#4fa6f2] to-[#7c5cff]",
  orbit: "from-[#7c5cff] to-[#ff6fb5]",
  fake: "from-[#c9c4d8] to-[#9a94b0]",
};

/** orbit 두뇌 주소의 평문 http 표시(서버가 최종 판정 — 막힌 것은 검진·실행에서 이유와 함께 거절된다). */
function plainHttpOf(b: Brain): "allowed" | "blocked" | null {
  const opts = b.options;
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

const READONLY_PROBE_OWNER = "읽기 전용 확인은 전체 owner 만 할 수 있어요 — owner 에게 부탁해 주세요";

function DeleteBrain({ b, owner, onChange }: { b: Brain; owner: boolean; onChange: () => void }) {
  const ask = brainDeleteConfirm(b, useDir().agents);
  return (
    <ActionButton
      size="sm"
      variant="ghost"
      className="ml-auto rounded-full text-bad hover:text-bad"
      disabled={!owner}
      title={owner ? undefined : OWNER_ONLY_REASON}
      disabledReason={OWNER_ONLY_REASON}
      onAct={() => del(`/api/brains/${enc(b.name)}`).catch((err: unknown) => { throw new Error(brainDeleteErrorText(err)); })}
      confirmTitle={ask.title}
      confirm={ask.body}
      confirmLabel={ask.label}
      blocked={ask.users.length > 0}
      danger
      ok={`지웠어요: ${b.name}`}
      after={onChange}
    >
      <Trash2 /> 지우기
    </ActionButton>
  );
}

function BrainCard({ b, ro, owner, probeWhy, platform, onChange }: { b: Brain; ro: ReadOnlyStatus | null | undefined; owner: boolean; probeWhy: string | null; platform: string | undefined; onChange: () => void }) {
  const [probe, setProbe] = useState<BrainProbe | null>(null);
  const [windowsSandbox, setWindowsSandbox] = useState<"user" | "unelevated">(b.windowsSandbox ?? "user");
  const plain = plainHttpOf(b);
  const kindText = brainKindText(b);
  const head = (
    <div className="flex items-start gap-3">
      <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-2xl bg-linear-135 text-white shadow-sm", (isUnsupported(b) ? undefined : KIND_GRAD[b.kind]) ?? KIND_GRAD.fake)}>
        <BrainCircuit className="size-5" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[15px] font-semibold" title={b.name}>{b.name}</h2>
        <p className="truncate text-xs text-muted-foreground" title={kindText}>{kindText}</p>
      </div>
    </div>
  );
  if (isUnsupported(b))
    return (
      <article className="surface lift flex flex-col gap-4 p-5">
        {head}
        <p className="text-sm text-pretty text-warn"><span aria-hidden="true">▲</span> 더 지원하지 않는 종류예요 — 지우고 새로 만들어 주세요</p>
        <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
          <DeleteBrain b={b} owner={owner} onChange={onChange} />
        </div>
      </article>
    );
  const auth = authChip(b);
  const keyState = brainKeyState(b, probe);
  const key = keyState === null ? null : keyChip(keyState);
  const login = probe ? loginView(b, probe) : null;
  // 이 카드에서 아직 누르지 않았으면 서버가 보관한 마지막 연결 확인 — 새로 열어도 '아직 안 함'으로 돌아가지 않고 홈 첫 세팅과 같은 말(ORB-320 1)
  const saved = probe ? null : savedProbe(b);
  const savedState = saved ? PROBE_STATE[saved.status] : null;
  return (
    <article className="surface lift flex min-w-0 flex-col gap-4 p-5">
      {head}
      {brainDescription(b) && <p className="text-sm break-words text-pretty">{brainDescription(b)}</p>}
      {b.kind === "codex" && showWindowsSandbox(platform) && (
        <div className="space-y-2">
          <label className="block text-xs font-medium" htmlFor={`windows-sandbox-${b.name}`}>Windows 샌드박스</label>
          <p className="text-xs text-muted-foreground">{WINDOWS_SANDBOX_HINT}</p>
          <select id={`windows-sandbox-${b.name}`} className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm" value={windowsSandbox} onChange={(e) => setWindowsSandbox(e.target.value === "unelevated" ? "unelevated" : "user")}>
            {WINDOWS_SANDBOX_OPTIONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
          {windowsSandbox === "unelevated" && <p className="text-xs text-warn">격리 약함(관리자 설정 없는 codex Windows 샌드박스). Orbit의 격리 실행 장소로 치지 않아요.</p>}
          <ActionButton size="sm" variant="secondary" disabled={!owner || windowsSandbox === (b.windowsSandbox ?? "user")} title={owner ? undefined : OWNER_ONLY_REASON} disabledReason={owner ? null : OWNER_ONLY_REASON} onAct={() => post("/api/brains", { ...storedProfile(b), windowsSandbox })} after={() => { setProbe(null); onChange(); }}>샌드박스 저장</ActionButton>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5 text-xs">
        <Tone tone={auth.tone} title={auth.text}><span aria-hidden="true">{auth.sym}</span> {auth.text}</Tone>
        {key && <Tone tone={key.tone}><span aria-hidden="true">{key.sym}</span> {key.text}</Tone>}
        <Tone tone={b.permission === "read-only" ? "ok" : "warn"}><span aria-hidden="true">{b.permission === "read-only" ? "●" : "▲"}</span> {b.permission === "read-only" ? "읽기만" : "작업공간 안에서 고침"}</Tone>
        {b.model && <Tone tone="muted" className="max-w-full" title={b.model}><span className="min-w-0 truncate">모델 {b.model}</span></Tone>}
        {b.kind === "codex" && b.windowsSandbox === "unelevated" && <Tone tone="warn"><span aria-hidden="true">▲</span> 격리 약함(관리자 설정 없는 codex Windows 샌드박스)</Tone>}
        <Tone tone="muted" className="tnum">
          제한 {span(b.timeoutSec * 1000)}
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
          <div className="flex flex-wrap items-center gap-2">
            <StateBadge k={probe.status} />
            {login && <Tone tone={login.tone}><span aria-hidden="true">{login.sym}</span> {login.text}</Tone>}
            {probe.version && <span className="min-w-0 font-mono text-xs break-all text-muted-foreground">{probe.version}</span>}
          </div>
          {login?.hint && <p className="text-xs break-words text-warn">{login.hint}</p>}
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
      {/* 단추 줄은 종류와 상관없이 같은 배치 — 윗줄 확인, 아랫줄 고치기·지우기(ORB-320 4) */}
      <div className="mt-auto flex flex-col gap-2 border-t border-border/60 pt-3" data-testid="brain-actions">
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton size="sm" variant="secondary" className="rounded-full" disabled={probeWhy !== null} disabledReason={probeWhy} onAct={() => post<unknown>(`/api/brains/${enc(b.name)}/probe`, {})} after={(r) => setProbe(readProbe(r))}>
            <Stethoscope /> {probe || saved ? "다시 확인" : "연결 확인"}
          </ActionButton>
          {!probe && savedState && (
            <span className="inline-flex flex-wrap items-center gap-1 text-xs" data-testid="brain-saved-probe">
              <Tone tone={savedState.tone}><span aria-hidden="true">{savedState.sym}</span> {savedState.text}</Tone>
              {saved?.at && <When iso={saved.at} className="text-xs" />}
            </span>
          )}
          {!probe && !saved && <span className="text-xs text-muted-foreground">아직 안 함</span>}
          {ro !== undefined && (
            <ActionButton
              size="sm"
              variant="secondary"
              className="rounded-full"
              disabled={!owner}
              title={owner ? undefined : READONLY_PROBE_OWNER}
              disabledReason={READONLY_PROBE_OWNER}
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
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" variant="ghost" className="rounded-full" disabled={!owner} title={owner ? undefined : OWNER_ONLY_REASON} onClick={() => openCreate("brain", { edit: b.name })}>
            <Pencil /> 고치기
          </Button>
          <DeleteBrain b={b} owner={owner} onChange={onChange} />
        </div>
      </div>
    </article>
  );
}

export function BrainsPage() {
  const q = useApi<{ brains: Brain[]; readOnly?: Record<string, ReadOnlyStatus | null>; platform?: string }>("/api/brains");
  const session = useStore(sessionStore);
  const owner = session?.person.role === "owner";
  const probeWhy = whyNot("decide", session?.person ?? null, null, null);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const brains = readBrains(q.data);
  if (brains === null) return <ErrorState error={new Error("두뇌 목록을 읽지 못했어요")} onRetry={q.reload} />;
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  return (
    <div className="space-y-6">
      <PageHeader
        title="두뇌"
        description="에이전트가 생각할 때 쓰는 AI 예요. Claude Code·Codex·API 직접 가운데 골라, 구독 로그인이나 API 키로 연결해요."
        actions={
          // 꺼진 이유는 머리 단추 아래 오른쪽(PageHeader 의 이유 줄 자리) — 본문 왼쪽 끝에 따로 떨어져 있던 것(ORB-325 댓글 2)
          <>
            <Button className="rounded-full" disabled={!owner} title={owner ? undefined : OWNER_ONLY_REASON} onClick={() => openCreate("brain")} aria-describedby={owner ? undefined : "brain-add-why"}>
              <Plus /> 두뇌 더하기
            </Button>
            <Why id="brain-add-why" why={owner ? null : OWNER_ONLY_REASON} />
          </>
        }
      />
      {brains.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="아직 두뇌가 없어요"
            hint="두뇌는 에이전트가 생각할 때 쓰는 AI 예요. 하나 만들면 에이전트에게 일을 맡길 수 있어요."
            action={
              <Button className="rounded-full" disabled={!owner} title={owner ? undefined : OWNER_ONLY_REASON} onClick={() => openCreate("brain")}>
                <Plus /> 두뇌 만들기
              </Button>
            }
          />
        </div>
      ) : (
        <div className="stagger grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {brains.map((b) => (
            <BrainCard key={brainCardKey(b)} b={b} ro={b.permission === "read-only" ? (q.data?.readOnly?.[b.name] ?? null) : undefined} owner={owner} probeWhy={probeWhy} platform={q.data?.platform} onChange={refresh} />
          ))}
        </div>
      )}
    </div>
  );
}
