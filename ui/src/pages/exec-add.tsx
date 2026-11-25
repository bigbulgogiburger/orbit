import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ConnectWizard } from "@/components/connect-wizard";
import { ConnectPastePreview, useConnectPaste } from "@/components/connect-paste";
import { FingerprintMatch, fingerprintPreview } from "@/components/fingerprint-match";
import { ServerPick } from "@/components/server-pick";
import { ServerChoice, ServerInput } from "@/components/server-fields";
import { StepTest, type StepTestRow } from "@/components/step-test";
import { ErrorState, Field, Notice, PageHeader, PageSkeleton, fieldAria } from "@/components/common";
import { SpecForm } from "@/components/spec-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { go } from "@/hooks/use-route";
import { ApiError, enc, post } from "@/lib/api";
import { pastedServer, serverChoices } from "@/lib/server-wizard";
import { bumpChange, sessionStore, toast, useStore } from "@/lib/store";
import type { Source } from "./observe";

const base = "/api/exec-locations";
const done = (name: string) => {
  toast(`만들었어요: ${name}`, "ok");
  bumpChange();
  go("#/exec");
};

function DockerLocation() {
  return <ConnectWizard steps={["환경 고르기", "저장"]} step={1} title="컨테이너에서 무엇을 돌릴까요?">
    <SpecForm submitLabel="실행 환경 저장" fields={[
      { name: "name", label: "이름", placeholder: "box", required: true, mono: true, hint: "영어 소문자로 시작하는 2~40자" },
      { name: "image", label: "이미지", hint: "검사는 컨테이너 안에서 네트워크 없이 돌아요", placeholder: "node:22-bookworm", required: true, mono: true },
      { name: "brainNetwork", label: "모델 네트워크", type: "select",
        options: [["none", "없음(기본)"], ["bridge", "bridge - 모델이 바깥에 나감"]],
        hint: "모델이 클라우드 API를 쓰면 bridge를 골라 주세요. 검사는 늘 네트워크 없이 돌아요." },
      { name: "context", label: "docker context", placeholder: "비우면 default(이 PC)", mono: true, hint: "Colima·Docker Desktop 등 다른 이 PC 엔진" },
    ]} onSubmit={async v => {
      await post(base, { kind: "docker", name: v.name, config: { image: v.image, brainNetwork: v.brainNetwork, context: v.context } });
      done(String(v.name));
    }} />
  </ConnectWizard>;
}

const stages = ["서버 고르기", "시험", "저장"];
type Host = { algorithm: string; fingerprint: string };
// gitMissing: 서버가 git 명령을 못 찾음(경로 탓이 아님). 서버가 그렇게 확인한 때만 true - 없으면 지금처럼 경로를 본다.
type Preview = { connected: boolean; git: boolean; gitMissing?: true; hasCommit: boolean | null; commitShort: string | null; ms: number };

function SshLocation({ query }: { query: URLSearchParams }) {
  const dir = useDir();
  const projects = dir.projects.filter(project => !project.archived);
  const [project, setProject] = useState(() => projects.find(p => p.id === query.get("project"))?.id ?? projects[0]?.id ?? "");
  const [selection, setSelection] = useState(() => query.get("source") ?? "");
  const [manual, setManual] = useState(false);
  const [f, setF] = useState({ name: "", remoteRoot: "", host: "", user: "", port: "", fingerprint: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [host, setHost] = useState<Host | null>(null);
  const [comparison, setComparison] = useState<"same" | "different" | null>(null);
  const [pinChanged, setPinChanged] = useState(false);
  const [confirmed, setConfirmed] = useState("");
  const [notice, setNotice] = useState("");
  const [announce, setAnnounce] = useState("");
  const pending = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const testList = useRef<HTMLOListElement>(null);
  const focusPathOnReturn = useRef(false);
  const uid = useId();
  const fid = (key: string) => uid + "-" + key;
  const remoteRootId = fid("remoteRoot");
  const q = useApi<{ sources: Source[] }>(project ? `/api/observe/sources?projectId=${enc(project)}` : null);
  const sources = q.data?.sources ?? [];
  const choices = serverChoices(sources, project);
  const direct = manual || !project || q.data !== undefined && choices.length === 0;
  const chosen = choices.find(entry => entry.source.id === selection && !entry.why)?.source;
  const step = query.get("step") === "3" && preview ? 3 : query.get("step") === "2" && (host || preview || busy || notice) ? 2 : 1;
  useLayoutEffect(() => {
    if (step !== 1 || !focusPathOnReturn.current) return;
    const field = document.getElementById(remoteRootId);
    if (!field) return;
    focusPathOnReturn.current = false;
    field.focus();
  }, [step, remoteRootId]);
  const move = (next: number) => {
    if (!active.current) return;
    const to = new URLSearchParams({ kind: "ssh", step: String(next) });
    if (project) to.set("project", project);
    if (selection) to.set("source", selection);
    go("#/exec/new?" + to);
  };
  const reset = () => { setPreview(null); setHost(null); setConfirmed(""); setComparison(null); setPinChanged(false); setNotice(""); };
  const apply = (fields: Record<string, string>) => {
    setF(old => ({ ...old, ...fields, ...(!("fingerprint" in fields) && ["host", "port"].some(key => key in fields) ? { fingerprint: "" } : {}) }));
    setErrors({});
    reset();
  };
  const paste = useConnectPaste(f, apply, { host: "호스트", user: "사용자", port: "포트", fingerprint: "서버 지문" });
  const update = (field: keyof typeof f, value: string) => { paste.edit(field); apply({ [field]: value }); };
  const input = (field: keyof typeof f, label: string, placeholder: string, help: string, required = false) => <ServerInput
    id={fid(field)} label={label} placeholder={placeholder} help={help} required={required}
    type={field === "port" ? "number" : "text"} value={f[field]} error={errors[field]} onChange={value => update(field, value)} />;
  const configs = () => direct ? { host: f.host.trim(), user: f.user.trim(), ...(f.port ? { port: Number(f.port) } : {}), remoteRoot: f.remoteRoot.trim() }
    : { sourceId: chosen?.id, projectId: project, fingerprint: chosen?.hostKey?.fingerprint, remoteRoot: f.remoteRoot.trim() };
  const withRequest = (task: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice("");
    void task().catch(error => {
      const mismatch = error instanceof ApiError && (error.detail as { reason?: string } | undefined)?.reason === "fingerprint-mismatch";
      if (mismatch) { setHost(null); setConfirmed(""); setPreview(null); setPinChanged(true); }
      setNotice(mismatch ? "주소가 맞는지 확인하고 서버를 다시 시험해 주세요." : error instanceof ApiError && error.status === 409
        ? "서버 확인이나 저장 상태가 바뀌었어요. 설정을 확인하고 다시 시험해 주세요."
        : "시험 결과를 확인하지 못했어요. 서버 주소와 SSH 설정을 확인해 주세요.");
    }).finally(() => { pending.current = false; setBusy(false); setAnnounce(""); });
  };
  const check = async (fingerprint?: string) => {
    const answer = await post<Preview>(base + "/ssh-preview", {
      ...configs(), ...(direct && project ? { projectId: project } : {}), ...(fingerprint ? { fingerprint } : {}),
    });
    if (!answer || typeof answer.connected !== "boolean" || typeof answer.git !== "boolean" ||
      (answer.hasCommit !== null && typeof answer.hasCommit !== "boolean") ||
      (answer.hasCommit === true && (typeof answer.commitShort !== "string" || !/^[0-9a-f]{7}$/.test(answer.commitShort)))) {
      throw new Error("Missing execution environment test results");
    }
    if (fingerprint) setConfirmed(fingerprint);
    setPreview(answer);
    if (answer.connected && answer.git) move(3);
  };
  const start = () => {
    const invalid: Record<string, string> = {};
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(f.name.trim())) invalid.name = "영어 소문자로 시작하는 2~40자로 써 주세요.";
    if (!/^\/[A-Za-z0-9_.\/-]+$/.test(f.remoteRoot.trim()) || f.remoteRoot.split("/").some(part => part === ".." || part === ".")) invalid.remoteRoot = "서버 안의 절대 경로를 넣어 주세요. / 로 시작해요.";
    if (direct && !f.host.trim()) invalid.host = "서버 주소를 넣어 주세요.";
    if (direct && f.port && (!/^\d+$/.test(f.port) || Number(f.port) < 1 || Number(f.port) > 65535)) invalid.port = "1~65535 사이 숫자를 넣어 주세요.";
    const first = Object.keys(invalid)[0];
    if (first) { setErrors(invalid); document.getElementById(fid(first))?.focus(); return; }
    reset();
    withRequest(async () => {
      move(2);
      if (direct && !f.fingerprint) setHost(await post<Host>(base + "/ssh-host", configs()));
      else if (direct) await check(f.fingerprint);
      else await check();
      requestAnimationFrame(() => testList.current?.focus());
    });
  };
  const save = () => withRequest(async () => {
    if (!preview?.connected || !preview.git || direct && !confirmed || !direct && !chosen) return;
    try {
      await post(base, { kind: "ssh", name: f.name.trim(), ...(direct && project ? { previewProjectId: project } : {}),
        config: { ...configs(), ...(direct ? { fingerprint: confirmed } : {}) } });
      if (active.current) done(f.name.trim());
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409 && error.message.startsWith("같은 이름의"))) throw error;
      setErrors({ name: "같은 이름의 실행 환경이 있어요. 다른 이름을 써 주세요." });
      move(1);
      requestAnimationFrame(() => document.getElementById(fid("name"))?.focus());
    }
  });
  const commitMissing = preview?.connected && preview.git && preview.hasCommit === false;
  const missingGit = preview?.connected && !preview.git;
  const noGitTool = missingGit && preview?.gitMissing === true;
  const monitorHref = `#/observe/new?step=1${project ? "&project=" + enc(project) : ""}`;
  const retryCommit = () => withRequest(async () => {
    setPreview(null);
    move(2);
    await check(direct ? confirmed : undefined);
    requestAnimationFrame(() => testList.current?.focus());
  });
  const rows: StepTestRow[] = [
    { step: "auth", label: "접속", state: preview ? preview.connected ? "ok" : "fail" : busy && (!direct || !!confirmed) ? "run" : "wait",
      ms: preview?.ms, detail: preview ? preview.connected ? "확인한 서버로 들어갔어요." : "서버에 들어가지 못했어요. 계정과 SSH 키를 확인해 주세요." : undefined,
      controls: direct && preview && !preview.connected && <div className="space-y-2">
        <a href={monitorHref} className="text-primary underline">모니터링에서 서버 붙이기</a>
        <details><summary className="min-h-6 cursor-pointer text-primary underline">이 PC의 SSH 설정 안내</summary>
          <p>이 PC의 <code>~/.ssh/config</code>에 Host와 IdentityFile을 정한 뒤 호스트 칸에 그 Host 별칭을 써 주세요. ssh-agent에 키를 올려서도 접속할 수 있어요.</p>
        </details>
      </div> },
    { step: "git", label: "git 있음", state: preview?.connected ? preview.git ? "ok" : "fail" : preview ? "skip" : "wait",
      detail: noGitTool ? "서버에서 git을 찾지 못했어요." : missingGit ? "이 경로에 git 저장소가 없어요." : undefined,
      next: noGitTool ? "git을 설치했는지, ssh로 들어온 셸의 PATH에 git이 있는지 확인한 뒤 다시 시험해 주세요."
        : missingGit ? "서버에서 이 저장소를 받아 둔 폴더를 적어 주세요. 아직 없으면 서버에서 git clone으로 먼저 받아 주세요." : undefined,
      controls: noGitTool ? <Button size="sm" variant="outline" disabled={busy || !direct && !chosen} onClick={retryCommit}>다시 시험</Button>
        : missingGit && <Button size="sm" variant="outline" disabled={busy} onClick={() => {
        focusPathOnReturn.current = true;
        move(1);
      }}>경로 고치기</Button> },
    { step: "commit", label: "같은 커밋", state: !preview ? "wait" : !preview.connected || !preview.git ? "skip"
      : preview.hasCommit === null ? "unknown" : preview.hasCommit ? "ok" : "fail",
      subtitle: preview?.hasCommit ? <><code>{preview.commitShort}</code> 을 찾았어요</> : undefined,
      detail: commitMissing ? "이 커밋이 원격 저장소에 없어요."
        : preview?.connected && preview.git && preview.hasCommit === null ? "이 PC의 커밋을 확인하지 못했어요." : undefined,
      next: commitMissing ? "서버에서 git fetch 를 한 뒤 다시 시험해 주세요." : undefined,
      controls: commitMissing && <Button size="sm" variant="outline" disabled={busy || !direct && !chosen}
        onClick={retryCommit}>다시 시험</Button> },
  ];
  if (direct) rows.unshift({ step: "hostkey", label: "서버 확인",
    state: confirmed ? "ok" : comparison === "different" || pinChanged ? "fail" : busy ? "run" : host ? "ask" : notice ? "unknown" : "wait",
    subtitle: host && !confirmed && comparison !== "different" ? "처음 붙는 서버예요." : undefined,
    detail: confirmed ? f.fingerprint ? "붙여 넣은 값과 같아요." : "확인한 서버예요."
      : pinChanged ? "서버가 보낸 값이 확인한 값과 달라요." : host ? comparison === "different" ? "서버가 보낸 값이 붙여 넣은 값과 달라요."
      : "처음 붙는 서버라서 맞는 서버인지 한 번만 확인해요. 다음부터는 묻지 않아요." : undefined,
    next: host && !confirmed && <div className="space-y-1">
      <p className="font-mono text-xs">{host.algorithm} · {fingerprintPreview(host.fingerprint)}</p>
      <FingerprintMatch {...host} onCompared={setComparison} />
    </div>,
    action: host && !confirmed && comparison !== "different" && <Button size="sm" disabled={busy} onClick={() => {
      testList.current?.focus();
      withRequest(async () => {
        setAnnounce("확인한 값으로 접속을 시험해요.");
        try { await check(host.fingerprint); }
        catch (error) { setConfirmed(""); setHost(null); throw error; }
      });
    }}>맞아요, 계속</Button>,
  });
  const sourceWhy = !direct && !chosen ? q.error ? "서버 목록을 읽지 못했어요. 다시 읽거나 직접 주소를 써 주세요."
    : !q.data ? "서버 목록을 읽고 있어요." : "확인한 서버를 골라 주세요." : undefined;
  const parser = (text: string) => pastedServer(text, false, "exec");
  return <ConnectWizard steps={stages} step={step} title={step === 1 ? "어디서 모델을 돌릴까요?" : step === 2 ? "실행 환경을 시험해요" : commitMissing ? "저장할 수 있어요" : "실행 환경을 저장할까요?"}
    description={step === 1 ? "이미 붙인 서버를 고르면 주소와 계정을 가져와요. 서버 확인도 다시 묻지 않아요."
      : step === 3 && commitMissing ? "이 커밋을 서버가 받으면 실행할 수 있어요." : undefined}
    back={{ label: step === 1 ? "나중에 하기" : "이전", disabled: busy, onClick: () => step === 1 ? go("#/exec") : move(1) }}
    next={step === 1 ? { label: "시험하기", reason: busy ? "시험 결과를 기다리고 있어요." : sourceWhy, onClick: start }
      : step === 3 ? { label: "실행 환경 저장", reason: busy ? "실행 환경을 저장하고 있어요." : !direct && !chosen ? "모니터링에서 서버를 다시 확인해 주세요." : undefined,
        note: commitMissing ? "저장은 되지만, 이 커밋을 서버가 받기 전에는 이 환경에서 실행이 시작되지 않아요." : undefined, onClick: save }
      : undefined}>
    {step === 1 ? <fieldset className="grid min-w-0 gap-5" disabled={busy} aria-label="실행 환경 설정">
      {projects.length > 0 && <ServerChoice label="프로젝트" value={project} options={projects.map(p => [p.id, p.name])}
        help="이 프로젝트에 붙인 서버를 찾아요." onChange={id => { setProject(id); setSelection(""); reset(); }} />}
      {q.error && <ErrorState error={q.error} onRetry={q.reload} />}
      {!manual && <ServerPick sources={sources} projectId={project} selected={chosen?.id ?? ""} onSelect={id => { setSelection(id); reset(); }} />}
      {(manual || !direct) && <div><Button variant="outline" onClick={() => { setManual(!manual); reset(); }}>
        {manual ? "등록된 서버에서 고르기" : "주소를 직접 쓸게요"}
      </Button></div>}
      {direct && <>
        {manual && <a href={monitorHref} className="text-sm text-primary underline">모니터링에서 서버 먼저 붙이기</a>}
        <Field label="호스트" htmlFor={fid("host")} help="서버 주소를 쓰거나 ssh 명령을 붙여 넣어요." error={errors.host} required>
          <Input {...fieldAria(fid("host"), { help: true, error: errors.host, required: true })} value={f.host} placeholder="build.example.com"
            {...paste.bind("host", parser)} onChange={event => {
              const value = event.currentTarget.value;
              if (!paste.guard("host", value, parser)) update("host", value);
            }} />
          <ConnectPastePreview field="host" paste={paste} />
        </Field>
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem] gap-3">
          {input("user", "사용자", "dev", "서버에 로그인할 계정이에요. 비우면 이 PC의 SSH 설정을 써요.")}
          {input("port", "포트", "22", "보통 22예요.")}
        </div>
      </>}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {input("name", "실행 환경 이름", "aws-ops", "영어 소문자로 시작하는 2~40자예요. 프로젝트 설정에서 이 이름으로 골라요.", true)}
        {input("remoteRoot", "원격 저장소 경로", "/srv/shop-api", "서버에서 git clone으로 받아 둔 저장소 폴더예요. 커밋이 없으면 서버에서 git fetch를 해 주세요.", true)}
      </div>
      <Notice tone="warn">모델만 원격에서 돌고 검사는 이 PC에서 돌아요. 격리된 실행 환경이 아니에요.</Notice>
    </fieldset> : <>
      <StepTest rows={rows} listRef={testList} announcement={announce || (busy ? "실행 환경을 시험하고 있어요."
        : commitMissing ? "저장할 수 있어요. 이 커밋을 서버가 받으면 실행할 수 있어요." : preview?.connected && preview.git ? "원격 저장소를 확인했어요." : "")} />
      {step === 2 && !busy && !missingGit && (preview || notice) && <div><Button variant="outline" onClick={() => move(1)}>설정 고치기</Button></div>}
    </>}
    {notice && <p role="alert" className="text-sm text-bad">{notice}</p>}
  </ConnectWizard>;
}

export function ExecAddPage({ query }: { query: URLSearchParams }) {
  const session = useStore(sessionStore);
  const dir = useDir();
  if (!session || !dir.ready) return <PageSkeleton />;
  const ssh = query.get("kind") === "ssh";
  return <div className="space-y-7">
    <PageHeader title="실행 환경 추가" crumbs={[{ label: "실행 환경", href: "#/exec" }]} />
    {session.person.role !== "owner" ? <Notice>이 PC의 전체 owner가 실행 환경을 만들 수 있어요.</Notice> : <>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant={ssh ? "outline" : "secondary"}><a href="#/exec/new?kind=docker" aria-current={!ssh ? "true" : undefined}>docker · 격리</a></Button>
        <Button asChild variant={ssh ? "secondary" : "outline"}><a href="#/exec/new?kind=ssh" aria-current={ssh ? "true" : undefined}>ssh · 원격 모델</a></Button>
      </div>
      {ssh ? <SshLocation query={query} /> : <DockerLocation />}
    </>}
  </div>;
}
