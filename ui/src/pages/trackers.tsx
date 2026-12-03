// 트래커 - GitHub Issues·GitLab 이슈를 일감으로 가져온다. 제목·본문·열림/닫힘은 트래커가 원본이라 Orbit 에서는 읽기만 하고,
// Orbit 에서 바꾼 상태는 트래커로 자동으로 보내지 않는다. 바깥 이슈 글은 자료라서 화면에는 글자로만 그린다.
// GitLab 주소가 이 PC 밖 평문 http 면 '평문 http 허용'을 켠 트래커만 가져온다 - 켜졌으면 경고, 꺼진 채 http 면 "막힘"을 늘 보인다.
// GitLab '기능 확인'(ORB-16)은 버전·API 판과 기능별 사용 가능 여부를 읽기만 해서 본다 - 모르는 것은 '모름'으로 두고, 옛 판이면 git 범위 경로만이라고 알린다.
// 바깥 변경(PR·MR, ORB-5)은 트래커 줄 안에서 받는다 - 그 저장소의 것만, 읽기만(components/host-changes.tsx).
import { useId, useRef, useState } from "react";
import { CloudDownload, ExternalLink, LockOpen, MessageSquarePlus, Plus, Stethoscope, Ticket, Trash2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { SpecForm, type FieldSpec } from "@/components/spec-form";
import { ActionButton, CodeHint, EmptyState, ErrorState, IdChip, Notice, PageHeader, PageSkeleton, Section, ListGroup, ListRow, Field, fieldAria, Tone, When, Why, toastTone, jumpToForm } from "@/components/common";
import { HostChanges } from "@/components/host-changes";
import { StatusIcon } from "@/components/status-icon";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { api, del, enc, post } from "@/lib/api";
import { secretDeleteConfirm } from "@/lib/confirm";
import { TRACKERS_EMPTY } from "@/lib/empty";
import { josa, splitCode } from "@/lib/plain";
import { STATE, type ToneName } from "@/lib/labels";
import { bumpChange, toast } from "@/lib/store";
import { EXPORT_SWITCH_CONFIRM, EXPORT_SWITCH_HELP, exportLine, type WorkExport } from "@/lib/tracker-export";

type SyncResult = {
  trackerId: string;
  status: "ok" | "unavailable" | "failed";
  at: string;
  created: number;
  updated: number;
  closed: number;
  reopened: number;
  unchanged: number;
  skipped: number;
  truncated: boolean;
  message: string;
  code?: string;
};

type CapState = "available" | "unavailable" | "unknown";
type CapResult = { state: CapState; reason: string };
/** GitLab 기능 확인 결과(서버 src/tracker/gitlab-probe.ts 와 같은 모양). */
type GitLabProbe = {
  at: string;
  apiVersion: "v3" | "v4" | "unknown";
  serverVersion: string | null;
  gitRangeOnly: boolean | null;
  project: CapResult;
  caps: Record<string, CapResult>;
  write: "unknown";
  notes: string[];
};

type JiraProbe = { at: string; ok: boolean; code: string; message: string; serverVersion: string | null; readOnly: true };
/** GitHub 연결 확인 결과(ORB-269, 서버 src/tracker/tracker.ts GithubProbe) - 원인별 문장, 값·토큰 없음. */
type GithubProbe = { at: string; ok: boolean; cause: string; message: string; readOnly: true };

type Tracker = {
  id: string;
  projectId: string;
  kind: "github" | "gitlab" | "jira";
  auth: "gh" | "none" | "token" | "env";
  display: string;
  config: { projectKey?: string; jql?: string };
  tokenEnv: string | null;
  /** null = 금고를 읽지 못해 확인 불가. */
  tokenPresent: boolean | null;
  emailEnv: string | null;
  emailPresent: boolean | null;
  intervalMin: number;
  lastSyncAt: string | null;
  lastAttemptAt: string | null;
  lastResult: SyncResult | null;
  lastProbe: GitLabProbe | null;
  lastJiraProbe: JiraProbe | null;
  lastGithubProbe: GithubProbe | null;
  counts: { open: number; closed: number };
  createdAt: string;
  version: number;
  /** GitLab 주소의 평문 http 상태(서버 판정) - allowed: 허용해서 암호화 없이 나감 · blocked: 허용 안 해 가져오지 않음. */
  plainHttp: "https" | "loopback" | "allowed" | "blocked" | null;
  /** 새 일감을 이 트래커에도 만들기(ORB-236, 기본 꺼짐·전체 owner). */
  exportNew: boolean;
};

export type WorkTrackerInfo = {
  source: string;
  externalRef: string | null;
  tracker: { id: string; kind: "github" | "gitlab" | "jira"; display: string } | null;
  externalState: "open" | "closed" | null;
  url: string | null;
  syncedAt: string | null;
  closedAt: string | null;
  externalKey: string | null;
  externalAssignee: string | null;
  commentable: boolean;
  exports: WorkExport[];
};

const KIND_TEXT: Record<string, string> = { github: "GitHub", gitlab: "GitLab", jira: "Jira" };
const RESULT: Record<string, { sym: string; text: string; tone: ToneName }> = {
  ok: { sym: "✓", text: "가져옴", tone: "ok" },
  failed: STATE.failed!,
  unavailable: { sym: "⊘", text: "사용 불가", tone: "warn" },
};

function ResultBadge({ r }: { r: SyncResult | null }) {
  if (r === null)
    return (
      <Tone tone="muted">
        <span aria-hidden="true">·</span> 아직 안 가져옴
      </Tone>
    );
  const m = RESULT[r.status] ?? { sym: "?", text: r.status, tone: "muted" as const };
  return (
    <Tone tone={m.tone} title={m.text}>
      <span aria-hidden="true">{m.sym}</span> {m.text}
    </Tone>
  );
}

const CAP_TEXT: [string, string][] = [
  ["issues", "이슈"],
  ["mergeRequests", "MR"],
  ["mrNotes", "MR 댓글"],
  ["commitStatus", "커밋 상태"],
  ["pipelines", "파이프라인"],
];
const CAP_MARK: Record<CapState, { sym: string; text: string; tone: ToneName }> = {
  available: { sym: "✓", text: "가능", tone: "ok" },
  unavailable: { sym: "✕", text: "불가", tone: "bad" },
  unknown: { sym: "?", text: "모름", tone: "muted" },
};

/** GitLab 기능 확인 결과 - 판·버전·기능별 가능/불가/모름(이유는 마우스를 올리면). */
function ProbeView({ p }: { p: GitLabProbe | null }) {
  if (p === null) return <p className="text-xs text-muted-foreground text-pretty">기능 확인 전이에요 - '기능 확인'은 버전·API 판과 MR·커밋 상태·파이프라인을 읽기만 해서 봐요(쓰지 않아요).</p>;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg bg-muted/40 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="font-medium">기능 확인</span>
        <Tone tone={p.apiVersion === "unknown" ? "muted" : "info"}>API {p.apiVersion === "unknown" ? "모름" : p.apiVersion}</Tone>
        <span className="text-muted-foreground">{p.serverVersion === null ? "버전 모름" : `GitLab ${p.serverVersion}`}</span>
        {p.gitRangeOnly === true && <Tone tone="warn">git 범위 경로만</Tone>}
        <When iso={p.at} className="text-xs" />
      </div>
      <ul className="flex flex-wrap gap-1.5" aria-label="기능마다 쓸 수 있는지">
        {CAP_TEXT.map(([k, label]) => {
          const c = p.caps[k];
          const m = CAP_MARK[c?.state ?? "unknown"];
          return (
            <li key={k}>
              <Tone tone={m.tone} title={`${label}: ${m.text}${c ? ` - ${c.reason}` : ""}`}>
                <span aria-hidden="true">{m.sym}</span> {label}
                <span className="sr-only"> {m.text}</span>
              </Tone>
            </li>
          );
        })}
        <li>
          <Tone tone="muted" title="쓰기 권한은 써 보지 않아요 - 댓글·상태를 남겨 보면 흔적이 남아요">
            <span aria-hidden="true">?</span> 쓰기
            <span className="sr-only"> 모름</span>
          </Tone>
        </li>
      </ul>
      {p.notes.map((n) => (
        <p key={n} className="text-xs break-words text-pretty text-muted-foreground">
          {n}
        </p>
      ))}
    </div>
  );
}

function KindBadge({ kind }: { kind: string }) {
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-semibold", kind === "github" ? "bg-foreground text-background" : "bg-warn-soft text-warn")}>
      <Ticket className="size-3.5" aria-hidden="true" />
      {KIND_TEXT[kind] ?? kind}
    </span>
  );
}

type VaultStatus = { ok: true; backend: string } | { ok: false; reason: string };
function SecretEditor({ t, field, onChange, onBusyChange }: { t: Tracker; field: "token" | "email"; onChange: () => void; onBusyChange:(busy:boolean)=>void }) {
  const id = useId();
  const pending = useRef(false);
  const [busy,setBusy] = useState(false);
  const [result,setResult] = useState("");
  const [error,setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const present = field === "token" ? t.tokenPresent : t.emailPresent;
  const label = field === "token" ? "토큰" : "이메일";
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
    <span>{label}</span>{present === null ? <Tone tone="bad" title="OS 자격 증명 저장소에서 이 항목을 읽지 못했어요 - 위의 시크릿 저장소 상태를 확인하세요"><span aria-hidden="true">?</span> 확인 불가</Tone> : <Tone tone={present ? "ok" : "warn"}><span aria-hidden="true">{present ? "✓" : "!"}</span> {present ? "있음" : "없음"}</Tone>}
    {!editing ? <Button type="button" variant="ghost" size="sm" onClick={() => {setEditing(true);setResult("");setError("");}}>{present === false ? "넣기" : "바꾸기"}</Button> : <form className="flex w-full min-w-0 flex-wrap gap-2" onSubmit={async (e) => {
      e.preventDefault();
      if(pending.current)return;
      pending.current=true;setBusy(true);onBusyChange(true);setError("");setResult("");
      const secret = value;
      setValue("");
      try { await api("PUT", `/api/trackers/${enc(t.id)}/secret`, { field, value: secret }); setEditing(false); setResult("저장했어요. 다음: 연결 확인"); onChange(); }
      catch { setError("저장하지 못했어요 - 시크릿 저장소 상태를 확인한 뒤 다시 입력해 주세요"); }
      finally { pending.current=false;setBusy(false);onBusyChange(false); }
    }}>
      <Field label={`${label} 새 값`} htmlFor={id} required error={error || undefined}><Input {...fieldAria(id, { error, required: true })} type="password" autoComplete="new-password" required value={value} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1 basis-40" autoFocus /></Field>
      <Button type="submit" size="sm" disabled={busy}>{busy?"저장 중…":"저장"}</Button><Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setEditing(false); setValue(""); }}>취소</Button>
    </form>}
    {!busy&&present !== false && <SecretDelete what={`트래커 ${label}`} onAct={() => del(`/api/trackers/${enc(t.id)}/secret?field=${field}`)} after={onChange} />}
    {result&&<p role="status" className="basis-full">{result}</p>}{error&&!editing&&<p role="alert" className="basis-full text-destructive">{error}</p>}
  </div>;
}

/** 새 일감을 이 트래커에도 만들기(ORB-236) - 켜고 끄기는 전체 owner(서버가 403 으로 막는다). JQL 로만 붙인 Jira 는 어느 프로젝트에 만들지 몰라 못 켠다. */
function ExportSwitch({ t, onChange }: { t: Tracker; onChange: () => void }) {
  const jqlOnly = t.kind === "jira" && !t.config.projectKey;
  // 켜고 끄기는 전체 owner 만(서버 403) - 화면도 같은 판단(ORB-244)으로 끄고 이유를 보인다.
  const ownerWhy = usePermit().why("owner");
  return (
    <fieldset className="min-w-0 space-y-1.5"><legend className="text-[13px] font-medium">새 이슈를 트래커에도 만들기</legend>
    <span className="inline-flex w-full flex-wrap items-center gap-1.5">
      <Tone tone={t.exportNew ? "ok" : "muted"}>{t.exportNew ? "새 이슈를 이 트래커에도 만들어요" : "새 이슈는 Orbit 에만"}</Tone>
      {t.exportNew ? (
        <ActionButton size="sm" variant="ghost" className="rounded-md" disabled={ownerWhy !== null} title={ownerWhy ?? undefined} onAct={() => api("PATCH", `/api/trackers/${enc(t.id)}`, { version: t.version, exportNew: false })} ok="트래커에 만들기를 껐어요" after={onChange}>
          끄기
        </ActionButton>
      ) : (
        <ActionButton size="sm" variant="ghost" className="rounded-md" disabled={jqlOnly || ownerWhy !== null} disabledReason={ownerWhy ?? (jqlOnly ? "JQL 만으로는 만들 프로젝트를 알 수 없어요 - 프로젝트 키로 연결해 주세요" : null)} title={ownerWhy ?? (jqlOnly ? "JQL 로 붙인 Jira 는 어느 프로젝트에 만들지 몰라요 - 프로젝트 키로 붙여 주세요" : undefined)}
          onAct={() => api("PATCH", `/api/trackers/${enc(t.id)}`, { version: t.version, exportNew: true })} confirmTitle="새 이슈를 트래커에도 만들까요?" confirm={EXPORT_SWITCH_CONFIRM} confirmLabel="켜기" ok="새 이슈를 트래커에도 만들어요" after={onChange}>
          켜기
        </ActionButton>
      )}
      <Why why={ownerWhy} className="w-full" />
    </span>
    <p className="text-xs text-muted-foreground">{EXPORT_SWITCH_HELP}</p>
    </fieldset>
  );
}

/** Orbit 일감을 트래커에 만든 결과(ORB-236) - 만듦(키·링크)·못 만듦(이유)·모름·보내는 중. 기록이 없으면 그리지 않는다. */
export function TrackerExports({ workId }: { workId: string }) {
  const q = useApi<WorkTrackerInfo>(`/api/work/${enc(workId)}/tracker`);
  const xs = q.data?.exports ?? [];
  if (xs.length === 0) return null;
  return (
    <section className="surface space-y-2 px-5 py-4" aria-label="트래커에 만든 이슈">
      {xs.map((e) => {
        const line = exportLine(e);
        return (
          <div key={e.trackerId} className="flex min-w-0 flex-wrap items-center gap-2">
            <KindBadge kind={e.kind} />
            <Tone tone={line.tone}>{line.text}</Tone>
            {e.status === "created" && isWebUrl(e.url) && (
              <a href={e.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                <ExternalLink className="size-3.5" aria-hidden="true" /> 트래커에서 보기
              </a>
            )}
            <When iso={e.at} className="ml-auto text-xs" />
          </div>
        );
      })}
    </section>
  );
}

/** 금고 비밀 지우기 - 늘 확인창을 거친다(ORB-251). */
function SecretDelete({ what, onAct, after }: { what: string; onAct: () => Promise<unknown>; after: () => void }) {
  const c = secretDeleteConfirm(what);
  return <ActionButton size="sm" variant="ghost" onAct={onAct} confirmTitle={c.title} confirm={c.body} confirmLabel={c.label} danger ok="비밀 값을 지웠어요" after={after}>지우기</ActionButton>;
}

function TrackerRow({ t, projectName, onChange }: { t: Tracker; projectName: string; onChange: () => void }) {
  // 뗀 직후 하위 칸이 지워진 트래커를 다시 읽어 404 나지 않게, 지우기 전에 먼저 내린다.
  const [leaving, setLeaving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [saving,setSaving] = useState(false);
  // 서버와 같은 판정(ORB-299 J-28): 떼기·평문 http 바꾸기는 프로젝트 관리(mustManage), 지금 가져오기·연결 확인은 결정 권한(mustApprove)
  const permit = usePermit();
  const manageWhy = permit.why("manage", t.projectId);
  const decideWhy = permit.why("decide", t.projectId);
  // 평문 http 를 켜는 것은 토큰이 걸린 트래커면 전체 owner 도 필요(서버 mustOwnerForPlainToken - Codex r1)
  const plainOnWhy = manageWhy ?? (t.tokenEnv !== null || t.auth === "token" ? permit.why("owner") : null);
  const failure = t.kind === "gitlab" ? (t.lastProbe?.project.state === "unavailable" ? t.lastProbe.project.reason : null) : t.kind === "jira" ? (t.lastJiraProbe?.ok === false ? t.lastJiraProbe.message : null) : t.lastGithubProbe?.ok === false ? t.lastGithubProbe.message : null;
  const checked = t.kind === "gitlab" ? Boolean(t.lastProbe) : t.kind === "jira" ? Boolean(t.lastJiraProbe) : Boolean(t.lastGithubProbe);
  // 줄 표지 하나: 연결 실패 > 마지막 가져오기 결과(실패·사용 불가·가져옴) > 아무 결과도 없을 때만 '확인 전'. 연결 확인을 안 했어도 가져오기 실패는 줄에 보인다.
  const resultBadge = failure ? <Tone tone="bad"><StatusIcon status="failed" /> 연결 실패</Tone> : !checked && t.lastResult === null ? <Tone tone="muted"><span aria-hidden="true">○</span> 확인 전</Tone> : <ResultBadge r={t.lastResult} />;
  const syncFailed = t.lastResult !== null && t.lastResult.status !== "ok";
  const syncError = syncFailed ? splitCode(t.lastResult?.message ?? "") : null;
  const syncCode = syncFailed ? t.lastResult?.code ?? syncError?.code : undefined;
  const probeCode = failure ? t.kind === "jira" ? t.lastJiraProbe?.code : t.kind === "github" ? t.lastGithubProbe?.cause : null : null;
  const counts = t.lastSyncAt === null ? "아직 못 가져왔어요"
    : `${syncFailed ? "마지막으로 가져온 이슈: " : ""}열림 ${t.counts.open} · 닫힘 ${t.counts.closed}`;
  const probeButton = <ActionButton size="sm" variant="outline" busyLabel="읽는 중…" disabled={saving || decideWhy !== null} disabledReason={saving ? "비밀 저장 중… 끝나면 연결을 확인할 수 있어요" : decideWhy} onAct={() => post<GitLabProbe | JiraProbe | GithubProbe>(`/api/trackers/${enc(t.id)}/probe`, {})} ok={(r) => ("ok" in r ? r.ok ? r.message : { text: r.message, tone: "bad" } : { text: r.project.state === "available" ? "기능 정보를 읽었어요" : r.project.reason, tone: r.project.state === "available" ? "ok" : r.project.state === "unavailable" ? "bad" : "warn" })} after={onChange}><Stethoscope /> {t.kind === "gitlab" ? "기능 확인" : "연결 확인"}</ActionButton>;
  const syncButton = <ActionButton
            size="sm"
            variant="outline"
            className="rounded-md"
            busyLabel="읽는 중…" disabled={saving || decideWhy !== null} disabledReason={saving?"비밀 저장 중… 끝나면 연결을 확인할 수 있어요":decideWhy}
            onAct={() => post<SyncResult>(`/api/trackers/${enc(t.id)}/sync`, {})}
            ok={(r) => (r.status === "ok" ? `가져왔어요 - ${r.message}` : { text: `${RESULT[r.status]?.text ?? r.status}: ${r.message}`, tone: toastTone(RESULT[r.status]?.tone ?? "bad") })}
            after={onChange}
          >
            <CloudDownload /> 지금 가져오기
          </ActionButton>;
  return (
    <div className="min-w-0">
      <ListRow className="flex-wrap sm:flex-nowrap [&>div:last-child]:min-w-0 [&>div:last-child]:max-w-full [&>div:last-child]:shrink [&>button>span:last-child]:flex-wrap [&>button>span:last-child]:max-w-full [&>button>span:last-child]:shrink" icon={<Ticket className="size-4" />} title={<>{t.display}<span className="sr-only">{expanded ? "상세 접기" : "상세 펼치기"}</span></>} titleText={t.display} meta={`${KIND_TEXT[t.kind]} · ${projectName || "프로젝트"} · ${counts}`}
        wrapTitle={t.lastSyncAt === null || syncFailed} onClick={() => setExpanded((v) => !v)} tone={failure ? "bad" : undefined}
        badges={<>{resultBadge}{t.plainHttp === "blocked" && <Tone tone="bad">■ 평문 전송 막힘</Tone>}{t.plainHttp === "allowed" && <Tone tone="warn">▲ 평문 전송 허용</Tone>}</>}
        time={<When iso={t.lastAttemptAt} />}
        action={failure ? <span className="flex flex-wrap items-center justify-end gap-2">{probeButton}{syncButton}</span> : syncButton} />
      {failure && <p role="status" className="px-3 pb-2 text-xs break-words">{failure} <CodeHint code={probeCode} /></p>}
      {syncFailed && (syncError?.text !== failure || syncCode) && <p role="status" className="px-3 pb-2 text-xs break-words">
        {syncError?.text === failure ? "가져오기 원인 코드" : syncError?.text || "가져오기에 실패한 이유를 확인하지 못했어요. 연결을 확인해 주세요."} <CodeHint code={syncCode} />
      </p>}
      <div hidden={!expanded} className="space-y-3 border-t border-border p-3">
      <a href={`#/work?project=${enc(t.projectId)}`} className="inline-flex min-h-6 items-center text-xs font-medium text-primary hover:underline">{projectName || "프로젝트"} 이슈 목록 보기</a>
      {t.lastResult?.status === "ok" && t.lastResult.message !== "" && <p className="text-xs break-words text-pretty text-muted-foreground">{t.lastResult.message}</p>}
      {t.kind === "gitlab" && <ProbeView p={t.lastProbe} />}
      {t.kind === "jira" && <p className={cn("text-xs break-words text-pretty", t.lastJiraProbe?.ok === false ? "text-bad" : "text-muted-foreground")}>{t.lastJiraProbe ? `${t.lastJiraProbe.message}${t.lastJiraProbe.serverVersion ? ` · ${t.lastJiraProbe.serverVersion}` : ""}` : "연결 확인 전이에요 - 인증·서버 정보를 읽기만 해서 확인해요."}</p>}
      {t.kind === "github" && (
        <p className={cn("text-xs break-words text-pretty", t.lastGithubProbe?.ok === false ? "text-bad" : "text-muted-foreground")}>
          {t.lastGithubProbe ? (
            <>
              <span aria-hidden="true">{t.lastGithubProbe.ok ? "✓ " : "✕ "}</span>
              {t.lastGithubProbe.message} · <When iso={t.lastGithubProbe.at} prefix="확인 " className="text-xs" />
            </>
          ) : (
            "연결 확인 전이에요 - 저장소를 읽기만 해서 확인해요."
          )}
        </p>
      )}
      {t.kind === "jira" && t.config.jql && <p className="text-xs break-words text-muted-foreground">JQL: <code>{t.config.jql}</code></p>}
      {t.kind !== "jira" && !leaving && <HostChanges trackerId={t.id} kind={t.kind} projectId={t.projectId} onChange={onChange} />}
      <div className="flex flex-wrap items-center gap-2">
        {t.auth === "token" && <fieldset disabled={saving} className="w-full min-w-0 space-y-1"><p className="text-xs text-muted-foreground">OS 자격 증명 저장소 · 전체 owner 만 바꿀 수 있어요</p><SecretEditor t={t} field="token" onChange={onChange} onBusyChange={setSaving} />{t.kind === "jira" && <SecretEditor t={t} field="email" onChange={onChange} onBusyChange={setSaving} />}</fieldset>}
        {t.auth === "env" && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            토큰 이름 <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs">{t.tokenEnv ?? "없음(공개 프로젝트)"}</code>
            {t.tokenEnv !== null && <Tone tone={t.tokenPresent ? "ok" : "warn"}><span aria-hidden="true">{t.tokenPresent ? "✓" : "!"}</span> {t.tokenPresent ? "환경변수 있음" : "환경변수 비어 있음"}</Tone>}
          </span>
        )}
        {t.kind === "jira" && t.auth === "env" && <span className="text-xs text-muted-foreground">이메일 이름 <code>{t.emailEnv}</code> · {t.emailPresent ? "환경변수 있음" : "환경변수 비어 있음"} · 읽기만</span>}
        {(t.plainHttp === "allowed" || t.plainHttp === "blocked") && (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <Tone tone={t.plainHttp === "allowed" ? "warn" : "bad"}>
              <LockOpen className="size-3" aria-hidden="true" />
              {t.plainHttp === "allowed" ? "평문 http(허용됨 - 암호화 없이 나감)" : "평문 http 막힘(가져오지 않음)"}
            </Tone>
            {t.plainHttp === "allowed" ? (
              <ActionButton size="sm" variant="ghost" className="rounded-md" disabled={manageWhy !== null} onAct={() => api("PATCH", `/api/trackers/${enc(t.id)}`, { version: t.version, allowPlainHttp: false })} ok="평문 http 허용을 껐어요" after={onChange}>
                허용 끄기
              </ActionButton>
            ) : (
              <ActionButton
                size="sm"
                variant="ghost"
                className="rounded-md"
                disabled={plainOnWhy !== null}
                onAct={() => api("PATCH", `/api/trackers/${enc(t.id)}`, { version: t.version, allowPlainHttp: true })}
                confirmTitle="평문 http 를 허용할까요?"
                confirm={`허용하면 ${t.display} 와 주고받는 이슈 내용${t.tokenEnv ? "과 토큰" : ""}이 암호화 없이 나가요. 폐쇄망의 옛 GitLab 처럼 https 를 쓸 수 없을 때만 켜세요. 토큰이 걸린 트래커는 전체 owner 만 켤 수 있어요.`}
                confirmLabel="허용"
                danger
                ok="평문 http 를 허용했어요"
                after={onChange}
              >
                허용하기
              </ActionButton>
            )}
          </span>
        )}
        <ExportSwitch t={t} onChange={onChange} />
        <span className="text-xs text-muted-foreground">{t.intervalMin}분마다(하트비트가 돌 때)</span>
        <IdChip id={t.id} />
        <span className="ml-auto flex flex-wrap gap-2">
          {/* 연결 실패일 때는 「연결 확인」·「지금 가져오기」 둘 다 줄 끝에 늘 보인다 - 여기에는 줄 끝에 없는 쪽만 */}
          {!failure && probeButton}
          <ActionButton
            size="sm"
            variant="ghost"
            className="rounded-md text-bad hover:text-bad"
            disabled={manageWhy !== null}
            onAct={async () => { setLeaving(true); try { const r = await del<{ warning?: string }>(`/api/trackers/${enc(t.id)}`); if (r.warning) toast(r.warning, "bad"); return r; } catch (e) { setLeaving(false); throw e; } }}
            confirmTitle="트래커를 뗄까요?"
            confirm={`${t.display}${josa(t.display, "을", "를")} 이 프로젝트에서 떼어요. 이미 가져온 이슈는 지우지 않고 그대로 남아요(더는 맞추지 않아요).`}
            confirmLabel="떼기"
            danger
            ok="뗐어요"
            after={onChange}
          >
            <Trash2 /> 떼기
          </ActionButton>
        </span>
        {/* 꺼진 버튼의 이유는 한 번씩 - 보기 전용이면 두 이유가 같은 말이라 한 줄(ORB-299) */}
        <Why why={decideWhy} className="w-full text-right" />
        {manageWhy !== decideWhy && <Why why={manageWhy} className="w-full text-right" />}
        {t.plainHttp === "blocked" && plainOnWhy !== manageWhy && <Why why={plainOnWhy} className="w-full text-right" />}
      </div>
      </div>
    </div>
  );
}

function AuthTrackerForm({ kind, fields, onAdded }: { kind: Tracker["kind"]; fields: FieldSpec[]; onAdded: () => void }) {
  const vault = useApi<VaultStatus>("/api/vault/status");
  const uid = useId();
  const [choice, setChoice] = useState("");
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const auth = choice || (kind === "github" ? "gh" : vault.data?.ok ? "token" : kind === "jira" ? "env" : "none");
  return <div className="min-w-0 space-y-4">
    <Field label="인증 방식" htmlFor={`${uid}-auth`}><NativeSelect {...fieldAria(`${uid}-auth`)} value={auth} onChange={(e) => { setChoice(e.target.value); setToken(""); setEmail(""); }} className="w-full">
      {kind === "github" && <NativeSelectOption value="gh">이 PC 의 gh 로그인</NativeSelectOption>}
      {kind === "gitlab" && <NativeSelectOption value="none">없음(공개 프로젝트)</NativeSelectOption>}
      <NativeSelectOption value="token" disabled={!vault.data?.ok}>토큰 입력(OS 자격 증명 저장소)</NativeSelectOption>
      {kind !== "github" && <NativeSelectOption value="env">환경변수 이름(고급)</NativeSelectOption>}
    </NativeSelect></Field>
    {vault.data?.ok === false && <p className="break-words text-xs text-warn">{vault.data.reason} {kind === "github" ? "gh auth login 으로 로그인하세요." : "값은 orbit up 을 띄운 셸에 두고 환경변수 이름을 적으세요."}</p>}
    <SpecForm key={auth} fields={fields.filter((f) => !["tokenEnv", "emailEnv"].includes(f.name) || auth === "env")} submitLabel="붙이기" footer={auth === "token" ? <div className="w-full min-w-0 space-y-3">
      {kind === "jira" && <Field label="이메일" htmlFor={`${uid}-email`} required><Input {...fieldAria(`${uid}-email`, { required: true })} type="password" autoComplete="new-password" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>}
      <Field label={kind === "jira" ? "API 토큰" : "토큰"} htmlFor={`${uid}-token`} required><Input {...fieldAria(`${uid}-token`, { required: true })} type="password" autoComplete="new-password" required value={token} onChange={(e) => setToken(e.target.value)} /></Field>
      <p className="text-xs text-muted-foreground">전체 owner 만 저장할 수 있어요. 저장 후에는 값은 보이지 않고 있음·없음(시크릿 저장소를 읽지 못하면 확인 불가)만 보여요.</p>
    </div> : undefined} onSubmit={async (v) => {
      if (auth === "token" && !vault.data?.ok) throw new Error("시크릿 저장소를 쓸 수 없어요. 인증 방식을 다시 골라 주세요.");
      const t = await post<Tracker>("/api/trackers", { ...v, kind, auth });
      try {
        if (auth === "token") {
          await api("PUT", `/api/trackers/${enc(t.id)}/secret`, { field: "token", value: token });
          if (kind === "jira") await api("PUT", `/api/trackers/${enc(t.id)}/secret`, { field: "email", value: email });
        }
        toast("트래커를 붙였어요 - 연결 확인 후 지금 가져오기를 누르세요", "ok");
      } catch { throw new Error("트래커는 붙었지만 비밀 저장이 끝나지 않았어요. 붙은 트래커의 넣기·바꾸기로 다시 저장하세요."); }
      finally { setToken(""); setEmail(""); onAdded(); }
    }} />
  </div>;
}

function AddTracker({ onAdded }: { onAdded: () => void }) {
  const dir = useDir();
  const permit = usePermit();
  // 붙이기는 그 프로젝트의 관리 권한(서버 mustManage) - 고를 수 있는 프로젝트만 보이고, 하나도 없으면 양식 대신 이유(ORB-299 J-28)
  const manageable = permit.projectsFor("manage");
  const projectOpts: [string, string][] = dir.projects.filter((p) => manageable.includes(p.id)).map((p) => [p.id, p.name]);
  if (dir.ready && dir.projects.length === 0)
    return (
      <EmptyState
        compact
        title="트래커를 붙이려면 먼저 프로젝트가 필요해요"
        action={
          <Button asChild size="sm" className="rounded-md">
            <a href="#/projects">프로젝트로</a>
          </Button>
        }
      />
    );
  if (dir.ready && projectOpts.length === 0) return <Why why={permit.why("manage", dir.projects[0]?.id ?? null)} />;
  return (
    <Tabs defaultValue="github">
      <TabsList>
        <TabsTrigger value="github">GitHub</TabsTrigger>
        <TabsTrigger value="gitlab">GitLab</TabsTrigger>
        <TabsTrigger value="jira">Jira Cloud</TabsTrigger>
      </TabsList>
      <TabsContent value="github" className="pt-2">
        <AuthTrackerForm kind="github" onAdded={onAdded}
          fields={[
            { name: "projectId", label: "프로젝트", type: "select", options: projectOpts },
            { name: "repo", label: "저장소(owner/name)", required: true, placeholder: "owner/name", mono: true },
          ]}
        />
      </TabsContent>
      <TabsContent value="jira" className="pt-2">
        <AuthTrackerForm kind="jira" onAdded={onAdded} fields={[
          { name: "projectId", label: "프로젝트", type: "select", options: projectOpts },
          { name: "baseUrl", label: "Jira Cloud 사이트 주소", required: true, placeholder: "https://example.atlassian.net", mono: true },
          { name: "projectKey", label: "프로젝트 키", placeholder: "EXAMPLE", mono: true, hint: "프로젝트 키 또는 아래 JQL 중 하나만 적어요. 닫힘도 확인하려면 JQL 에서 상태를 제한하지 마세요." },
          { name: "jql", label: "JQL(프로젝트 키 대신)", placeholder: 'project = "EXAMPLE" ORDER BY key ASC', mono: true },
          { name: "emailEnv", label: "이메일 환경변수 이름", required: true, placeholder: "ORBIT_JIRA_EMAIL", mono: true },
          { name: "tokenEnv", label: "API 토큰 환경변수 이름", required: true, placeholder: "ORBIT_JIRA_TOKEN", mono: true, hint: "이메일·토큰 값은 'orbit up' 을 띄운 셸 환경에 넣어요. 여기에는 ORBIT_ 로 시작하는 이름만 적어요. 전체 owner 만 연결할 수 있어요. Jira 에는 댓글·상태를 보내지 않아요." },
        ]} />
      </TabsContent>
      <TabsContent value="gitlab" className="pt-2">
        <AuthTrackerForm kind="gitlab" onAdded={onAdded}
          fields={[
            { name: "projectId", label: "프로젝트", type: "select", options: projectOpts },
            { name: "baseUrl", label: "GitLab 주소", required: true, placeholder: "https://gitlab.example.com", mono: true },
            { name: "projectPath", label: "프로젝트 경로 또는 번호", required: true, placeholder: "group/project", mono: true },
            {
              name: "tokenEnv",
              label: "토큰 환경변수 이름",
              required: true,
              placeholder: "ORBIT_GITLAB_TOKEN",
              mono: true,
              hint: "토큰 값이 아니라 이름만 적어요(ORBIT_ 로 시작). 값은 'orbit up' 을 띄운 셸 환경에 넣어 두세요 - Orbit 은 값을 저장하지 않아요. 데몬 환경의 비밀이라 토큰 이름은 전체 owner 만 정할 수 있어요.",
            },
            {
              name: "allowPlainHttp",
              label: "평문 http 허용(꼭 필요할 때만)",
              type: "checkbox",
              hint: "폐쇄망의 옛 GitLab 처럼 https 를 쓸 수 없을 때만 켜요 - 토큰·이슈 내용이 암호화 없이 나가요. https 나 이 PC 안 주소면 켜지 않아도 돼요.",
              warnWhenChecked: "⚠ 켰어요 - 이 PC 밖 http 주소면 토큰과 이슈 내용이 암호화 없이 나가요.",
            },
          ]}
        />
      </TabsContent>
    </Tabs>
  );
}

export function TrackersPage() {
  const dir = useDir();
  const permit = usePermit();
  const canAdd = permit.why("owner") === null || permit.projectsFor("manage").length > 0;
  const [adding, setAdding] = useState(false);
  const showAdd = adding && canAdd;
  const q = useApi<{ trackers: Tracker[] }>("/api/trackers");
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const ts = q.data.trackers;
  const openAdd = () => { setAdding(true); requestAnimationFrame(() => jumpToForm("add-tracker")); };
  return (
    <div className="space-y-7">
      <PageHeader
        title="트래커"
        description="GitHub·GitLab·Jira 의 이슈를 가져와요."
        actions={canAdd && ts.length > 0 && (
          <Button size="sm" className="rounded-md" onClick={openAdd}>
            <Plus /> 트래커 붙이기
          </Button>
        )}
      />
      <details className="text-[13px] text-muted-foreground"><summary className="min-h-6 cursor-pointer">트래커 사용 안내</summary><p>제목·본문은 트래커에서 고쳐요. Orbit 에서 바꾼 상태는 자동으로 보내지 않아요. 붙이고 떼기는 프로젝트 owner, 지금 가져오기와 연결 확인은 결정 권한이 필요해요.</p></details>
      {ts.length === 0 ? !showAdd && <EmptyState title={TRACKERS_EMPTY.title} hint={canAdd ? TRACKERS_EMPTY.hint : undefined}
        action={canAdd && <Button size="sm" variant="outline" onClick={openAdd}><Plus /> 트래커 붙이기</Button>} /> :
        <ListGroup title="붙은 트래커" count={ts.length}>{ts.map((t) => <TrackerRow key={t.id} t={t} projectName={dir.projectOf(t.projectId)?.name ?? ""} onChange={refresh} />)}</ListGroup>}
      {showAdd && <Section variant="boxed" title="새 트래커" id="add-tracker"><AddTracker onAdded={() => { setAdding(false); refresh(); }} /></Section>}

    </div>
  );
}

const isWebUrl = (u: string | null): u is string => typeof u === "string" && /^https?:\/\//i.test(u);

/** 일감 상세에 붙는 트래커 칸 - "트래커에서 고치세요"·"트래커에서 닫힘" 표시, 검토 중·완료면 외부 이슈 댓글(사람이 누를 때만). */
export function TrackerNote({ workId }: { workId: string }) {
  const q = useApi<WorkTrackerInfo>(`/api/work/${enc(workId)}/tracker`);
  const [text, setText] = useState("");
  if (!q.data) return null;
  const i = q.data;
  return (
    <section className="surface space-y-3 px-5 py-4" aria-label="트래커 사본">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {i.externalState === "closed" ? (
          <Tone tone="warn">
            <span aria-hidden="true">⊘</span> 트래커에서 닫힘
          </Tone>
        ) : i.externalState === "open" ? (
          <Tone tone="ok">
            <span aria-hidden="true">●</span> 트래커에서 열림
          </Tone>
        ) : (
          <Tone tone="muted">
            <span aria-hidden="true">·</span> 트래커 연결 없음
          </Tone>
        )}
        {i.tracker && <KindBadge kind={i.tracker.kind} />}
        {i.externalRef && <code className="max-w-full truncate rounded bg-secondary px-1.5 py-0.5 font-mono text-xs" title={i.externalKey ?? i.externalRef}>{i.externalKey ?? i.externalRef}</code>}
        {i.externalAssignee && <span className="text-xs text-muted-foreground">Jira 담당: {i.externalAssignee}</span>}
        {isWebUrl(i.url) && (
          <a href={i.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
            <ExternalLink className="size-3.5" aria-hidden="true" /> 트래커에서 보기
          </a>
        )}
        {i.syncedAt && <When iso={i.syncedAt} prefix="맞춘 때 " className="ml-auto text-xs" />}
      </div>
      <Notice tone="info">
        <b>트래커에서 고치세요</b> - 제목·본문은 트래커가 원본이라 여기서는 읽기만 해요. Orbit 에서 바꾼 상태는 트래커로 자동으로 보내지 않아요.
      </Notice>
      {i.externalState === "closed" && (
        <p className="text-sm text-pretty text-muted-foreground">
          트래커에서 닫혔어요{i.closedAt ? " " : ""}
          {i.closedAt && <When iso={i.closedAt} />}. Orbit 상태는 그대로예요 - 필요하면 직접 바꾸세요.
        </p>
      )}
      {i.commentable && (
        <div className="space-y-2 border-t border-border/60 pt-3">
          <label htmlFor={`tracker-comment-${workId}`} className="text-[13px] font-medium">
            외부 이슈에 댓글 남기기
          </label>
          <Textarea id={`tracker-comment-${workId}`} rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="예: Orbit 에서 검토를 마쳤어요 - 검사 기록·결정 카드는 Orbit 에서 확인하세요." />
          <div className="flex justify-end">
            <ActionButton
              size="sm"
              className="rounded-md"
              disabled={text.trim() === ""}
              disabledReason="남길 댓글을 적어 주세요"
              freeze={() => text}
              onAct={(body: string) => post(`/api/work/${enc(workId)}/tracker/comment`, { body })}
              confirmTitle="외부 이슈에 댓글을 남길까요?"
              confirm="이 글이 트래커 이슈에 댓글로 남아요. 트래커를 보는 사람 모두에게 보이고, Orbit 에서 지울 수 없어요."
              confirmLabel="남기기"
              ok="댓글을 남겼어요"
              after={() => setText("")}
            >
              <MessageSquarePlus /> 댓글 남기기
            </ActionButton>
          </div>
        </div>
      )}
    </section>
  );
}
