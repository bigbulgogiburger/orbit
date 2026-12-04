import { useEffect, useId, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import { ArtifactHelp, CheckList, JenkinsGuide } from "@/components/deploy";
import { Connected } from "@/components/connected";
import { ConnectWizard } from "@/components/connect-wizard";
import { ConnectPastePreview, useConnectPaste } from "@/components/connect-paste";
import { Field, ErrorState, Notice, PageHeader, fieldAria } from "@/components/common";
import { Mascot } from "@/components/mascot";
import { ParamTable, tableRules, type RuleDrafts } from "@/components/param-table";
import { StepTest } from "@/components/step-test";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useApi, type ApiState } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { ApiError, api, enc, post } from "@/lib/api";
import { jenkinsPaste } from "@/lib/connect-paste-fields";
import { APP_CHECK_SKIPPED, ARTIFACT_HINT, TOKEN_HOW, checksOf, deployFormHref, deploySettingsHref, type DeployTargetList } from "@/lib/deploy-guide";
import { PARAM_RULES_EXAMPLE, PARAM_RULES_HELP } from "@/lib/deploy-rules-help";
import { deployErrorText } from "@/lib/deploy-text";
import { afterChoices, showAfterField, showRepoField } from "@/lib/deploy-text";
import { DEPLOY_OWNER_REASON, deployWizardHref, draftCredentialsStillMatch, jenkinsProof, jenkinsRows, jenkinsTokenLink, readWizardRules, trimJenkinsCredential } from "@/lib/deploy-wizard";
import { jobPathWhy } from "@/lib/form-why";
import { hasJenkinsCredentials, parseJenkinsUrl } from "@/lib/paste-connect";
import { bumpChange } from "@/lib/store";
import type { DeployTarget } from "@/lib/types";
import type { JenkinsVerification, JenkinsVerifyStep, JobCheck, Target } from "../../../src/deploy/types.ts";

const STEPS = ["주소 붙여 넣기", "로그인 정보", "보낼 값", "끝"];
const EXAMPLE_JOB = "https://ci.example.com/job/shop/job/api-deploy/";
const TARGETS = "/api/deploy/targets";
const CHANGED = "대상이나 Jenkins 설정이 바뀌었어요. 정보를 확인한 뒤 다시 시험해 주세요.";
const UNCERTAIN = "요청 결과를 받지 못했어요. 배포 대상 목록에서 저장된 상태를 확인하고 이어서 붙여 주세요.";

function parsePaste(text: string) {
  const plan = jenkinsPaste(text);
  if (!plan) return { fields: {}, notes: ["주소 모양이 아니에요. Jenkins 에서 job 을 열고 주소창을 복사해 주세요."] };
  const notes = [...plan.notes];
  if (plan.fields.endpoint) {
    if (/\/build\/?(?:[?#]|$)/.test(text.trim())) notes.push("주소 끝의 /build 는 뺐어요.");
    if (/[?#]/.test(text)) notes.push("주소 뒤의 검색 조건과 이동 위치는 뺐어요.");
  }
  return { ...plan, notes };
}

function wizardError(error: unknown, fallback: string) {
  if (!(error instanceof ApiError)) return UNCERTAIN;
  if (error.code === "FORBIDDEN" || error.code === "SESSION_CHANGED") return DEPLOY_OWNER_REASON;
  if (error.hint === "SETTINGS_CHANGED" || error.hint === "STALE_JOB_CONFIG") return CHANGED;
  if (error.hint === "VAULT_UNAVAILABLE" || error.hint === "CREDENTIALS_UNAVAILABLE") return deployErrorText(error.hint);
  if (error.code === "CONFLICT") return "같은 이름의 배포 대상이 있어요. 이전 단계에서 다른 이름을 넣어 주세요.";
  return fallback;
}

export function DeployWizardPage({ projectId, targetId, requestedStep, readable, targets }: { projectId: string; targetId: string | null; requestedStep: string | null; readable: boolean | undefined; targets: ApiState<DeployTargetList> }) {
  const dir = useDir();
  // A new target adds its id to the URL in place. Only a target named when this page was opened is a resume.
  const [resumeId] = useState(targetId);
  const back = `#/projects/${enc(projectId)}?deploy=panel`;
  const project = dir.projectOf(projectId);
  const target = targets.data?.targets.find(t => t.id === resumeId);
  return <div className="min-w-0 space-y-7">
    <PageHeader title="Jenkins 붙이기" crumbs={[{ label: "프로젝트", href: "#/projects" }, { label: project?.name ?? "프로젝트 상세", href: back }, { label: "배포 대상" }]} />
    {readable === false ? <Notice tone="warn">{DEPLOY_OWNER_REASON}</Notice>
      : targets.error && !targets.reloading && (!targets.data || (targets.error instanceof ApiError && [401, 403, 404].includes(targets.error.status)))
      ? <ErrorState error={targets.error} onRetry={targets.reload} /> : !targets.data ? <p role="status" className="text-sm text-muted-foreground">{targets.slow ? "배포 대상을 읽고 있어요. 평소보다 오래 걸려요." : "배포 대상을 읽고 있어요."}</p>
      : !targets.data.canConfigure ? <Notice tone="warn">{DEPLOY_OWNER_REASON}</Notice>
      : resumeId && !target ? <Notice tone="warn">이 배포 대상을 이어서 붙일 수 없어요. <a className="underline" href={back}>배포 대상 목록</a>에서 상태를 확인해 주세요.</Notice>
      : <DeployWizard projectId={projectId} initialTarget={target} requestedStep={requestedStep} back={back} repos={project?.repos ?? []} targets={targets.data.targets} />}
  </div>;
}

/** repos · targets 는 배포 순서 칸(ORB-475)에 쓴다 - 저장소가 하나뿐이면 저장소 칸이, 다른 대상이 없으면 먼저 칸이 없다(지금과 같은 양식). */
function DeployWizard({ projectId, initialTarget, requestedStep, back, repos = [], targets = [] }: { projectId: string; initialTarget?: DeployTarget; requestedStep: string | null; back: string; repos?: readonly { rootCommit: string; name: string }[]; targets?: readonly DeployTarget[] }) {
  const id = useId();
  const [startTarget] = useState(initialTarget);
  const [draft, setDraft] = useState<Target | undefined>(initialTarget);
  const [completed, setCompleted] = useState<Target | undefined>(() => requestedStep === "4" && initialTarget?.enabled && initialTarget.configHash &&
    initialTarget.secrets.username === true && initialTarget.secrets.token === true ? initialTarget : undefined);
  const [name, setName] = useState(initialTarget?.name ?? "");
  const [endpoint, setEndpoint] = useState(initialTarget?.endpoint ?? "");
  const [job, setJob] = useState(initialTarget?.job ?? "");
  const [kind, setKind] = useState(initialTarget?.transport.kind ?? "https");
  const [source, setSource] = useState(initialTarget?.transport.kind === "ssh-tunnel" ? initialTarget.transport.sourceId : "");
  const [artifact, setArtifact] = useState(initialTarget?.artifact ?? "");
  const [repoRoot, setRepoRoot] = useState(initialTarget?.repoRoot ?? "");
  const [after, setAfter] = useState(initialTarget?.after ?? "");
  const [drafts, setDrafts] = useState<RuleDrafts>({});
  const [manual, setManual] = useState<string | null>(() => initialTarget && Object.keys(initialTarget.parameters).length ? JSON.stringify(initialTarget.parameters, null, 2) : null);
  const [openRules, setOpenRules] = useState(false);
  const [error, setError] = useState("");
  const [needsReload, setNeedsReload] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<JenkinsVerifyStep[] | null>(null);
  const [proof, setProof] = useState<JenkinsVerification | null>(null);
  const [checks, setChecks] = useState<JobCheck[] | null>(null);
  const [presence, setPresence] = useState(() => initialTarget?.secrets ?? { username: false, token: false });
  const [usableCredentials, setUsableCredentials] = useState(() => initialTarget && draftCredentialsStillMatch(initialTarget)
    ? { username: initialTarget.secrets.username === true, token: initialTarget.secrets.token === true } : { username: false, token: false });
  const [entered, setEntered] = useState({ username: false, token: false });
  const username = useRef<HTMLInputElement>(null);
  const token = useRef<HTMLInputElement>(null);
  const active = useRef(true);
  const pending = useRef(false);
  const heading = useRef<HTMLDivElement>(null);
  const addressFocus = useRef<"endpoint" | "job" | null>(null);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  const paste = useConnectPaste({ endpoint, job }, fields => {
    if (fields.endpoint !== undefined) setEndpoint(fields.endpoint);
    if (fields.job !== undefined) setJob(fields.job);
    setProof(null);
  }, { endpoint: "Jenkins 주소", job: "job" });
  const sources = useApi<{ sources: { id: string; name: string; connection: { kind: string } }[] }>(kind === "ssh-tunnel" ? `/api/observe/sources?projectId=${enc(projectId)}` : null);
  const ssh = sources.data?.sources.filter(s => s.connection.kind === "ssh") ?? [];
  const transport: Target["transport"] = kind === "https" ? { kind } : { kind, sourceId: source };
  const parsed = parseJenkinsUrl(endpoint);
  const validEndpoint = parsed && "endpoint" in parsed && !parsed.removedCredentials && parsed.endpoint === endpoint.trim() &&
    (kind === "https" ? endpoint.trim().startsWith("https://") : /^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/.test(endpoint.trim()));
  const endpointError = !endpoint || validEndpoint ? undefined : kind === "https" ? "https:// 로 시작하는 Jenkins 기준 주소를 넣어 주세요." : "터널 안의 주소를 넣어 주세요. 예를 들어 http://127.0.0.1:8080 이에요.";
  const jobError = jobPathWhy(job);
  const addressWhy = !endpoint.trim() ? "Jenkins 주소를 넣어 주세요." : endpointError || (!job.trim() ? "job 주소를 붙여 넣거나 job 이름을 써 주세요."
    : jobError ? "위 job 칸의 경로를 고쳐 주세요." : !name.trim() ? "대상 이름을 넣어 주세요."
      : kind === "ssh-tunnel" && !ssh.some(s => s.id === source) ? "거칠 서버를 골라 주세요." : undefined);
  const changedHost = !!draft && (draft.endpoint !== endpoint.trim() || JSON.stringify(draft.transport) !== JSON.stringify(transport));
  const loginWhy = (!entered.username && (changedHost || !usableCredentials.username)) ? "Jenkins 사용자 이름을 넣어 주세요."
    : !entered.token && (changedHost || !usableCredentials.token) ? "API 토큰을 넣어 주세요." : undefined;
  const proofMode = jenkinsProof(proof?.verification, !!proof && proof.checks.filter(c => c.required).length === 2 && proof.checks.every(c => !c.required || c.status === "ok"));
  const definitions = proofMode === "table" ? proof!.verification.parameters : null;
  const rulesText = manual ?? (definitions ? tableRules(definitions, drafts) : "{}");
  const rules = readWizardRules(rulesText, definitions);
  const ruleCount = completed ? Object.keys(completed.parameters).length : 0;
  const artifactError = artifact.trim() && !artifact.trim().split("/").every(part => /^[A-Za-z0-9_.-]+$/.test(part) && part !== "." && part !== "..")
    ? "artifact 안의 상대 경로를 써 주세요. 예를 들어 orbit-deploy.json 이에요." : undefined;
  const maxStep = completed ? 4 : proofMode ? 3 : !addressWhy ? 2 : 1;
  const step = completed ? 4 : Math.min(/^[1-4]$/.test(requestedStep ?? "") ? Number(requestedStep) : 1, maxStep);
  useEffect(() => {
    window.scrollTo(0, 0);
    const field = step === 1 && addressFocus.current;
    if (field) {
      addressFocus.current = null;
      document.getElementById(id + field)?.focus();
    } else heading.current?.focus({ preventScroll: true });
  }, [id, step]);
  useEffect(() => { if (step !== 2) setEntered({ username: false, token: false }); }, [step]);

  const go = (next: number) => { location.hash = deployWizardHref(projectId, next, draft?.id); };
  const forgetProof = () => { setProof(null); setChecks(null); setRows(null); setError(""); };
  // 배포 순서(ORB-475) - 고른 값만 싣는다. 칸이 없으면(저장소 하나 · 다른 대상 없음) 지금과 같은 요청이다.
  const afterOptions = afterChoices(targets, draft ?? null);
  const showRepo = showRepoField(repos, draft?.repoRoot), showAfter = showAfterField(afterOptions, draft?.after);
  const basic = { projectId, name: name.trim(), endpoint: endpoint.trim(), job: job.trim(), transport, ...(showRepo && repoRoot ? { repoRoot } : {}), ...(showAfter && after ? { after } : {}) };
  const sameBasic = (t: Target) => t.name === basic.name && t.endpoint === basic.endpoint && t.job === basic.job && JSON.stringify(t.transport) === JSON.stringify(transport)
    && (!showRepo || (t.repoRoot ?? "") === repoRoot) && (!showAfter || (t.after ?? "") === after);
  const targetPath = (t: Target) => `${TARGETS}/${enc(t.id)}`;
  const keepDraft = (t: Target) => {
    setDraft(t);
    history.replaceState(history.state, "", deployWizardHref(projectId, step, t.id));
    bumpChange();
  };
  const handleFailure = (e: unknown, fallback: string) => {
    const detail = e instanceof ApiError ? e.detail as { steps?: JenkinsVerifyStep[] } | undefined : undefined;
    setRows(detail?.steps ?? (e instanceof ApiError && e.hint === "VAULT_UNAVAILABLE" ? [
      { step: "auth", state: "blocked", ms: null, reason: "credentials-missing" },
      { step: "job", state: "skipped", ms: null, reason: "previous-blocked" },
      { step: "parameters", state: "skipped", ms: null, reason: "previous-blocked" },
    ] : []));
    setChecks(checksOf(e));
    setError(wizardError(e, detail?.steps ? "" : fallback));
    if (!(e instanceof ApiError) || e.hint === "SETTINGS_CHANGED") setNeedsReload(true);
  };
  const runTest = async () => {
    if (pending.current || loginWhy || addressWhy || needsReload) return;
    const values = { username: trimJenkinsCredential(username.current?.value ?? ""), token: trimJenkinsCredential(token.current?.value ?? "") };
    if (/[\0\r\n:]/.test(values.username) || /[\0\r\n]/.test(values.token) || (!values.username && (changedHost || !usableCredentials.username)) || (!values.token && (changedHost || !usableCredentials.token))) {
      setError("사용자 이름과 토큰을 한 줄씩 넣어 주세요.");
      return;
    }
    if (username.current) username.current.value = "";
    if (token.current) token.current.value = "";
    setEntered({ username: false, token: false });
    pending.current = true;
    setBusy(true);
    forgetProof();
    try {
      let current = draft;
      if (!current) current = await post<Target>(TARGETS, basic);
      else if (!sameBasic(current)) current = await api<Target>("PATCH", targetPath(current), { ...basic, ...(showRepo ? { repoRoot: repoRoot || null } : {}), ...(showAfter ? { after: after || null } : {}), version: current.version });
      if (!active.current) return;
      if (changedHost) setUsableCredentials({ username: false, token: false });
      keepDraft(current);
      for (const field of ["username", "token"] as const) {
        if (!values[field]) continue;
        const value = values[field];
        values[field] = "";
        const { version }: { version: number } = await api("PUT", `${targetPath(current)}/secret`, { field, value, version: current.version });
        if (!active.current) return;
        current = { ...current, version, enabled: false };
        setDraft(current);
        setPresence(p => ({ ...p, [field]: true }));
        setUsableCredentials(p => ({ ...p, [field]: true }));
      }
      const preview = await post<JenkinsVerification>(`${targetPath(current)}/verify`, { version: current.version, preview: true });
      if (!active.current) return;
      setProof(preview);
      setRows(preview.verification.steps);
      setChecks(preview.checks);
    } catch (e) { if (active.current) handleFailure(e, "연결 설정을 저장하거나 시험하지 못했어요. 입력한 값을 확인해 주세요."); }
    finally { values.username = values.token = ""; pending.current = false; if (active.current) setBusy(false); }
  };

  const save = async () => {
    if (!draft || !proofMode || !proof?.verification.configHash || !rules.rules || artifactError || pending.current || needsReload) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const nextArtifact = artifact.trim() || null;
      const parameters = rules.rules;
      const changedRules = JSON.stringify(parameters) !== JSON.stringify(draft.parameters);
      const current = changedRules || nextArtifact !== draft.artifact
        ? await api<Target>("PATCH", targetPath(draft), { version: draft.version, ...(changedRules ? { parameters } : {}), artifact: nextArtifact }) : draft;
      if (!active.current) return;
      setDraft(current);
      const final = await post<JenkinsVerification>(`${targetPath(current)}/verify`, { version: current.version, expectedConfigHash: proof.verification.configHash });
      if (!active.current) return;
      setCompleted(final);
      setDraft(final);
      bumpChange();
      go(4);
    } catch (e) {
      if (active.current) {
        handleFailure(e, "배포 대상을 저장하지 못했어요. 보낼 값과 앱 확인 파일을 확인해 주세요.");
        if (e instanceof ApiError && e.code === "HOLD") { setProof(null); go(2); }
      }
    } finally { pending.current = false; if (active.current) setBusy(false); }
  };

  const credentialField = (field: "username" | "token", label: string, help: string) => {
    const input = field === "token" ? token : username;
    const current = presence[field];
    const required = changedHost || !usableCredentials[field];
    const aria = fieldAria(id + field, { help: true, required });
    const accountId = id + "token-account";
    return <Field label={label} htmlFor={id + field} required={required} help={help}>
      {field === "token" && <p id={accountId} className="mb-1 text-xs text-muted-foreground">토큰을 만든 계정의 사용자 이름과 짝이에요.</p>}
      <Input ref={input} {...aria} aria-describedby={field === "token" ? `${accountId} ${aria["aria-describedby"]}` : aria["aria-describedby"]}
        type={field === "token" ? "password" : "text"} autoComplete={field === "token" ? "new-password" : "off"}
        maxLength={1023} disabled={busy} placeholder={field === "username" ? "deploy-bot" : undefined}
        onChange={e => {
          const hasValue = !!trimJenkinsCredential(e.target.value);
          setEntered(prev => ({ ...prev, [field]: hasValue }));
          if (proof) forgetProof();
        }}
        onPaste={e => {
          e.preventDefault();
          const value = trimJenkinsCredential(e.clipboardData.getData("text/plain"));
          const allowed = value.length > 0 && value.length <= 1023 && !/[\0\r\n]/.test(value);
          e.currentTarget.value = allowed ? value : "";
          setEntered(prev => ({ ...prev, [field]: allowed }));
          if (proof) forgetProof();
        }} />
      {(draft || current === null) && <p className="mt-1 text-xs text-muted-foreground">{current === null ? "확인 불가" : current ? required ? "있음 · 지금 연결에는 다시 넣어 주세요." : "있음" : "없음"}</p>}
    </Field>;
  };

  if (startTarget && (startTarget.archived || startTarget.deleting || startTarget.settingsLocked || startTarget.enabled && !completed)) {
    return <Notice tone="warn">이 대상의 설정을 확인해 주세요. <a className="underline" href={deploySettingsHref(projectId, startTarget.id)}>연결 설정 보기</a></Notice>;
  }

  const securityLink = jenkinsTokenLink(endpoint, kind);
  const proofBusy = busy ? "연결을 시험하고 있어요." : needsReload ? "배포 대상 목록에서 다시 열어 주세요." : undefined;
  const backAction = { label: "이전", onClick: () => go(step - 1), disabled: busy };
  const resultRows = jenkinsRows(rows, busy, proofMode === "manual").map(row => {
    if (row.state !== "fail" && (row.state !== "unknown" || row.step !== "parameters" || proofMode)) return row;
    const missingJob = row.reason === "job-not-found";
    const fix = () => {
      if (row.step === "auth") token.current?.focus();
      else {
        addressFocus.current = missingJob ? "job" : "endpoint";
        go(1);
      }
    };
    return { ...row, controls: <>
      {row.step !== "parameters" && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={fix}>{row.step === "auth" ? "토큰 다시 넣기" : missingJob ? "job 주소 고치기" : "주소 고치기"}</Button>}
      <Button type="button" size="sm" variant="outline" disabled={!!(proofBusy || loginWhy)} onClick={() => void runTest()}>다시 시험</Button>
    </> };
  });

  return <div ref={heading} tabIndex={-1} className="min-w-0 space-y-4 outline-none">
    {/* 「나중에 하기」는 1단계 아래 버튼 줄 왼쪽(소스 추가 · 실행 환경 추가와 같은 자리, #525-3). 맨 위 줄에는 완료 링크와 확인 전 안내 글만 */}
    {(completed || draft) && <div className="flex flex-wrap items-center justify-between gap-2">
      {completed && <Button asChild variant="ghost" size="sm"><a href={back}>배포 대상 목록</a></Button>}
      {draft && !completed && <p className="text-xs text-pretty text-muted-foreground">여기서 나가면 확인 전 대상이 남아요. 목록에서 이어서 붙이거나 지울 수 있어요.</p>}
    </div>}
    {error && <Notice tone="warn">{error}</Notice>}
    {step === 1 && <ConnectWizard steps={STEPS} step={1} title="어느 Jenkins job 으로 배포할까요?"
      description="브라우저 주소창의 job 주소를 붙여 넣으면 주소와 job 을 나눠 드려요."
      back={{ label: "나중에 하기", disabled: busy, onClick: () => { location.hash = back; } }}
      next={{ label: "로그인 정보 넣기", reason: addressWhy ?? proofBusy, onClick: () => go(2) }}>
      <Field label="job 주소 붙여 넣기" htmlFor={id + "paste"} help="Jenkins 에서 배포 job 을 열고 주소창을 복사해 주세요.">
        <Textarea {...fieldAria(id + "paste", { help: true })} {...paste.bind("paste", parsePaste)} className="min-h-24 font-mono" placeholder={EXAMPLE_JOB}
          onPaste={e => { paste.bind("paste", parsePaste).onPaste(e); e.currentTarget.value = ""; }}
          onChange={e => { if (paste.guard("paste", e.target.value, parsePaste, hasJenkinsCredentials(e.target.value) || /[?#]/.test(e.target.value))) e.target.value = ""; }}
          onBlur={e => { paste.bind("paste", parsePaste).onBlur(e); e.currentTarget.value = ""; }} />
      </Field>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>예시 넣어 보기</span>
        {[ ["job 주소", EXAMPLE_JOB], ["기준 주소만", "https://ci.example.com"] ].map(([label, example]) =>
          <Button key={label} type="button" variant="outline" size="xs" onClick={() => paste.guard("paste", example!, parsePaste, true)}>{label}</Button>)}
      </div>
      <div className="grid min-w-0 gap-3 rounded-lg border bg-card p-3">
        <ConnectPastePreview field="paste" paste={paste} />
        <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Field label="Jenkins 주소" htmlFor={id + "endpoint"} required help="job 을 뺀 주소 앞부분이에요." error={endpointError}>
            <Input {...fieldAria(id + "endpoint", { required: true, help: true, error: endpointError })} {...paste.bind("endpoint", parsePaste)}
              value={endpoint} placeholder={kind === "https" ? "https://ci.example.com" : "http://127.0.0.1:8080"} onChange={e => {
                const value = e.target.value;
                if (!paste.guard("endpoint", value, parsePaste, hasJenkinsCredentials(value) || /[?#]/.test(value))) { paste.edit("endpoint"); setEndpoint(value); forgetProof(); }
              }} />
            <ConnectPastePreview field="endpoint" paste={paste} />
          </Field>
          <Field label="job" htmlFor={id + "job"} required help="폴더가 있으면 / 로 이어요." error={jobError}>
            <Input {...fieldAria(id + "job", { required: true, help: true, error: jobError })} value={job} maxLength={200} placeholder="shop/api-deploy" onChange={e => { paste.edit("job"); setJob(e.target.value); forgetProof(); }} />
          </Field>
        </div>
      </div>
      <Field label="어떻게 닿나요?" htmlFor={id + "transport"}>
        <NativeSelect {...fieldAria(id + "transport")} className="w-full" value={kind} onChange={e => { setKind(e.target.value === "ssh-tunnel" ? "ssh-tunnel" : "https"); forgetProof(); }}>
          <NativeSelectOption value="https">바로 연결 (HTTPS)</NativeSelectOption><NativeSelectOption value="ssh-tunnel">붙인 서버를 거쳐서 (SSH 터널)</NativeSelectOption>
        </NativeSelect>
      </Field>
      {kind === "ssh-tunnel" && <Field label="거칠 서버" htmlFor={id + "source"} required help="Jenkins 가 사내망에만 열려 있을 때 붙여 둔 서버를 골라요.">
        <NativeSelect {...fieldAria(id + "source", { required: true, help: true })} className="w-full" value={source} onChange={e => { setSource(e.target.value); forgetProof(); }}>
          <NativeSelectOption value="">서버 선택</NativeSelectOption>{ssh.map(s => <NativeSelectOption key={s.id} value={s.id}>{s.name}</NativeSelectOption>)}
        </NativeSelect>
        {!ssh.length && <p role="status" className="text-xs text-muted-foreground">{sources.error ? "서버 목록을 읽지 못했어요." : sources.data ? "먼저 모니터링에서 서버를 붙여 주세요." : "서버 목록을 읽고 있어요."}</p>}
      </Field>}
      <Field label="대상 이름" htmlFor={id + "name"} required help="배포 카드에 이 이름으로 나와요.">
        <Input {...fieldAria(id + "name", { required: true, help: true })} value={name} maxLength={80} placeholder="staging" onChange={e => { setName(e.target.value); forgetProof(); }} />
      </Field>
      {showRepo && <Field label="저장소" htmlFor={id + "repo"} help="정하면 카드를 받을 때 이 저장소만 고를 수 있어요.">
        <NativeSelect {...fieldAria(id + "repo", { help: true })} className="w-full" value={repoRoot} onChange={e => { setRepoRoot(e.target.value); forgetProof(); }}>
          <NativeSelectOption value="">정하지 않음</NativeSelectOption>{repos.map(r => <NativeSelectOption key={r.rootCommit} value={r.rootCommit}>{r.name}</NativeSelectOption>)}
        </NativeSelect>
      </Field>}
      {showAfter && <Field label="먼저 배포할 대상" htmlFor={id + "after"} help="고르면 그 대상에 성공한 커밋만 이 대상 카드를 받을 수 있어요.">
        <NativeSelect {...fieldAria(id + "after", { help: true })} className="w-full" value={after} onChange={e => { setAfter(e.target.value); forgetProof(); }}>
          <NativeSelectOption value="">없음</NativeSelectOption>{afterOptions.map(t => <NativeSelectOption key={t.id} value={t.id}>{t.name}</NativeSelectOption>)}
        </NativeSelect>
      </Field>}
    </ConnectWizard>}
    {step === 2 && <ConnectWizard steps={STEPS} step={2} title="Jenkins 에 로그인할 정보를 넣어 주세요" description="토큰은 시크릿 저장소에만 두고, 화면에는 저장 상태를 보여요."
      back={backAction} next={{ label: proofMode ? "보낼 값 정하기" : "연결 시험", reason: proofBusy ?? (proofMode ? undefined : loginWhy), onClick: () => proofMode ? go(3) : void runTest() }}>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {credentialField("username", "Jenkins 사용자 이름", "토큰을 만든 Jenkins 계정이에요.")}
        {credentialField("token", "API 토큰", "앞뒤 빈칸과 줄바꿈은 지워서 저장해요.")}
      </div>
      <Notice tone="info" action={securityLink && <Button asChild variant="outline" size="sm"><a href={securityLink} target="_blank" rel="noopener noreferrer">토큰 만드는 곳 열기 <ExternalLink aria-hidden /></a></Button>}>
        {TOKEN_HOW}
      </Notice>
      <StepTest rows={resultRows} announcement={busy ? "Jenkins 연결을 시험하고 있어요." : rows ? proofMode === "table" ? "연결 시험을 마쳤어요." : proofMode === "manual" ? "매개변수는 직접 정해 주세요." : "연결 시험에서 확인하지 못한 항목이 있어요." : undefined} />
      {checks && <details className="min-w-0 text-sm"><summary className="cursor-pointer">Jenkins 설정 확인 결과</summary><CheckList checks={checks} /></details>}
      <p className="text-xs text-muted-foreground">시험은 읽기만 해요. 빌드는 부르지 않아요.</p>
      <JenkinsGuide />
    </ConnectWizard>}
    {step === 3 && <ConnectWizard steps={STEPS} step={3} title="배포할 때 무엇을 보낼까요?"
      description="카드에 고정해서, 승인한 값 그대로만 보내요."
      back={backAction} next={{ label: "배포 대상 저장", reason: busy ? "배포 대상을 저장하고 있어요." : needsReload ? "배포 대상 목록에서 다시 열어 주세요." : rules.error ?? artifactError, onClick: () => void save() }}>
      {definitions && <ParamTable definitions={definitions} drafts={drafts} change={setDrafts} disabled={busy || manual !== null} />}
      {!definitions && <Notice tone="warn">매개변수 정의를 읽지 못했어요. 아래 칸에 보낼 값을 정해 주세요.</Notice>}
      <details className="min-w-0 rounded-lg border p-3 text-sm" open={!definitions || openRules} onToggle={e => setOpenRules(e.currentTarget.open)}>
        <summary className="cursor-pointer font-medium">보낼 값을 JSON 으로 직접 쓰기</summary>
        <Field label="보낼 매개변수 규칙(JSON)" htmlFor={id + "rules"} error={rules.error}
          help={PARAM_RULES_HELP.map(line => <span key={line} className="block">{line}</span>)}>
          <Textarea {...fieldAria(id + "rules", { error: rules.error, help: true })} className="mt-2 font-mono" value={rulesText} disabled={busy} onChange={e => setManual(e.target.value)} />
        </Field>
        <pre className="mt-2 min-w-0 overflow-x-auto rounded-md border bg-background p-2 font-mono text-xs">{PARAM_RULES_EXAMPLE}</pre>
        {definitions && manual !== null && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setManual(null)}>표로 다시 정하기</Button>}
      </details>
      <div className="min-w-0 space-y-2">
        <Field label="앱 확인 파일" htmlFor={id + "artifact"} error={artifactError} help={ARTIFACT_HINT}>
          <Input {...fieldAria(id + "artifact", { help: true, error: artifactError })} value={artifact} maxLength={200} disabled={busy} onChange={e => setArtifact(e.target.value)} placeholder="orbit-deploy.json" />
        </Field>
        <ArtifactHelp />
      </div>
    </ConnectWizard>}
    {step === 4 && completed && <ConnectWizard steps={STEPS} step={4} title="연결 설정을 마쳤어요">
      <Connected title={`${completed.name} 배포 대상을 붙였어요`} description="이제 merge 한 커밋으로 배포 카드를 받을 수 있어요."
        avatar={<Mascot seed={completed.id} size={48} system className="shrink-0" />}
        rows={[
          { label: "연결", state: "ok", detail: <>{completed.transport.kind === "https" ? "HTTPS" : "SSH 터널"} · {completed.endpoint}</> },
          { label: "로그인", state: "ok", detail: "토큰이 시크릿 저장소에 있어요." },
          { label: "job", state: "ok", detail: ruleCount === 0
            ? `${completed.job} · 보낼 값은 ORBIT_COMMIT과 ORBIT_DEPLOYMENT_ID 둘이에요.`
            : `${completed.job} · 매개변수 ${ruleCount}개의 규칙을 정했어요.` },
          ...(completed.configUnread || proofMode === "manual" ? [{ label: "매개변수 정의", state: "unknown" as const, detail: "Jenkins 에서 정의를 읽지 못했어요." }] : []),
          { label: "앱 확인", state: completed.artifact ? "wait" : "off", detail: completed.artifact ?? APP_CHECK_SKIPPED },
        ]}
        actions={<><Button asChild variant="outline"><a href={deploySettingsHref(projectId, completed.id)}>설정 다시 보기</a></Button><Button asChild><a href={deployFormHref(projectId, completed.id)}>배포 카드 받기</a></Button></>} />
    </ConnectWizard>}
  </div>;
}
