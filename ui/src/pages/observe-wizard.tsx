import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AgentChip, CodeHint, ErrorState, Field, NeedBox, Notice, PageHeader, PageSkeleton, When, Why, fieldAria } from "@/components/common";
import { ConnectWizard } from "@/components/connect-wizard";
import { StepTest, type StepTestRow } from "@/components/step-test";
import { Connected, type ConnectedRow } from "@/components/connected";
import { FingerprintMatch, fingerprintPreview } from "@/components/fingerprint-match";
import { ServerChoice, ServerInput } from "@/components/server-fields";
import { ConnectPastePreview, useConnectPaste } from "@/components/connect-paste";
import { ObserveAgentHelp } from "@/components/observe-agent-help";
import { KeyCommand } from "@/components/key-command";
import { MetricFields, defaultMetrics, metricWizardErrors } from "@/components/observe-metrics";
import { LogCommandHint } from "@/components/log-command-hint";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { go } from "@/hooks/use-route";
import { ApiError, api, del, enc, get, post } from "@/lib/api";
import { observeNeed } from "@/lib/empty";
import { workListHref } from "@/lib/goal-work";
import { defaultMonitorAgent, mergeSetupReadResults, monitorCandidates, readIssueHref, readResultText, sourceProblem, type ReadResult } from "@/lib/observe";
import { fieldProblem } from "@/lib/observe-add";
import { SERVICE_ROUTE_HELP, serviceOptions, showServicePicker, type ServiceList } from "@/lib/observe-service";
import { sshPathExample } from "@/lib/folders";
import { josa } from "@/lib/plain";
import { pastedServer, probeRequest, serverTestRows } from "@/lib/server-wizard";
import { sshFailureCopy, type SshProbeStep } from "@/lib/connect-steps";
import { bumpChange, sessionStore, useStore } from "@/lib/store";
import type { VaultStatus } from "@/components/observe-secrets";
import type { Source } from "./observe";
import { ObserveCloudAdd } from "./observe-cloud-add";
import { ObserveConnectionKind } from "./observe-template";

const steps = ["붙여 넣기", "연결 시험", "읽을 것", "끝"];
const testSteps = [["resolve", "주소 찾기"], ["tcp", "포트"], ["hostkey", "서버 확인"], ["auth", "로그인"], ["read", "로그 읽기"]] as const;
type ProbeProgress = { step: SshProbeStep["step"] | "save-log" | "save-metrics" | null; ms: number; retrying?: true };
const READ_WAIT_MS = 75_000;
class ReadTimeout extends Error {}
async function waitForRead<T>(start: () => Promise<T>, deadline: number): Promise<T> {
  const ms = deadline - Date.now();
  if (ms <= 0) throw new ReadTimeout();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([start(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ReadTimeout()), ms); })]);
  } finally { clearTimeout(timer); }
}
const probeRows = (running: string | null, progress: ProbeProgress | null): StepTestRow[] => {
  const at = testSteps.findIndex(([key]) => key === progress?.step);
  const hostWait = progress?.retrying ? "서버가 천천히 답해요. 조금 더 기다려요." : "서버가 보내는 값을 기다리는 중이에요.";
  return testSteps.map(([step, label], index) => ({
    step, label, state: step === (progress?.step ?? running) ? "run" : index < at ? "ok" : "wait",
    ms: step === progress?.step ? progress.ms : undefined,
    detail: step === "hostkey" && step === progress?.step ? hostWait
      : step === "read" && at < 4 ? "읽을 로그를 고르면 시험해요." : undefined,
  }));
};
const credentials = ["key", "password", "passphrase"] as const;
const authFields = { "key-file": "path", "key-content": "key", password: "password" } as const;
const examples = [
  ["ssh 명령", "ssh -i ~/.ssh/key.pem ec2-user@203.0.113.24"],
  ["~/.ssh/config", "Host shop-ops\n  HostName 203.0.113.24\n  User ec2-user\n  IdentityFile ~/.ssh/key.pem"],
  ["주소만", "203.0.113.24"],
] as const;
type Form = Record<string, string>;
type Finish = Pick<Source, "id" | "projectId" | "name" | "agentId" | "hostKey" | "lastReadAt" | "nextReadAt"> & {
  readResult?: ReadResult; metricsEnabled?: boolean; sample?: { cpu: number; memory: number; disk: number } | null;
};
const sourcePath = (id: string) => `/api/observe/sources/${enc(id)}`;
const href = (step: number, source?: string, project?: string) => {
  const q = new URLSearchParams({ step: String(step) });
  if (source) q.set("source", source);
  if (project) q.set("project", project);
  return "#/observe/new?" + q;
};
/**
 * 붙이던 서버에서 떠나는 길(링크 · 뒤로 · 주소 바꾸기)을 막고 ask 로 묻는다. 돌려준 함수로 청취기를 뗀다.
 * 뒤로로 온 항목은 그대로 두고 머무를 항목을 pushState 로 다시 쌓는다 - 다음 뒤로도 같은 창이 뜬다(#481).
 * 되돌린 뒤 따라오는 hashchange 는 주소가 그대로라 다른 청취기에 넘기지 않는다 - 방금 연 창이 useHashClose 로 닫히지 않게(#481).
 */
export function guardLeave(id: string | undefined, blocked: () => boolean, ask: (target: string) => void): () => void {
  const stay = window.location.hash;
  const internal = (target: string) => {
    const [path, qs] = target.split("?", 2);
    return path === "#/observe/new" && !new URLSearchParams(qs).has("kind")
      && (!id || !new URLSearchParams(qs).get("source") || new URLSearchParams(qs).get("source") === id);
  };
  const mustStay = (target: string) => blocked() && !internal(target);
  const linkClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#/"]') : null;
    if (!link || (link.target && link.target !== "_self") || !mustStay(link.hash)) return;
    event.preventDefault();
    ask(link.hash);
  };
  const changed = (event: Event) => {
    const target = window.location.hash || "#/";
    if (target === stay) {
      if (event.type === "hashchange") event.stopImmediatePropagation();
      return;
    }
    if (!mustStay(target)) return;
    history.pushState(history.state, "", stay);
    ask(target);
  };
  document.addEventListener("click", linkClick, true);
  window.addEventListener("popstate", changed, true);
  window.addEventListener("hashchange", changed, true);
  return () => {
    document.removeEventListener("click", linkClick, true);
    window.removeEventListener("popstate", changed, true);
    window.removeEventListener("hashchange", changed, true);
  };
}
function formFor(source: Source | undefined, projectId: string, agentId: string): Form {
  const c = source?.connection, t = c?.target, log = c?.log;
  return {
    projectId: source?.projectId ?? projectId, agentId: source?.agentId ?? agentId,
    name: source?.name ?? "", mode: t?.alias ? "alias" : "host", alias: t?.alias ?? "",
    host: t?.host ?? "", port: String(t?.port ?? 22), user: t?.user ?? "",
    auth: t?.auth?.kind ?? "key-file", path: t?.auth?.path ?? "", key: "", password: "", passphrase: "",
    sshPath: c?.sshPath ?? "", fingerprint: "", log: log?.kind ?? "journalctl",
    target: (log?.service === "orbit-setup" ? "" : log?.service) ?? log?.path ?? log?.container ?? "",
    lines: String(log?.lines ?? 100), sudo: c?.sudo ? "on" : "off", auto: source?.autoDiagnose ? "on" : "off",
    regex: "", service: source?.repoRoot ?? "",
  };
}

export function ObserveAddPage({ query }: { query: URLSearchParams }) {
  const session = useStore(sessionStore);
  const dir = useDir();
  const wanted = query.get("source");
  // Read the pending source only when entering or refreshing the page. In-page step changes keep the form mounted.
  const [resume] = useState(wanted);
  const q = useApi<{ sources: Source[] }>(session?.person.role === "owner" && resume ? "/api/observe/sources" : null);
  const vault = useApi<VaultStatus>(session?.person.role === "owner" ? "/api/vault/status" : null);
  const kind = query.get("kind");
  if (!session || !dir.ready) return <PageSkeleton />;
  if (session.person.role !== "owner") return <div className="space-y-7">
    <PageHeader title="서버 붙이기" crumbs={[{ label: "모니터링", href: "#/observe" }]} />
    <Notice>이 PC의 전체 owner가 서버를 붙일 수 있어요.</Notice>
  </div>;
  if (kind === "cloudwatch" || kind === "cli-template") return <ObserveCloudAdd key={kind} kind={kind}
    step={query.get("step") === "2" ? 2 : 1} vault={vault.data} />;
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (resume && !q.data) return <PageSkeleton />;
  const source = q.data?.sources.find(s => s.id === resume && s.connection.kind === "ssh");
  if (resume && !source) return <Notice>서버를 찾지 못했어요. <a href="#/observe" className="underline">모니터링에서 보기</a></Notice>;
  return <ObserveWizard query={query} initial={source} vault={vault.data} />;
}

function ObserveWizard({ query, initial, vault }: { query: URLSearchParams; initial?: Source; vault?: VaultStatus }) {
  const dir = useDir();
  const session = useStore(sessionStore);
  const projects = dir.projects.filter(p => !p.archived);
  const requested = query.get("project");
  const project = projects.find(p => p.id === requested)?.id ?? (projects.length === 1 ? projects[0]!.id : "");
  const [f, setF] = useState(() => formFor(initial, project, defaultMonitorAgent(dir.agents, project)));
  const [automaticAgent, setAutomaticAgent] = useState(() => !initial && !!f.agentId);
  const projectName = projects.find(p => p.id === f.projectId)?.name;
  const [metrics, setMetrics] = useState(() => initial?.metrics ?? defaultMetrics());
  const [source, setSource] = useState(initial);
  const [result, setResult] = useState<Finish | null>(() => initial && !initial.setupPending ? { ...initial, metricsEnabled: initial.metrics?.enabled } : null);
  const [rows, setRows] = useState<readonly SshProbeStep[]>([]);
  const [comparison, setComparison] = useState<"same" | "different" | null>(null);
  const [hostEvidence, setHostEvidence] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [recovery, setRecovery] = useState<{ field: string; reason: string } | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProbeProgress | null>(null);
  const [readMs, setReadMs] = useState(0);
  // problem: 연결 저장이 실패했을 때 서버가 그 소스에 남긴 못 읽은 이유(ORB-536-10, 예: 에러 정규식 시간 상한) - 없으면 기존 문구
  const [readFailure, setReadFailure] = useState<{ stage: "read" | "finish"; timedOut: boolean; metricsHostChanged?: string; savedRead?: ReadResult; missing?: string; problem?: string } | null>(null);
  const [earlierRead, setEarlierRead] = useState<{ sourceId: string; read: ReadResult } | null>(null);
  const [hostTimeouts, setHostTimeouts] = useState(0);
  const [notice, setNotice] = useState("");
  const [announcement, announce] = useState("");
  const [direct, setDirect] = useState(!!initial);
  const [exit, setExit] = useState<string | null>(null);
  const [exitProblem, setExitProblem] = useState("");
  const pending = useRef(false);
  const leaveAllowed = useRef(false);
  const savedTarget = useRef("");
  const testList = useRef<HTMLOListElement>(null);
  const editFocus = useRef<{ field: string; step: number } | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const exitFocus = useRef<HTMLElement | null>(null);
  const keepDraft = useRef<HTMLButtonElement>(null);
  /** 마지막 「연결 저장」 실패 뒤 다시 읽은 소스의 못 읽은 이유(ORB-536-10) - 원래 오류는 그대로 던지고 이유만 곁에 둔다. */
  const finishProblem = useRef<string | null>(null);
  const uid = useId();
  const fid = (key: string) => uid + "-" + key;
  const id = source?.id;
  const tested = (key: string) => rows.some(row => row.step === key && row.state === "ok");
  const stepParam = query.get("step");
  const step = result ? 4 : !id || stepParam === "1" ? 1 : stepParam === "3" && tested("auth") ? 3 : 2;
  const goStep = (next: number, sourceId = id) => go(href(next, sourceId, f.projectId));
  const focus = (key: string) => requestAnimationFrame(() => document.getElementById(fid(key))?.focus());
  const showErrors = (values: Record<string, string>, onStep: number) => {
    if (step !== onStep) goStep(onStep);
    setDirect(true);
    setErrors(values);
    const first = Object.keys(values)[0];
    if (first) focus(first);
  };
  const openExit = (target: string) => {
    exitFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setExitProblem("");
    setExit(target);
  };
  const goAway = (target: string) => { leaveAllowed.current = true; go(target); };
  const askToLeave = (target: string) => {
    if (pending.current) return;
    if (id && !result) openExit(target);
    else goAway(target);
  };

  useLayoutEffect(() => guardLeave(id, () => !leaveAllowed.current && !result && (!!id || pending.current),
    target => { if (!pending.current) openExit(target); }), [query, id, result]);

  useEffect(() => {
    if (step > 1) page.current?.querySelector("h2")?.focus();
  }, [step]);

  useLayoutEffect(() => {
    if (editFocus.current?.step !== step || !direct) return;
    const field = document.getElementById(fid(editFocus.current.field));
    if (field) {
      if (editFocus.current.field === "sudo") {
        const settings = field.closest("details");
        if (settings) settings.open = true;
      }
      editFocus.current = null;
      field.focus();
    }
  }, [step, direct, recovery]);

  const update = (fields: Form) => {
    setF(old => ({ ...old, ...fields, ...(!("fingerprint" in fields) &&
      ["host", "alias", "mode", "port"].some(key => key in fields && old[key] !== fields[key]) ? { fingerprint: "" } : {}) }));
    setErrors(old => Object.fromEntries(Object.entries(old).filter(([key]) =>
      !(key in fields) && !("log" in fields && ["target", "lines"].includes(key)))));
    setNotice("");
    setReadFailure(null);
    if (step === 1) {
      if (["host", "alias", "port", "mode", "sshPath"].some(key => key in fields)) setHostTimeouts(0);
      setRows([]);
      setComparison(null);
      setHostEvidence("");
    } else setRows(old => old.filter(row => row.step !== "read"));
  };
  const paste = useConnectPaste(f, fields => {
    if (Object.keys(fields).length) { update(fields); setDirect(true); }
  }, { host: "서버 주소", alias: "Host 별칭", user: "사용자 이름", port: "포트", path: "키 파일 경로", fingerprint: "서버 지문" }, { port: "22" });
  const change = (key: string, value: string) => { paste.edit(key); update({ [key]: value }); };
  const fieldError = (key: string) => errors[key] ?? (recovery?.field === key ? recovery.reason : undefined);
  const input = (key: string, label: string, placeholder: string, help: string, options: { type?: string; required?: boolean; secretKey?: boolean; keepHelpOnError?: boolean } = {}) => <ServerInput
    id={fid(key)} label={label} placeholder={placeholder} help={help} value={f[key] ?? ""}
    onChange={value => change(key, value)} error={fieldError(key)} {...options} />;
  const select = (key: string, label: string, options: readonly (readonly [string, string])[], help?: ReactNode, disabled?: boolean) => <ServerChoice
    id={fid(key)} label={label} value={f[key] ?? ""} options={options} help={help} disabled={disabled} error={fieldError(key)}
    onChange={value => {
      if (key === "projectId") {
        const agentId = defaultMonitorAgent(dir.agents, value);
        setAutomaticAgent(!!agentId);
        update({ projectId: value, agentId });
        update({ service: "" }); // 고른 서비스는 그 프로젝트의 저장소라 프로젝트를 바꾸면 비운다(ORB-476)
      } else {
        if (key === "agentId") setAutomaticAgent(false);
        change(key, value);
      }
    }} />;
  // 서비스(저장소) 고르기(ORB-476) - 3단계에서만 읽고, 저장소가 하나뿐이면 칸을 숨긴다(그 저장소로 본다).
  const services = useApi<ServiceList>(step === 3 && f.projectId ? `/api/projects/${enc(f.projectId)}/services` : null, f.projectId || undefined);
  const serviceRows = services.data?.services;
  const serviceRepos = serviceRows?.map(r => ({ rootCommit: r.root, name: r.repoName })) ?? [];
  const serviceShown = !!serviceRows && showServicePicker(serviceRepos.length, f.service);
  const agents = monitorCandidates(dir.agents, f.projectId!);
  const selectedAgent = agents.find(a => a.id === f.agentId);
  const missingSetup = observeNeed(projects, dir.agents, f.projectId!);
  const ready = useApi<{ ok: boolean }>(step === 3 && f.agentId ? `/api/observe/readiness/${enc(f.agentId)}` : null);
  const targetField = f.mode === "alias" ? "alias" : "host";
  const previousAuth = source?.connection.target?.auth;
  const sameAuth = f.mode !== "alias" && f.auth === previousAuth?.kind;
  const savedSecret = (field: keyof NonNullable<Source["secretPresent"]>) => sameAuth && source?.secretPresent?.[field] === true;
  const needsVault = f.mode !== "alias" && (f.auth === "key-content" || f.auth === "password" || !!f.passphrase);
  const vaultWhy = needsVault && !vault?.ok ? "이 PC의 시크릿 저장소를 쓸 수 없어요. 키 파일 경로나 ssh-agent를 써 주세요." : undefined;

  const handle = async (stage: string, task: () => Promise<void>, credentialsPending?: () => boolean) => {
    if (pending.current) return;
    pending.current = true;
    setRunning(stage);
    setNotice("");
    try { await task(); }
    catch (error) {
      let message = credentialsPending?.() ? "로그인에 쓸 값을 다시 넣어 주세요." : "";
      const detail = error instanceof ApiError ? error.detail as ({ field?: string; reason?: string } & Partial<Pick<ReadResult, "created" | "updated" | "issueIds">>) | undefined : undefined;
      const mapped = error instanceof ApiError ? fieldProblem(error.message) : null;
      if (detail?.field === "path" && error instanceof ApiError) showErrors({ path: error.message }, 1);
      else if (detail?.field === "name") showErrors({ name: "같은 이름의 서버가 있어요. 다른 이름을 써 주세요." }, 3);
      else if (mapped) showErrors({ [mapped.key]: mapped.text }, ["target", "lines"].includes(mapped.key) ? 3 : 1);
      else if (stage === "read" || stage === "finish") {
        const metricsHostChanged = detail?.reason === "metrics-host-changed" && error instanceof ApiError ? error.message : undefined;
        const { created = 0, updated = 0, issueIds } = detail ?? {};
        const savedRead = metricsHostChanged && created + updated > 0 ? { created, updated, issueIds, more: false } : undefined;
        if (id && savedRead) {
          setEarlierRead(previous => ({ sourceId: id, read: mergeSetupReadResults(previous?.sourceId === id ? previous.read : undefined, savedRead) }));
        }
        // 시험 뒤 대상이 사라져 저장이 막히면(#453 리뷰) 원인과 고칠 칸을 그대로 보인다.
        const missing = detail?.reason && ["service-not-found", "container-not-found", "log-file-not-found", "log-permission-denied"].includes(detail.reason) ? detail.reason : undefined;
        const problem = stage === "finish" ? finishProblem.current ?? undefined : undefined;
        setReadFailure({ stage, timedOut: error instanceof ReadTimeout || detail?.reason === "timeout", metricsHostChanged, savedRead, missing, problem });
      }
      else if (!message) message = "요청 결과를 확인하지 못했어요. 잠시 뒤 다시 시험해 주세요.";
      setNotice(message);
    } finally { pending.current = false; setRunning(null); announce(""); }
  };
  const pollProgress = (path: string, accepts: (step: NonNullable<ProbeProgress["step"]>) => boolean) => {
    let pendingPoll = false;
    let active = true;
    const timer = setInterval(async () => {
      if (pendingPoll) return;
      pendingPoll = true;
      try {
        const status = await get<ProbeProgress>(path);
        if (active && status?.step && accepts(status.step)) setProgress(status);
      } catch { /* The POST response remains the source of the final result. */ }
      finally { pendingPoll = false; }
    }, 650);
    return () => { active = false; clearInterval(timer); setProgress(null); };
  };
  const runReading = (stage: "read" | "finish", task: (deadline: number) => Promise<void>) => {
    void handle(stage, async () => {
      const started = Date.now();
      setReadMs(0);
      setReadFailure(null);
      const timer = setInterval(() => setReadMs(Date.now() - started), 500);
      try { await task(started + READ_WAIT_MS); }
      finally { clearInterval(timer); }
    });
  };
  const probe = async (sourceId: string, read: boolean, supplied = f.fingerprint ?? "",
    confirmed?: { fingerprint: string; compared: boolean }, deadline?: number) => {
    const path = sourcePath(sourceId) + "/probe";
    setErrors({});
    setRecovery(null);
    const stop = pollProgress(path, step => testSteps.some(([key]) => key === step));
    const send = () => post<{ steps: readonly SshProbeStep[] }>(path, probeRequest(read, supplied));
    let answer: { steps: readonly SshProbeStep[] };
    try { answer = await (deadline === undefined ? send() : waitForRead(send, deadline)); }
    finally { stop(); }
    setComparison(null);
    if (!read) setHostEvidence("");
    if (!Array.isArray(answer?.steps) || answer.steps.length !== testSteps.length ||
        answer.steps.some((row, i) => row?.step !== testSteps[i]?.[0] || !["ok", "blocked", "skipped", "unknown"].includes(row.state))) {
      setRows([]);
      throw new Error("Missing connection test results");
    }
    setRows(answer.steps);
    setHostTimeouts(n => answer.steps.some(row => row.step === "hostkey" && row.reason === "hostkey-timeout") ? n + 1 : 0);
    const checked = answer.steps.find(r => r.step === "hostkey" && r.state === "ok")?.hostKey;
    if (checked) setSource(old => old && { ...old, hostKey: { fingerprint: checked.fingerprint } });
    if (!read && checked) {
      if (supplied && checked.fingerprint === supplied) setHostEvidence("붙여 넣은 지문과 같아요.");
      else if (confirmed && checked.fingerprint === confirmed.fingerprint) {
        setHostEvidence(confirmed.compared ? "붙여 넣은 값과 같아요." : "처음 붙을 때 확인했어요.");
      }
    }
    if (!read && answer.steps.some(r => r.step === "auth" && r.state === "ok")) goStep(3, sourceId);
    else if (!read) requestAnimationFrame(() => testList.current?.focus());
  };
  const agentField = () => <>
    {select("agentId", "맡을 에이전트", [["", "고르세요"], ...agents.map(a => [a.id, a.name] as const)],
      !f.projectId ? "프로젝트를 먼저 골라 주세요."
        : automaticAgent && selectedAgent ? `${selectedAgent.name}${josa(selectedAgent.name, "이", "가")} 맡아요(자동으로 골랐어요).`
        : agents.length ? "새 에러 이슈는 이 에이전트가 담당해요."
        : "이 프로젝트에 담당 에이전트가 없어요.", !f.projectId)}
    {!!f.projectId && <ObserveAgentHelp />}
  </>;
  const setupFields = () => <>
    {projects.length > 0 && select("projectId", "프로젝트", [["", "고르세요"], ...projects.map(p => [p.id, p.name] as const)],
      "이 프로젝트에서 서버와 로그를 함께 봐요.", !!id)}
    {projects.length > 0 && agentField()}
    {missingSetup && <NeedBox need={missingSetup} before={() => {}} />}
  </>;

  const start = () => {
    const missing: Record<string, string> = {};
    const host = f[targetField]!.trim();
    if (!host) missing[targetField] = f.mode === "alias" ? "Host 별칭을 넣어 주세요." : "서버 주소를 넣어 주세요.";
    else if (f.mode !== "alias" && host.includes("@")) missing.host = "사용자 이름은 아래 칸에 따로 넣어 주세요.";
    if (f.mode !== "alias") {
      if (!f.user!.trim()) missing.user = "사용자 이름이 비어 있어요. AWS 라면 보통 ec2-user 또는 ubuntu예요.";
      else if (f.auth === "password" && f.user!.trim() === f.password) {
        setF(old => ({ ...old, user: "", password: "" }));
        missing.user = "사용자 이름과 SSH 비밀번호가 같아요. 서버의 사용자 이름을 적어 주세요.";
      }
      if (!/^\d+$/.test(f.port!) || Number(f.port) < 1 || Number(f.port) > 65535) missing.port = "1~65535 사이 숫자를 넣어 주세요.";
      const field = authFields[f.auth as keyof typeof authFields];
      if (field && !f[field]!.trim() && (field === "path" || !savedSecret(field))) missing[field] =
        field === "path" ? "키 파일 경로를 넣어 주세요." : "로그인에 쓸 값을 넣어 주세요.";
    }
    if (!f.projectId) missing.projectId = "프로젝트를 골라 주세요.";
    if (!agents.some(a => a.id === f.agentId)) missing.agentId = "맡을 에이전트를 골라 주세요.";
    if (Object.keys(missing).length) { showErrors(missing, 1); return; }
    setRecovery(null);
    const secrets = f.mode === "alias" ? [] : credentials.filter(key => !!f[key] &&
      (key === "key" ? f.auth === "key-content" : key === "password" ? f.auth === "password" : ["key-file", "key-content"].includes(f.auth!)))
      .map(key => [key, f[key]!] as const);
    let stored = 0;
    void handle("resolve", async () => {
      setF(old => ({ ...old, key: "", password: "", passphrase: "" }));
      const hasPassphrase = !!f.passphrase || sameAuth && !!previousAuth?.passphrase;
      const auth = f.auth === "key-file" ? { kind: f.auth, path: f.path!.trim(), passphrase: hasPassphrase }
        : f.auth === "key-content" ? { kind: f.auth, passphrase: hasPassphrase } : { kind: f.auth };
      const target = f.mode === "alias" ? { alias: host } : { host, port: Number(f.port), user: f.user!.trim(), auth };
      const connection = { kind: "ssh", target, sshPath: f.sshPath!.trim() };
      const signature = JSON.stringify(connection);
      let saved = source;
      if (!saved) {
        saved = await post<Source>("/api/observe/sources", {
          name: host.slice(0, 80), projectId: f.projectId, agentId: f.agentId, setupPending: true,
          connection: { ...connection, log: { kind: "journalctl", service: "orbit-setup", since: new Date().toISOString() } },
        });
        setSource(saved);
        setF(old => ({ ...old, name: saved!.name }));
        history.replaceState(history.state, "", href(1, saved.id, saved.projectId));
        bumpChange();
      } else if (savedTarget.current !== signature) {
        const changed = await api<Source>("PATCH", sourcePath(saved.id), { target, sshPath: connection.sshPath });
        setSource(old => old && { ...old, connection: changed.connection, hostKey: changed.hostKey, pendingHost: changed.pendingHost });
      }
      savedTarget.current = signature;
      for (const [key, value] of secrets) {
        await api("PUT", sourcePath(saved.id) + "/secret", { field: key, value });
        stored++;
        setSource(old => old && { ...old, secretPresent: { ...old.secretPresent, [key]: true } });
      }
      goStep(2, saved.id);
      await probe(saved.id, false);
    }, () => stored < secrets.length);
  };

  const edit = (field: string, editStep: number, reason: string) => {
    editFocus.current = { step: editStep, field };
    setRecovery({ field, reason });
    if (step !== editStep) goStep(editStep);
    setDirect(true);
    focus(field);
  };
  const rerun = () => { if (id) void handle("resolve", () => probe(id, step === 3)); };
  // 입장 막힘(예산 · 모두 멈춤 등)은 단계 줄이 아니라 시험 위에 한 번 - 주소를 못 찾은 것처럼 읽히지 않게(MD8 10)
  const keyFile = f.mode !== "alias" && f.auth === "key-file" && f.path!.trim()
    ? { platform: session?.platform, path: f.path!.trim() } : undefined;
  const serverTest = serverTestRows(rows, f.mode === "alias" ? undefined : Number(f.port), keyFile);
  const admissionHeld = running || progress ? null : serverTest.held;
  const heldNotice = admissionHeld && <Notice tone="warn">
    <p>{admissionHeld.text} {admissionHeld.next}</p>
    <div className="mt-2 flex flex-wrap gap-2">
      {admissionHeld.link && <Button asChild size="sm" variant="outline"><a href={admissionHeld.link.href} target="_blank" rel="noopener">{admissionHeld.link.text}</a></Button>}
      <Button size="sm" variant="outline" onClick={rerun} disabled={!!running}>다시 시험</Button>
    </div>
  </Notice>;
  const renderRows = (): StepTestRow[] => {
    if (!rows.length || running === "resolve" || progress) return probeRows(running, progress);
    return serverTest.rows.map(row => {
      const key = row.step;
      if (row.state === "need" && row.hostKey) {
        const { algorithm, fingerprint } = row.hostKey;
        const mismatch = comparison === "different";
        return {
          step: key, label: row.label, subtitle: mismatch ? undefined : row.text, state: mismatch ? "fail" : "ask",
          detail: mismatch ? "서버가 보낸 값이 붙여 넣은 값과 달라요." : row.next,
          next: <div className="space-y-1">
            {mismatch && <p>주소가 맞는지, 값을 어느 인스턴스에서 받았는지 확인해 주세요.</p>}
            <p className="font-mono text-xs">{algorithm} · {fingerprintPreview(fingerprint)}</p>
            <FingerprintMatch key={fingerprint} algorithm={algorithm} fingerprint={fingerprint} onCompared={setComparison} />
            {mismatch && <Button variant="outline" size="sm" onClick={() => edit(targetField, 1, "서버가 보낸 값이 붙여 넣은 값과 달라요.")}>주소 고치기</Button>}
          </div>,
          action: !mismatch ? <Button size="sm" disabled={!!running || !id} onClick={() => {
            if (!id || pending.current) return;
            testList.current?.focus();
            void handle("auth", async () => {
              await post(sourcePath(id) + "/confirm-host", { fingerprint });
              announce("서버를 확인했어요. 로그인을 시험해요.");
              await probe(id, false, "", { fingerprint, compared: comparison === "same" });
            });
          }}>맞아요, 계속</Button> : undefined,
        };
      }
      const editKey = key === "read" ? (row.reason === "log-permission-denied" ? "sudo" : "target") : key === "tcp" && f.mode !== "alias" ? "port"
        : key === "auth" && f.mode !== "alias" ? (row.reason.startsWith("key-") ? "path" : "user") : targetField;
      const retry = row.action === "다시 시험";
      return {
        step: key, label: row.label, state: running === key ? "run" : row.state === "need" ? "unknown" : row.state,
        ms: row.ms, detail: key === "hostkey" && row.state === "ok" && hostEvidence ? `ED25519 · ${hostEvidence}` : row.text,
        next: row.next,
        controls: row.reason === "host-changed" ? <div className="space-y-2">
          <Notice tone="warn">서버가 보낸 지문이 확인된 지문과 달라요. 서버 관리자에게 맞는 지문인지 확인해 주세요.</Notice>
          {source?.hostKey && <p className="font-mono text-xs">확인된 지문: {fingerprintPreview(source.hostKey.fingerprint)}</p>}
          {row.hostKey && <p className="font-mono text-xs">받은 지문: {fingerprintPreview(row.hostKey.fingerprint)}</p>}
          <details className="space-y-1">
            <summary className="min-h-6 cursor-pointer text-primary">더 확실히 확인하기</summary>
            {source?.hostKey && <p className="font-mono text-xs [overflow-wrap:anywhere]">확인된 지문: {source.hostKey.fingerprint}</p>}
            {row.hostKey && <p className="font-mono text-xs [overflow-wrap:anywhere]">받은 지문: {row.hostKey.fingerprint}</p>}
          </details>
          <Button variant="outline" size="sm" onClick={() => edit(targetField, 1, row.text)}>주소 고치기</Button>
        </div> : (row.state === "fail" || row.state === "unknown") && <div className="flex flex-wrap gap-2">
          {row.command && <KeyCommand command={row.command} />}
          {row.link &&<Button asChild size="sm" variant="outline"><a href={row.link.href} target="_blank" rel="noopener">{row.link.text}</a></Button>}
          {!retry && row.action && <Button size="sm" variant="outline" onClick={() => edit(editKey, key === "read" ? 3 : 1, row.text)} disabled={!!running}>{row.action}</Button>}
          {key !== "read" && <Button size="sm" variant="outline" onClick={rerun} disabled={!!running}>다시 시험</Button>}
          {row.reason === "hostkey-timeout" && hostTimeouts > 2 && <>
            <Button size="sm" variant="outline" disabled={!!running} onClick={() => edit("sshPath", 1, row.text)}>SSH 실행 파일 정하기</Button>
            <p className="basis-full">계속 시간이 다 되면 ssh-keyscan이 같이 든 다른 OpenSSH의 ssh 실행 파일을 골라 주세요.</p>
          </>}
        </div>,
      };
    });
  };
  const read = () => {
    if (!id) return;
    const invalid: Record<string, string> = {};
    if (!f.name!.trim()) invalid.name = "이름을 넣어 주세요.";
    if (!agents.some(a => a.id === f.agentId)) invalid.agentId = "맡을 에이전트를 골라 주세요.";
    if (!f.target!.trim() || (f.log === "tail" && !f.target!.startsWith("/"))) invalid.target = f.log === "tail"
      ? "서버 안의 절대 경로를 넣어 주세요. / 로 시작해요." : "읽을 대상을 넣어 주세요.";
    if (f.log === "tail" && (!/^\d+$/.test(f.lines!) || Number(f.lines) < 1 || Number(f.lines) > 1000)) invalid.lines = "1~1000 사이 숫자를 넣어 주세요.";
    Object.assign(invalid, metricWizardErrors(metrics));
    if (f.regex!.length > 256) invalid.regex = "정규식을 256자 이내로 써 주세요.";
    try { new RegExp(f.regex!); } catch { invalid.regex = "정규식을 읽지 못했어요. 괄호와 | 위치를 확인해 주세요."; }
    if (Object.keys(invalid).length) { showErrors(invalid, 3); return; }
    setRecovery(null);
    runReading("read", async deadline => {
      const since = new Date(Date.now() - 300_000).toISOString();
      const log = f.log === "tail" ? { kind: f.log, path: f.target!.trim(), lines: Number(f.lines) }
        : f.log === "journalctl" ? { kind: f.log, service: f.target!.trim(), since } : { kind: f.log, container: f.target!.trim(), since };
      // 서비스는 첫 읽기 전에 저장한다 - 첫 읽기가 만든 사고 이슈에도 그 저장소가 붙게(ORB-476). 칸을 보였을 때만 보낸다.
      if (serviceShown && (f.service || "") !== (source?.repoRoot ?? "")) {
        const saved = await waitForRead(() => api<{ repoRoot?: string }>("PUT", sourcePath(id) + "/service", { repoRoot: f.service || null }), deadline);
        setSource(old => old && { ...old, repoRoot: saved.repoRoot });
      }
      await waitForRead(() => api("PATCH", sourcePath(id), {
        log, sudo: f.sudo === "on", metrics,
        setup: { name: f.name!.trim(), agentId: f.agentId, autoDiagnose: f.auto === "on", ...(f.regex ? { errorPattern: f.regex } : {}) },
      }), deadline);
      await probe(id, true, "", undefined, deadline);
    });
  };

  const pasteHelp = "ssh 명령 한 줄, ~/.ssh/config의 Host 묶음, 서버 주소 중 하나면 돼요. 개인 키 내용은 붙이지 마세요.";
  const showPaste = (text: string) => paste.insert("paste", text, value => pastedServer(value, f.auth === "key-file"));
  const finish = async (sourceId: string, deadline: number) => {
    let finished: Finish;
    finishProblem.current = null;
    const stop = pollProgress(sourcePath(sourceId) + "/probe", step => step === "save-log" || step === "save-metrics");
    try {
      finished = await waitForRead(() => post<Finish>(sourcePath(sourceId) + "/finish-setup"), deadline);
      if (finished?.id !== sourceId || !finished.hostKey || !finished.lastReadAt) throw new Error("Missing first read results");
    }
    catch (error) {
      const detail = error instanceof ApiError ? error.detail as { field?: string; reason?: string } | undefined : undefined;
      if (error instanceof ReadTimeout || detail?.reason === "timeout" || detail?.reason === "metrics-host-changed" || detail?.field === "name") throw error;
      const latest = await waitForRead(() => get<{ sources: Source[] }>(`/api/observe/sources?projectId=${enc(f.projectId!)}`), deadline).catch(() => null);
      const complete = latest?.sources.find(s => s.id === sourceId && !s.setupPending && s.hostKey && s.lastReadAt);
      if (!complete) {
        // 서버가 이 소스에 남긴 못 읽은 이유가 있으면 고정 문구 대신 그 이유를 보인다(ORB-536-10) - 판정·오류는 서버 그대로
        const failed = latest?.sources.find(s => s.id === sourceId);
        // stopped 는 서버가 모두 멈춤(ESTOP)에서만 남긴다 - 지금도 멈춤일 때만 그 이유를 쓴다(풀린 뒤의 옛 이유를 지금 원인으로 보이지 않는다)
        finishProblem.current = (failed?.status === "unreadable" || (failed?.status === "stopped" && failed.readPaused === true)) && failed.problem ? failed.problem : null;
        throw error;
      }
      finished = { ...complete, metricsEnabled: complete.metrics?.enabled };
    } finally { stop(); }
    setResult(finished);
    leaveAllowed.current = true;
    goStep(4);
    bumpChange();
  };
  const issuesHref = workListHref({ projectId: result?.projectId ?? f.projectId, monitoring: true, sourceId: result?.id ?? id });
  const earlier = earlierRead && earlierRead.sourceId === result?.id ? earlierRead.read : undefined;
  const completionRead = result?.readResult ? mergeSetupReadResults(earlier, result.readResult) : earlier;
  const readingText = (readResult: ReadResult) => readResultText({ status: "ok", problem: null, readResult }, issuesHref, go).text;
  const summary: ConnectedRow[] = result ? [
    { label: "서버 확인", state: result.hostKey ? "ok" : "unknown", detail: result.hostKey ? "확인한 서버예요." : "확인 결과를 읽지 못했어요." },
    { label: "첫 읽기", state: result.lastReadAt ? "ok" : "unknown", detail: completionRead
      ? <>{readingText(completionRead)}{earlier && <> <a href={readIssueHref(completionRead, issuesHref)} className="underline">이슈 보기</a></>}</>
      : result.lastReadAt ? <When iso={result.lastReadAt} /> : "읽기 결과를 확인하지 못했어요." },
    { label: "서버 수치", state: result.sample ? "ok" : "unknown", detail: result.sample
      ? `CPU ${result.sample.cpu}% · 메모리 ${result.sample.memory}% · 디스크 ${result.sample.disk}%`
      : result.metricsEnabled === false ? "수치 감시를 껐어요." : "수치를 확인하지 못했어요." },
    { label: "다음 읽기", state: result.nextReadAt ? "wait" : "unknown", detail: result.nextReadAt ? <When iso={result.nextReadAt} /> : "다음 읽기 시각을 확인하지 못했어요." },
  ] : [];
  const testRows = renderRows();
  const reading = running === "read" || running === "finish";
  const failedRead = testRows.find(row => row.step === "read" && (row.state === "fail" || row.state === "unknown"));
  const readyToSave = tested("read") && !readFailure;
  const metricsHostChanged = readFailure?.metricsHostChanged;
  const hostChanged = metricsHostChanged ? sshFailureCopy("host-changed") : undefined;
  const savedRead = readFailure?.savedRead;
  const savedReadText = savedRead ? readingText(savedRead) : undefined;
  const missingCopy = readFailure?.missing ? sshFailureCopy(readFailure.missing) : undefined;
  // 서버 이유는 코드 접두를 떼어 문장으로, 코드 원값은 작은 표지로(ui-copy) - 끝의 ' → 못 읽음' 은 이 줄의 실패 표지가 이미 말한다
  const problemView = readFailure?.problem ? sourceProblem(readFailure.problem, f.projectId) : undefined;
  const problemText = problemView && ((t: string) => (/[.?!]$/.test(t) ? t : `${t}.`))(problemView.text.replace(/\s*→\s*못 읽음$/, ""));
  const readRow: StepTestRow = reading ? { step: "read", label: "로그 읽기", state: "run", ms: readMs,
    detail: progress?.step === "save-metrics" ? "CPU·메모리·디스크 수치를 기다리고 있어요."
      : running === "finish" ? "저장할 첫 로그를 읽고 있어요."
      : progress?.step === "read" ? "서버가 로그를 보내기를 기다리고 있어요."
      : progress ? "로그를 읽기 전에 서버 연결을 확인하고 있어요." : "읽을 로그 설정을 확인하고 있어요.",
  } : readFailure ? { step: "read", label: metricsHostChanged ? "서버 수치" : "로그 읽기", state: "fail", ms: readMs,
    detail: metricsHostChanged ?? missingCopy?.text ?? (readFailure.timedOut ? "시간 안에 읽기를 마치지 못했어요."
      : problemView ? <>{problemText} <CodeHint code={problemView.code} /></> : "서버에서 읽기 결과를 받지 못했어요."),
    next: hostChanged ? <>{hostChanged.text} {hostChanged.next}</> : missingCopy?.next,
    controls: savedRead ? <p>{savedReadText} <a href={readIssueHref(savedRead, issuesHref)} target="_blank" rel="noopener" className="underline">이슈 보기</a></p>
      : missingCopy?.action && <Button size="sm" variant="outline" onClick={() => edit(readFailure.missing === "log-permission-denied" ? "sudo" : "target", 3, missingCopy.text)} disabled={!!running}>{missingCopy.action}</Button>,
  } : testRows.find(row => row.step === "read" && row.state !== "skip") ?? {
    step: "read", state: "wait", label: "로그 읽기", detail: "읽어 보기를 누르면 저장하기 전에 한 번 읽어요.",
  };
  return <div className="space-y-7" ref={page}>
    <PageHeader title="SSH 서버 붙이기" crumbs={[{ label: "모니터링", href: "#/observe" }]} />
    {step === 1 && !id && <ObserveConnectionKind current="ssh" disabled={!!running} />}
    <ConnectWizard steps={steps} step={step}
      title={step === 1 ? "어떤 서버를 붙일까요?" : step === 2 ? "연결을 하나씩 시험하고 있어요" : step === 3 ? "무엇을 읽을까요?" : undefined}
      description={step === 1 ? "접속할 때 쓰는 것을 붙여 넣으면 칸을 채워 드려요. 직접 써도 돼요."
        : step === 2 ? "이 PC에서 서버에 연결해요. 막히면 그 자리에서 다음에 할 일을 알려 드려요."
          : step === 3 ? "에러가 남는 로그를 골라 주세요. 같은 에러는 이슈 하나로 묶어요." : undefined}
      back={step === 4 ? undefined : { label: step === 1 ? "나중에 하기" : "이전", disabled: !!running,
        onClick: () => step === 1 ? askToLeave("#/observe") : goStep(step - 1) }}
      next={step === 1 ? { label: "연결 시험하기", reason: running ? "서버를 준비하고 있어요." : vaultWhy ??
        (!projects.length ? "프로젝트를 먼저 만들면 서버를 붙일 수 있어요." : undefined), onClick: start }
        : step === 2 ? { label: "읽을 것 고르기", reason: !tested("auth") || running ? "로그인까지 되면 다음으로 가요." : undefined,
          onClick: () => goStep(3) }
          : step === 3 ? { label: readyToSave ? "연결 저장" : metricsHostChanged ? "서버 다시 확인" : readFailure || failedRead ? "다시 읽기" : "읽어 보기",
            reason: running === "finish" ? "첫 읽기를 끝내면 연결이 저장돼요." : running ? "읽기 시험이 끝나면 연결을 저장할 수 있어요." : undefined,
            onClick: () => {
              if (id && metricsHostChanged) {
                setRows([]);
                setReadFailure(null);
                goStep(2);
                void handle("resolve", () => probe(id, false, ""));
              } else if (id && (readyToSave || readFailure?.stage === "finish")) runReading("finish", deadline => finish(id, deadline));
              else read();
            } } : undefined}>
      {step === 1 && <fieldset className="grid min-w-0 gap-5" disabled={!!running} aria-label="서버 연결 정보">
        <Field label="가지고 있는 것을 붙여 넣어 주세요 (선택)" htmlFor={fid("paste")} help={pasteHelp}>
          <Textarea {...fieldAria(fid("paste"), { help: pasteHelp })} className="min-h-24 w-full font-mono text-[13px]"
            placeholder={examples[0][1]} value="" rows={4} spellCheck={false} autoComplete="off"
            onPaste={event => { event.preventDefault(); showPaste(event.clipboardData.getData("text/plain")); }}
            onChange={event => { if (event.currentTarget.value.length > 1) showPaste(event.currentTarget.value); }} />
          <ConnectPastePreview field="paste" paste={paste} />
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            예시 넣어 보기
            {examples.map(([label, text]) => <Button key={label} type="button" size="xs" variant="outline" onClick={() => showPaste(text)}>{label}</Button>)}
          </div>
        </Field>
        {!direct && <div><Button variant="outline" onClick={() => { setDirect(true); focus(targetField); }}>칸에 직접 쓸게요</Button></div>}
        {direct && <>
          {select("mode", "연결 방식", [["host", "주소와 사용자로 접속"], ["alias", "SSH 설정의 Host 별칭"]], "이 PC의 SSH 설정을 쓰려면 Host 별칭을 골라요.")}
          {f.mode === "alias" ? input("alias", "Host 별칭", "shop-ops", "이 PC의 SSH 설정에 있는 주소, 계정, 키를 써요.", { required: true }) :
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem] gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_6rem]">
              <div className="col-span-2 min-w-0 sm:col-span-1">{input("host", "서버 주소", "203.0.113.24", "이 PC에서 닿는 주소예요.", { required: true })}</div>
              {input("user", "사용자 이름", "ec2-user", "서버에 로그인할 계정이에요.", { required: true })}
              {input("port", "포트", "22", "보통 22예요.", { required: true, type: "number" })}
            </div>}
          {f.mode !== "alias" && <>
            {select("auth", "로그인 방법", [["key-file", "키 파일 경로"], ["agent", "ssh-agent"], ["key-content", "시크릿 저장소에 개인 키 저장"], ["password", "시크릿 저장소에 비밀번호 저장"]],
              "키 내용과 비밀번호는 시크릿 저장소에만 저장해요.")}
            {f.auth === "key-file" && input("path", "키 파일 경로", "~/.ssh/shop-ops.pem", "~/.ssh/나 .pem 파일을 내려받은 폴더에서 개인 키를 찾아요.", { required: true, keepHelpOnError: true })}
            {f.auth === "key-content" && input("key", "개인 키 내용", "", "시크릿 저장소에만 저장해요.", { required: !savedSecret("key"), secretKey: true })}
            {f.auth === "password" && input("password", "SSH 비밀번호", "", "시크릿 저장소에만 저장해요.", { required: !savedSecret("password"), type: "password" })}
            {["key-file", "key-content"].includes(f.auth!) && <details className="space-y-2" open={!!errors.passphrase || undefined}>
              <summary className="cursor-pointer text-sm">키 암호 (선택)</summary>
              {input("passphrase", "키 암호", "", "개인 키 파일을 여는 암호예요. 키에 암호가 있을 때만 넣어요.", { type: "password" })}
            </details>}
          </>}
          <details className="space-y-2" open={!!fieldError("sshPath") || undefined}>
            <summary className="cursor-pointer text-sm">SSH 실행 파일 정하기</summary>
            {input("sshPath", "SSH 실행 파일", sshPathExample(session?.platform), "비우면 이 PC의 PATH에서 ssh와 ssh-keyscan(서버 지문 받기)을 찾아요.")}
          </details>
        </>}
        {setupFields()}
      </fieldset>}
      {step === 2 && <>
        {heldNotice}
        <StepTest rows={testRows} listRef={testList} announcement={announcement || (running ? "연결을 시험하고 있어요." : rows.length ? testRows.find(r => ["ask", "fail", "unknown"].includes(r.state))?.label : "")} />
        {!rows.length && !running && id && <div><Button onClick={rerun}>연결 시험하기</Button></div>}
        <div><Button variant="ghost" disabled={!!running} onClick={() => askToLeave("#/observe")}>나중에 하기</Button></div>
      </>}
      {step === 3 && <fieldset className="grid min-w-0 gap-5" disabled={!!running} aria-label="읽을 로그 설정">
        <details className="space-y-2">
          <summary className="cursor-pointer text-sm">연결 시험 결과</summary>
          <StepTest rows={testRows.filter(row => row.step !== "read")} />
        </details>
        {input("name", "이름", "주문 API 운영 서버", "목록과 알림에 이 이름으로 보여요.", { required: true })}
        {agentField()}
        {serviceShown && select("service", "서비스(저장소)", serviceOptions(serviceRepos, serviceRows, f.service),
          SERVICE_ROUTE_HELP)}
        {services.error && !serviceRows && <p className="text-xs text-warn">서비스 목록을 읽지 못했어요. 연결을 마친 뒤 모니터링 화면의 설정에서 고를 수 있어요.</p>}
        {select("log", "로그 읽기", [["journalctl", "journalctl (서비스 로그)"], ["tail", "tail (로그 파일 끝 읽기)"], ["docker-logs", "docker logs (컨테이너 로그)"]],
          "에러가 남는 로그의 종류를 골라요.")}
        {input("target", f.log === "tail" ? "서버 파일 절대 경로" : f.log === "journalctl" ? "서비스 이름" : "컨테이너 이름",
          f.log === "tail" ? "/var/log/shop/app.log" : "shop-api",
          f.log === "tail" ? "서버 안의 절대 경로예요. / 로 시작해요." : f.log === "journalctl" ? "systemctl list-units --type=service에서 서비스 이름을 찾아요." : "docker ps의 NAMES 칸에서 찾아요.", { required: true })}
        {f.log === "tail" && input("lines", "읽을 줄 수 (1~1000)", "100", "처음에는 마지막 100줄이면 충분해요.", { type: "number", required: true })}
        <LogCommandHint log={f.log!} target={f.target!} lines={f.lines!} />
        <details className="space-y-3" open={(!!errors.regex || Object.keys(metricWizardErrors(metrics)).some(key => !!errors[key])) || undefined}>
          <summary className="cursor-pointer text-sm font-medium">더 정하기</summary>
          <Why why={projectName && `프로젝트는 ${projectName}${josa(projectName, "이에요", "예요")}.`} />
          <MetricFields value={metrics} wizardIds={fid} onChange={value => { setMetrics(value); setReadFailure(null); setRows(old => old.filter(row => row.step !== "read")); }} />
          {select("sudo", "sudo로 읽기", [["off", "끔 (기본)"], ["on", "켬 (NOPASSWD만)"]], "계정이 로그를 읽지 못할 때 켜요. 서버가 비밀번호 없는 sudo -n을 허용해야 해요.")}
          {input("regex", "더 잡을 에러 패턴(정규식)", "PaymentTimeout|card declined", "기본 규칙에 더해요. 최대 256자예요.")}
          {select("auto", "진단 시작", [["off", "이슈 화면에서 진단 버튼을 누를 때"], ["on", "무인 실행 조건이 있으면 새 에러를 볼 때 자동 진단"]],
            <>진단하면 가린 로그 일부가 모델(Claude Code·Codex 등)을 거쳐 그 모델 제공자에게 가요.
              {f.auto === "on" && ready.data?.ok !== true && <> 무인 실행 조건을 확인해 주세요.
                {" "}<a href={`#/projects/${enc(f.projectId!)}`} className="underline">프로젝트 실행 환경과 무인 실행 설정</a>
              </>}
            </>)}
        </details>
        {heldNotice}
        <StepTest rows={[readRow]} listRef={testList}
          announcement={reading ? "읽는 중이에요." : metricsHostChanged
            ? [metricsHostChanged, savedReadText].filter(Boolean).join(" ")
            : readRow.state === "fail" ? "읽지 못했어요." : readRow.state === "ok" ? "읽기 시험을 마쳤어요." : ""} />
      </fieldset>}
      {result && <Connected title={`${result.name} 연결을 마쳤어요`} avatar={<AgentChip id={result.agentId} size={48} wrapName />}
        description="맡은 에이전트가 로그를 읽고 같은 에러를 이슈 하나로 묶어요." rows={summary}
        actions={<>
          <Button asChild><a href="#/observe">모니터링에서 보기</a></Button>
          <Button asChild variant="outline"><a href={`#/exec/new?kind=ssh&project=${enc(result.projectId)}&source=${enc(result.id)}`}>이 서버를 실행 환경으로도 쓰기</a></Button>
        </>} />}
      {notice && <p role="alert" className="text-sm text-bad">{notice}</p>}
    </ConnectWizard>
    {exit && <AlertDialog open onOpenChange={v => { if (!v && !pending.current) setExit(null); }}>
      <AlertDialogContent onOpenAutoFocus={event => { event.preventDefault(); keepDraft.current?.focus(); }}
        onCloseAutoFocus={event => { event.preventDefault(); exitFocus.current?.focus(); }}>
        <AlertDialogHeader>
          <AlertDialogTitle>붙이던 서버를 남겨 둘까요?</AlertDialogTitle>
          <AlertDialogDescription>남겨 두면 모니터링 목록에서 이어서 붙일 수 있어요.</AlertDialogDescription>
        </AlertDialogHeader>
        {exitProblem && <p role="alert" className="text-sm text-bad">{exitProblem}</p>}
        <AlertDialogFooter className="flex-col">
          <Button ref={keepDraft} disabled={!!running} onClick={() => goAway(exit)}>남겨 두기</Button>
          <AlertDialogCancel disabled={!!running}>계속 붙이기</AlertDialogCancel>
          <Button variant="destructive" disabled={!!running} onClick={() => {
            if (!id || pending.current) return;
            pending.current = true;
            setRunning("delete");
            void del(sourcePath(id)).then(() => { bumpChange(); goAway(exit); }, () => {
              setExitProblem("서버를 지웠는지 확인하지 못했어요. 목록에서 다시 확인해 주세요.");
            }).finally(() => { pending.current = false; setRunning(null); });
          }}>지우기</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </div>;
}
