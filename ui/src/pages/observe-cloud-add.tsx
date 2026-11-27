import { useRef, useState } from "react";
import { ConnectWizard } from "@/components/connect-wizard";
import { ErrorState, NeedBox, Notice, PageHeader, PageSkeleton } from "@/components/common";
import { ObserveAgentHelp } from "@/components/observe-agent-help";
import { ServerChoice, ServerInput } from "@/components/server-fields";
import { CLOUD_NAMES, ObserveConnectionKind, ReadOnlyCloudHelp, type CliGuides } from "./observe-template";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { go } from "@/hooks/use-route";
import { api, enc, post } from "@/lib/api";
import { observeNeed } from "@/lib/empty";
import { defaultMonitorAgent, monitorCandidates } from "@/lib/observe";
import { SERVICE_ROUTE_HELP, serviceOptions, showServicePicker, type ServiceList } from "@/lib/observe-service";
import { josa } from "@/lib/plain";
import { bumpChange, sessionStore, useStore } from "@/lib/store";
import type { VaultStatus } from "@/components/observe-secrets";

export function ObserveCloudAdd({ kind, step, vault }: { kind: "cloudwatch" | "cli-template"; step: number; vault?: VaultStatus }) {
  const session = useStore(sessionStore);
  const dir = useDir();
  const q = useApi<{ cliGuides?: CliGuides }>("/api/observe/sources");
  const projects = dir.projects.filter(project => !project.archived);
  const [f, set] = useState(() => {
    const project = projects.length === 1 ? projects[0]!.id : "";
    return { name: "", project, agent: defaultMonitorAgent(dir.agents, project), region: "ap-northeast-2",
      group: "", pattern: "", cloud: "aws", auth: kind === "cloudwatch" ? "profile" : "cli-login",
      profile: "", access: "", secret: "", regex: "", auto: "off", service: "" };
  });
  // 담당을 저절로 골랐으면 SSH 서버 붙이기처럼 그렇다고 말한다 - 사람이 바꾸면 내린다(#484)
  const [automaticAgent, setAutomaticAgent] = useState(() => !!f.agent);
  const [id, setId] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const change = (key: keyof typeof f, value: string) => {
    if (key === "project") setAutomaticAgent(!!defaultMonitorAgent(dir.agents, value));
    if (key === "agent") setAutomaticAgent(false);
    // 고른 서비스는 그 프로젝트의 저장소라 프로젝트를 바꾸면 비운다(ORB-476)
    set(old => ({ ...old, [key]: value, ...(key === "project" ? { agent: defaultMonitorAgent(dir.agents, value), service: "" } : {}),
      ...(key === "cloud" ? { auth: "cli-login" } : {}) }));
    setErrors(old => ({ ...old, [key]: "", form: "" }));
  };
  const choice = (key: keyof typeof f, label: string, options: [string, string][], help?: string) => <ServerChoice
    id={`cloud-${key}`} label={label} value={f[key]} options={options} help={help}
    error={errors[key]} disabled={busy || !!id && key !== "auth"} onChange={value => change(key, value)} />;
  const input = (key: keyof typeof f, label: string, placeholder: string, help: string, required = false, type = "text") => <ServerInput
    id={`cloud-${key}`} label={label} value={f[key]} placeholder={placeholder} help={help} required={required} type={type}
    error={errors[key]} onChange={value => change(key, value)} />;
  // 서비스(저장소) 고르기(ORB-476) - 1단계에서 프로젝트를 골랐을 때만 읽고, 저장소가 하나뿐이면 칸을 숨긴다(SSH 서버 붙이기와 같은 규칙).
  const services = useApi<ServiceList>(step === 1 && f.project ? `/api/projects/${encodeURIComponent(f.project)}/services` : null, f.project || undefined);
  const serviceRows = services.data?.services;
  const serviceRepos = serviceRows?.map(r => ({ rootCommit: r.root, name: r.repoName })) ?? [];
  const agents = monitorCandidates(dir.agents, f.project);
  const selectedAgent = agents.find(a => a.id === f.agent);
  const agentHelp = automaticAgent && selectedAgent
    ? `${selectedAgent.name}${josa(selectedAgent.name, "이", "가")} 맡아요(자동으로 골랐어요).` : "새 에러 이슈는 이 에이전트가 담당해요.";
  const need = observeNeed(projects, dir.agents, f.project);
  const nextStep = (n: number) => go(`#/observe/new?kind=${kind}&step=${n}`);
  const next = () => {
    if (pending.current) return;
    const needed: (readonly [keyof typeof f, string])[] = step === 1 ? [
      ["name", "이름을 넣어 주세요."], ["project", "프로젝트를 골라 주세요."], ["agent", "맡을 에이전트를 골라 주세요."],
      ...(kind === "cloudwatch" ? [["region", "AWS 리전을 넣어 주세요."], ["group", "로그 그룹을 넣어 주세요."]] as const : []),
    ] : f.auth === "profile" ? [["profile", "프로필 이름을 넣어 주세요."]]
      : f.auth === "keys" ? [["access", "접근 키 ID를 넣어 주세요."], ["secret", "비밀 접근 키를 넣어 주세요."]] : [];
    const missing = needed.filter(([key]) => !f[key].trim());
    if (missing.length) {
      setErrors(Object.fromEntries(missing));
      document.getElementById("cloud-" + missing[0]![0])?.focus();
      return;
    }
    if (step === 1) { nextStep(2); return; }
    pending.current = true;
    setBusy(true);
    const connection = kind === "cloudwatch" ? {
      kind, region: f.region.trim(), group: f.group.trim(), pattern: f.pattern.trim(),
      auth: f.auth === "profile" ? { kind: "profile", name: f.profile.trim() } : { kind: f.auth },
    } : { kind, cloud: f.cloud, auth: { kind: f.auth } };
    void (async () => {
      try {
        const sourceId = id || (await post<{ id: string }>("/api/observe/sources", { connection,
          name: f.name.trim(), projectId: f.project, agentId: f.agent, errorPattern: f.regex, autoDiagnose: f.auto === "on",
          ...(f.service ? { repoRoot: f.service } : {}),
        })).id;
        setId(sourceId);
        if (f.auth === "keys") {
          await api("PUT", `/api/observe/sources/${enc(sourceId)}/secret`, { field: "access-id", value: f.access });
          await api("PUT", `/api/observe/sources/${enc(sourceId)}/secret`, { field: "secret-key", value: f.secret });
        }
        set(old => ({ ...old, access: "", secret: "" }));
        bumpChange();
        go(kind === "cli-template" ? `#/observe?source=${enc(sourceId)}` : "#/observe");
      } catch {
        set(old => ({ ...old, access: "", secret: "" }));
        setErrors({ form: "저장 결과를 확인하지 못했어요. 설정을 확인하고 다시 시도해 주세요." });
      } finally { pending.current = false; setBusy(false); }
    })();
  };
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  return <div className="space-y-7">
    <PageHeader title={kind === "cloudwatch" ? "AWS CloudWatch 붙이기" : "클라우드 CLI 붙이기"} crumbs={[{ label: "모니터링", href: "#/observe" }]} />
    <ObserveConnectionKind current={kind} disabled={busy || !!id} />
    <ConnectWizard steps={["읽을 곳", "로그인"]} step={step} title={step === 1 ? "무엇을 읽을까요?" : "어떻게 로그인할까요?"}
      back={{ label: step === 1 ? "이전" : "읽을 곳으로", disabled: busy || !!id, onClick: () => step === 1 ? go("#/observe/new?step=1") : nextStep(1) }}
      next={{ label: step === 1 ? "다음" : "소스 저장", onClick: next, reason: busy ? "설정을 저장하고 있어요."
        : !projects.length ? "프로젝트를 먼저 만들면 서버를 붙일 수 있어요."
          : step === 2 && f.auth === "keys" && !vault?.ok ? "시크릿 저장소가 준비되면 저장할 수 있어요." : undefined }}>
      {step === 1 ? <>
        {input("name", "이름", "주문 API 운영 서버", "목록과 알림에 이 이름으로 보여요.", true)}
        {projects.length > 0 && choice("project", "프로젝트", [["", "고르세요"], ...projects.map(p => [p.id, p.name] as [string, string])])}
        {!!f.project && <>
          {choice("agent", "맡을 에이전트", [["", "고르세요"], ...agents.map(a => [a.id, a.name] as [string, string])], agentHelp)}
          <ObserveAgentHelp />
          {serviceRows && showServicePicker(serviceRepos.length, f.service)
            && choice("service", "서비스(저장소)", serviceOptions(serviceRepos, serviceRows, f.service), SERVICE_ROUTE_HELP)}
          {services.error && !serviceRows && <p className="text-xs text-warn">서비스 목록을 읽지 못했어요. 저장한 뒤 모니터링 화면의 설정에서 고를 수 있어요.</p>}
        </>}
        {need && <NeedBox need={need} />}
        {kind === "cloudwatch" ? <>
          {input("region", "AWS 리전", "ap-northeast-2", "로그 그룹이 있는 리전이에요.", true)}
          {input("group", "로그 그룹", "/aws/lambda/shop", "CloudWatch 로그 그룹 이름을 써요. AWS는 읽기만 해요.", true)}
          {input("pattern", "필터 패턴 (선택)", "ERROR", "CloudWatch에서 읽을 로그를 좁혀요.")}
        </> : <>
          {choice("cloud", "클라우드", Object.entries(CLOUD_NAMES), "저장한 뒤 명령 템플릿을 만들고 시험해요.")}
          <ReadOnlyCloudHelp guides={q.data.cliGuides} platform={session?.platform} />
        </>}
      </> : <>
        {(kind === "cloudwatch" || f.cloud === "aws") ? choice("auth", "로그인 방법", kind === "cloudwatch"
          ? [["profile", "AWS 프로필 이름"], ["default", "기본 자격 (환경)"], ["keys", "접근 키 (시크릿 저장소)"]]
          : [["cli-login", "이 PC의 CLI 자체 로그인"], ["keys", "접근 키 (시크릿 저장소)"]]) :
          <Notice>이 클라우드는 이 PC의 CLI에서 먼저 로그인해 주세요.</Notice>}
        {f.auth === "profile" && input("profile", "프로필 이름", "default", "이 PC의 AWS 설정에 있는 이름이에요.", true)}
        {f.auth === "keys" && <>
          {input("access", "접근 키 ID", "", "시크릿 저장소에만 저장해요.", true, "password")}
          {input("secret", "비밀 접근 키", "", "시크릿 저장소에만 저장해요.", true, "password")}
        </>}
        {input("regex", "더 잡을 에러 패턴(정규식)", "PaymentTimeout|card declined", "기본 규칙에 더해요. 최대 256자예요.")}
        {choice("auto", "진단 시작", [["off", "이슈 화면에서 진단 버튼을 누를 때"], ["on", "무인 실행 조건이 있으면 새 에러를 볼 때 자동 진단"]],
          "진단하면 가린 로그 일부가 모델(Claude Code·Codex 등)을 거쳐 그 모델 제공자에게 가요. 자동 진단에는 실행 조건이 필요해요.")}
      </>}
      {errors.form && <p role="alert" className="text-sm text-bad">{errors.form}</p>}
    </ConnectWizard>
  </div>;
}
