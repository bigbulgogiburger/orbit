// 두뇌 - 에이전트가 생각할 때 쓰는 AI. Claude Code·Codex·API 직접 가운데 사용자가 만들고 고치고 지운다. 응답 읽기·표시 결정은 lib/brains.ts.
import { span } from "@/lib/format";
import { useState } from "react";
import { BrainCircuit, Pencil, Plus, ShieldCheck, Stethoscope, Trash2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ActionButton, EmptyState, ErrorState, PageHeader, PageSkeleton, ListGroup, ListRow, Field, fieldAria, StateBadge, Tone, When, Why } from "@/components/common";
import { isViewerWhy, whyNot } from "@/lib/permissions";
import { useApi } from "@/hooks/use-api";
import { del, enc, post } from "@/lib/api";
import { OWNER_ONLY_REASON, PROBE_NOT_YET, WINDOWS_SANDBOX_HINT, WINDOWS_SANDBOX_OPTIONS, PROBE_STATE, authChip, brainCardKey, brainDeleteErrorText, brainDescription, brainKeyState, brainKindText, isUnsupported, keyChip, loginView, pricingChip, readBrains, readOnlyOnRow, readProbe, savedProbe, showWindowsSandbox, storedProfile } from "@/lib/brains";
import { useDir } from "@/hooks/use-directory";
import { brainDeleteConfirm } from "@/lib/confirm";
import { bumpChange, openCreate, sessionStore, useStore } from "@/lib/store";
import type { Brain, BrainProbe, ReadOnlyStatus } from "@/lib/types";

/** orbit 두뇌 주소의 평문 http 표시(서버가 최종 판정 - 막힌 것은 검진·실행에서 이유와 함께 거절된다). */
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

/** 읽기 전용 확인 결과 배지 - 증명됨이어도 지문이 바뀌었으면(current=false) 효력이 없다고 보인다. */
function ReadOnlyBadge({ s }: { s: ReadOnlyStatus | null }) {
  if (s === null) return <Tone tone="muted"><span aria-hidden="true">○</span> 읽기 전용 확인 안 함</Tone>;
  if (!s.current) return <Tone tone="warn" title="확인한 뒤 프로필·CLI 가 바뀌었어요 - 다시 확인해야 믿어요"><span aria-hidden="true">↻</span> 읽기 전용 확인 낡음</Tone>;
  if (s.verdict === "proved") return <Tone tone="ok"><span aria-hidden="true">✓</span> 읽기 전용 증명됨</Tone>;
  return <Tone tone={s.verdict === "failed" ? "bad" : "warn"}><span aria-hidden="true">{s.verdict === "failed" ? "✕" : "?"}</span> {s.verdict === "failed" ? "읽기 전용 실패 - 쓰기가 됐어요" : "읽기 전용 증명 못 함"}</Tone>;
}

const READONLY_PROBE_OWNER = "읽기 전용 확인은 전체 owner 만 할 수 있어요 - owner 에게 부탁해 주세요";

function DeleteBrain({ b, owner, onChange, viewerWhyId }: { b: Brain; owner: boolean; onChange: () => void; viewerWhyId?: string }) {
  const ask = brainDeleteConfirm(b, useDir().agents);
  return (
    <ActionButton
      size="sm"
      variant="ghost"
      className="ml-auto rounded-md text-bad hover:text-bad"
      disabled={!owner}
      title={owner ? undefined : OWNER_ONLY_REASON}
      disabledReason={viewerWhyId ? null : OWNER_ONLY_REASON}
      aria-describedby={viewerWhyId}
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

/** viewerWhyId: 보기 전용이면 머리의 이유 한 줄(id) - 줄마다 이유를 다시 쓰지 않고 그 줄을 가리킨다(ORB-537-10). */
function BrainCard({ b, ro, owner, probeWhy, platform, onChange, viewerWhyId }: { b: Brain; ro: ReadOnlyStatus | null | undefined; owner: boolean; probeWhy: string | null; platform: string | undefined; onChange: () => void; viewerWhyId?: string }) {
  const [probe, setProbe] = useState<BrainProbe | null>(null);
  const [windowsSandbox, setWindowsSandbox] = useState<"user" | "unelevated">(b.windowsSandbox ?? "user");
  const plain = plainHttpOf(b);
  const kindText = brainKindText(b);
  const [expanded, setExpanded] = useState(false);
  const unsupported = isUnsupported(b);
  if (unsupported) return <div className="min-w-0"><ListRow icon={<BrainCircuit className="size-4" />} title={b.name} meta="더 지원하지 않는 종류예요 - 지우고 새로 만들어 주세요" badges={<Tone tone="warn">▲ 지원 종료</Tone>} action={<DeleteBrain b={b} owner={owner} onChange={onChange} viewerWhyId={viewerWhyId} />} /></div>;
  const auth = authChip(b);
  const keyState = brainKeyState(b, probe);
  const key = keyState === null ? null : keyChip(keyState);
  const login = probe ? loginView(b, probe) : null;
  const pricing = pricingChip(b);
  // 이 카드에서 아직 누르지 않았으면 서버가 보관한 마지막 연결 확인 - 새로 열어도 '아직 안 함'으로 돌아가지 않고 홈 첫 세팅과 같은 말(ORB-320 1)
  const saved = probe ? null : savedProbe(b);
  const savedState = saved ? PROBE_STATE[saved.status] : null;
  return (
    <div className="min-w-0">
      <ListRow className="flex-wrap sm:flex-nowrap [&>div:last-child]:min-w-0 [&>div:last-child]:max-w-full [&>div:last-child]:shrink [&>button>span:last-child]:flex-wrap [&>button>span:last-child]:max-w-full [&>button>span:last-child]:shrink" icon={<BrainCircuit className="size-4" />} title={<>{b.name}<span className="sr-only">{expanded ? "상세 접기" : "상세 펼치기"}</span></>} titleText={b.name}
        meta={`${kindText} · ${key?.text ?? auth.text}`}
        onClick={() => setExpanded((v) => !v)}
        badges={<>{readOnlyOnRow(ro) && <ReadOnlyBadge s={ro ?? null} />}{unsupported ? <Tone tone="warn">▲ 지원 종료</Tone> : <span data-testid="brain-saved-probe">{probe ? <StateBadge k={probe.status} /> : savedState ? <Tone tone={savedState.tone}>{savedState.sym} {savedState.text}</Tone> : <Tone tone="muted">{PROBE_NOT_YET}</Tone>}</span>}{plain && <Tone tone={plain === "allowed" ? "warn" : "bad"}>{plain === "allowed" ? "▲ 평문 http 허용" : "■ 평문 http 막힘"}</Tone>}{b.kind === "codex" && b.windowsSandbox === "unelevated" && <Tone tone="warn">▲ 격리 약함</Tone>}</>}
        time={saved?.at ? <When iso={saved.at} /> : undefined}
        action={<ActionButton size="sm" variant="outline" disabled={unsupported || probeWhy !== null} disabledReason={unsupported ? "지원하지 않는 종류예요 - 새 모델을 연결해 주세요" : viewerWhyId ? null : probeWhy} aria-describedby={unsupported ? undefined : viewerWhyId} onAct={() => post<unknown>(`/api/brains/${enc(b.name)}/probe`, {})} after={(r) => { setProbe(readProbe(r)); setExpanded(true); }}><Stethoscope /> 연결 확인</ActionButton>} />
      {probe?.status === "fail" && probe.checks[0] && <p role="status" className="px-3 pb-2 text-xs break-words text-bad">{probe.checks[0].message}</p>}
      <div hidden={!expanded} className="space-y-3 border-t border-border p-3">
      {unsupported && <p className="text-sm text-warn">더 지원하지 않는 종류예요 - 지우고 새로 만들어 주세요</p>}

      {brainDescription(b) && <p className="text-sm break-words text-pretty">{brainDescription(b)}</p>}
      {b.kind === "codex" && showWindowsSandbox(platform) && (
        <div className="space-y-2">
          <Field label="Windows 샌드박스" htmlFor={`windows-sandbox-${b.name}`} help={WINDOWS_SANDBOX_HINT}>
          <NativeSelect {...fieldAria(`windows-sandbox-${b.name}`, { help: true })} className="w-full" value={windowsSandbox} onChange={(e) => setWindowsSandbox(e.target.value === "unelevated" ? "unelevated" : "user")}>
            {WINDOWS_SANDBOX_OPTIONS.map(([v, label]) => <NativeSelectOption key={v} value={v}>{label}</NativeSelectOption>)}
          </NativeSelect>
          </Field>
          {windowsSandbox === "unelevated" && <p className="text-xs text-warn">격리 약함(관리자 설정 없는 codex Windows 샌드박스). Orbit의 격리 실행 환경으로 치지 않아요.</p>}
          <ActionButton size="sm" variant="outline" disabled={!owner || windowsSandbox === (b.windowsSandbox ?? "user")} title={owner ? undefined : OWNER_ONLY_REASON} disabledReason={owner || viewerWhyId ? null : OWNER_ONLY_REASON} aria-describedby={viewerWhyId} onAct={() => post("/api/brains", { ...storedProfile(b), windowsSandbox })} after={() => { setProbe(null); onChange(); }}>샌드박스 저장</ActionButton>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5 text-xs">
        <Tone tone={auth.tone} title={auth.text}><span aria-hidden="true">{auth.sym}</span> {auth.text}</Tone>
        {key && <Tone tone={key.tone}><span aria-hidden="true">{key.sym}</span> {key.text}</Tone>}
        <Tone tone={pricing.tone}><span aria-hidden="true">{pricing.sym}</span> 값 매기는 방식 {pricing.text}</Tone>
        <Tone tone={b.permission === "read-only" ? "ok" : "warn"}><span aria-hidden="true">{b.permission === "read-only" ? "●" : "▲"}</span> {b.permission === "read-only" ? "코드를 읽기만 해요" : "작업용 폴더의 코드를 고칠 수 있어요"}</Tone>
        {b.model && <Tone tone="muted" className="max-w-full" title={b.model}><span className="min-w-0 truncate">모델 {b.model}</span></Tone>}
        {b.kind === "codex" && b.windowsSandbox === "unelevated" && <Tone tone="warn"><span aria-hidden="true">▲</span> 격리 약함(관리자 설정 없는 codex Windows 샌드박스)</Tone>}
        <Tone tone="muted" className="tnum">
          제한 {span(b.timeoutSec * 1000)}
        </Tone>
        {ro !== undefined && <ReadOnlyBadge s={ro} />}
        {plain && (
          <Tone tone={plain === "allowed" ? "warn" : "bad"} title={plain === "allowed" ? "키와 작업 내용이 암호화 없이 나가요" : "암호화되지 않은 외부 주소라 실행하지 않아요 - 보안 주소나 평문 허용 설정을 확인해 주세요"}>
            <span aria-hidden="true">{plain === "allowed" ? "▲" : "■"}</span> {plain === "allowed" ? "평문 http(허용됨)" : "평문 http 막힘"}
          </Tone>
        )}
      </div>
      {probe && (
        <div className="space-y-1.5 rounded-lg bg-muted/60 p-3" role="status">
          <div className="flex flex-wrap items-center gap-2">
            <StateBadge k={probe.status} />
            {login && <Tone tone={login.tone}><span aria-hidden="true">{login.sym}</span> {login.text}</Tone>}
            {probe.version && <span className="min-w-0 font-mono text-xs break-all text-muted-foreground">{probe.version}</span>}
          </div>
          {login?.hint && <p className="text-xs break-words text-warn">{login.hint}</p>}
          {probe.checks.filter((_, i) => probe.status !== "fail" || i !== 0).map((c) => (
            <p key={c.code} className={cn("text-xs break-words", c.level === "error" ? "text-bad" : c.level === "warn" ? "text-warn" : "text-muted-foreground")}>
              {c.message}
            </p>
          ))}
        </div>
      )}
      {ro && ro.reasons.length > 0 && (
        <div className="space-y-1 rounded-lg bg-muted/60 p-3" role="status">
          {ro.reasons.map((x, i) => (
            <p key={i} className="text-xs break-words text-muted-foreground">
              {x.message}
            </p>
          ))}
        </div>
      )}
      {/* 버튼 줄은 종류와 상관없이 같은 배치 - 윗줄 확인, 아랫줄 고치기·지우기(ORB-320 4) */}
      <div className="mt-auto flex flex-col gap-2 border-t border-border/60 pt-3" data-testid="brain-actions">
        <div className="flex flex-wrap items-center gap-2">
          {ro !== undefined && (
            <ActionButton
              size="sm"
              variant="outline"
              className="rounded-md"
              disabled={!owner}
              title={owner ? undefined : READONLY_PROBE_OWNER}
              disabledReason={viewerWhyId ? null : READONLY_PROBE_OWNER}
              aria-describedby={viewerWhyId}
              onAct={() => post<{ verdict: string }>(`/api/brains/${enc(b.name)}/readonly-probe`, {})}
              confirmTitle="읽기 전용인지 확인할까요?"
              confirm="모델을 한 번 불러 빈 시험 폴더에서 일부러 파일을 쓰게 해 보고, 정말 막혔는지 봐요. 모델 토큰을 쓰고 예산에 잡혀요(1~3분)."
              confirmLabel="확인 시작"
              ok={(r) => (r.verdict === "proved" ? "읽기 전용이 증명됐어요" : r.verdict === "failed" ? { text: "쓰기가 막히지 않았어요 - 읽기 전용 실패", tone: "bad" } : { text: "증명하지 못했어요 - 이유를 보세요", tone: "warn" })}
              after={onChange}
            >
              <ShieldCheck /> 읽기 전용 확인
            </ActionButton>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button size="sm" variant="ghost" className="rounded-md" disabled={!owner} title={owner ? undefined : OWNER_ONLY_REASON} aria-describedby={viewerWhyId} onClick={() => openCreate("brain", { edit: b.name })}>
            <Pencil /> 고치기
          </Button>
          <DeleteBrain b={b} owner={owner} onChange={onChange} viewerWhyId={viewerWhyId} />
        </div>
      </div>
      </div>
    </div>
  );
}

export function BrainsPage() {
  const q = useApi<{ brains: Brain[]; readOnly?: Record<string, ReadOnlyStatus | null>; platform?: string }>("/api/brains");
  const session = useStore(sessionStore);
  const owner = session?.person.role === "owner";
  const probeWhy = whyNot("decide", session?.person ?? null, null, null);
  // 보기 전용이면 이유는 머리의 「모델 추가」 이유 한 줄(brain-add-why)만 - 줄 버튼은 그 줄을 가리킨다(ORB-537-10, 모델 4개면 같은 문장 4번이던 것)
  const viewerWhyId = isViewerWhy(probeWhy) ? "brain-add-why" : undefined;
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const brains = readBrains(q.data);
  if (brains === null) return <ErrorState error={new Error("모델 목록을 읽지 못했어요")} onRetry={q.reload} />;
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  return (
    <div className="space-y-7">
      <PageHeader
        title="모델"
        description="에이전트가 쓸 AI 를 연결해요."
        actions={
          // 꺼진 이유는 머리 버튼 아래 오른쪽(PageHeader 의 이유 줄 자리) - 본문 왼쪽 끝에 따로 떨어져 있던 것(ORB-325 댓글 2)
          <>
            <Button className="rounded-md" disabled={!owner} title={owner ? undefined : OWNER_ONLY_REASON} onClick={() => openCreate("brain")} aria-describedby={owner ? undefined : "brain-add-why"}>
              <Plus /> 모델 추가
            </Button>
            <Why id="brain-add-why" why={owner ? null : OWNER_ONLY_REASON} />
          </>
        }
      />
      {brains.length === 0 ? (
        <div>
          <EmptyState
            title="아직 모델이 없어요"
            hint="머리의 모델 추가를 누르면 에이전트가 쓸 AI 를 연결할 수 있어요."

          />
        </div>
      ) : (
        <ListGroup aria-label="연결한 모델">
          {brains.map((b) => (
            <BrainCard key={brainCardKey(b)} b={b} ro={b.permission === "read-only" ? (q.data?.readOnly?.[b.name] ?? null) : undefined} owner={owner} probeWhy={probeWhy} platform={q.data?.platform} onChange={refresh} viewerWhyId={viewerWhyId} />
          ))}
        </ListGroup>
      )}
    </div>
  );
}
