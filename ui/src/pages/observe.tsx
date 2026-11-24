// 관측 원천 설정과 일감 자료(ORB-52).
import { useId, useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  ACTION_KIND, actionLine, actionSaveBlocked, fieldProblem, sameFingerprint, type FieldProblem,
} from "@/lib/observe-add";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  Dialog, DialogContent, DialogHeader,
  DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import {
  ActionButton, AgentChip, CodeHint, EmptyState, ErrorState, Field, ListGroup, NeedBox, NeedButtons,
  Notice, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why, IdChip, fieldAria,
} from "@/components/common";
import { LogCommandHint } from "@/components/log-command-hint";
import { ConnectPastePreview, useConnectPaste } from "@/components/connect-paste";
import { fingerprintPaste, sshPaste } from "@/lib/connect-paste-fields";
import {
  MetricFields, MetricSettings, MetricSummary, defaultMetrics, type MetricConfig,
} from "@/components/observe-metrics";
import { observeNeed } from "@/lib/empty";
import { observeSourceDeleteConfirm } from "@/lib/confirm";
import { sshPathExample } from "@/lib/folders";
import { workListHref } from "@/lib/goal-work";
import { josa } from "@/lib/plain";
import { useApi, useNow } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import {
  ObserveSecrets, type SecretPresence, type SecretProblems, type VaultStatus,
} from "@/components/observe-secrets";
import { ApiError, api, del, enc, post } from "@/lib/api";
import { bumpChange, sessionStore, useStore } from "@/lib/store";
import { ACTION_RUN, actionResultBody, actionResultIsSentence } from "@/lib/labels";
import {
  DIAG_STATE, SOURCE_BADGE, defaultMonitorAgent, diagnoseStartText, diagnoseToast, diagnosisNote,
  issuesLine, monitorCandidates, nextReadLine, probeResult, readResultText, readableResult,
  sourceBadge, sourceProblem, unreadableNext,
  type DiagnoseReply, type ProblemNext, type ProbeReply, type ReadResult, type SourceIssues,
} from "@/lib/observe";
import type { Approval, ObserveExecution } from "@/lib/types";
import {
  CLOUD_CLI, CLOUD_NAMES, CliNotice, ReadOnlyCloudHelp, TemplateSourceSummary,
  type CliGuides, type CliStatus,
} from "@/pages/observe-template";

export type Source = {
  id: string;
  projectId: string;
  name: string;
  agentId: string;
  assignment?: { id: string | null; reason: string };
  reading?: boolean;
  diagnosisReady?: { ok: boolean; reason?: string };
  status: string;
  catchingUp?: boolean;
  problem: string | null;
  /** 못 읽음의 다음 길(ORB-367) — 옛 서버·옛 행은 없음. */
  problemNext?: ProblemNext | null;
  /** CLI 문제 코드(ORB-144) — 있으면 CliNotice 가 설치·로그인 길을 말한다. */
  problemCode?: string | null;
  lastReadAt: string | null;
  /** 마지막 '연결·읽기 확인' 성공(ORB-259) — 에러는 모으지 않는다. */
  lastProbeAt?: string | null;
  /** 다음 정기 읽기 시각(서버 계산, 정기 읽기 대상이 아니면 null). */
  nextReadAt?: string | null;
  /** 모두 멈춤(ESTOP) 중이라 정기 읽기를 쉬는가(ORB-291 S08). */
  readPaused?: boolean;
  /** 새 에러를 보면 리드가 스스로 진단을 시작하는가(만들 때 고른 값). */
  autoDiagnose?: boolean;
  /** 이 소스가 만든 열린 이슈(ORB-367) — null 은 모름, 옛 서버는 없음. */
  issues?: SourceIssues;
  metrics?: MetricConfig;
  pendingHost: { fingerprint: string } | null;
  hostKey: { fingerprint: string } | null;
  secretPresent?: SecretPresence;
  secretProblems?: SecretProblems;
  cli?: CliStatus | null;
  connection: {
    kind: string;
    auth?: { kind: string; name?: string };
    sshPath?: string;
    sudo?: boolean;
    target?: { alias?: string; host?: string; port?: number; user?: string;
      auth?: { kind: string; path?: string; passphrase?: boolean } };
    log?: { kind: string; service?: string; container?: string; path?: string; lines?: number; since?: string };
    group?: string;
    cloud?: string;
  };
};
type Action = {
  sourceId: string;
  name: string;
  kind: string;
  target: string;
};
type Form = Record<string, string>;

const defaults = (): Form => ({
  kind: "ssh", name: "", projectId: "", agentId: "",
  mode: "host", host: "", port: "22", user: "", alias: "",
  auth: "key-file", path: "", key: "", password: "", passphrase: "",
  log: "journalctl", target: "", lines: "100",
  awsAuth: "profile", profile: "", region: "ap-northeast-2",
  group: "", pattern: "", access: "", secret: "",
  sshPath: "", sudo: "off", auto: "off", regex: "",
  cloud: "aws", templateAuth: "cli-login", fingerprint: "",
});
// 대조할 지문을 어디서 구하는지(ORB-220).
const HOST_HINT = "서버 관리자에게 받거나, 서버에서 " +
  "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub 로 확인하세요. " +
  "AWS 콘솔 → EC2 인스턴스 → 작업 → 모니터링 및 문제 해결 → 시스템 로그 가져오기의 ED25519 지문과 대조하세요.";
const SECRET_HELP = "시크릿 저장소에만 저장해요";
const STEPS = ["종류", "연결", "인증"];

/** 그 단계에서 꼭 채워야 하는 칸(ORB-367) — 이름은 칸 위 글과 같다. 고르기 칸은 "골라 주세요". */
function requiredOf(f: Form, step: number): [string, string, "pick" | "type"][] {
  if (step === 1) return [["name", "소스 이름", "type"], ["projectId", "프로젝트", "pick"],
    ["agentId", "모니터링 에이전트", "pick"]];
  if (step === 2 && f.kind === "ssh") {
    const target = f.log === "tail" ? "서버 파일 절대 경로" : f.log === "journalctl" ? "서비스 이름" : "컨테이너 이름";
    return [
      ...(f.mode === "alias" ? [["alias", "Host 별칭", "type"] as [string, string, "type"]]
        : [["host", "서버 주소", "type"], ["port", "포트", "type"], ["user", "사용자 이름", "type"]] as
          [string, string, "type"][]),
      ["target", target, "type"],
      ...(f.log === "tail" ? [["lines", "읽을 줄 수", "type"] as [string, string, "type"]] : []),
    ];
  }
  if (step === 2 && f.kind === "cloudwatch") return [["region", "AWS 리전", "type"], ["group", "로그 그룹", "type"]];
  if (step !== 3) return [];
  const keys: [string, string, "type"][] = [["access", "접근 키 ID", "type"], ["secret", "비밀 접근 키", "type"]];
  if (f.kind === "ssh" && f.mode !== "alias") {
    if (f.auth === "key-file") return [["path", "키 파일 절대 경로", "type"]];
    if (f.auth === "key-content") return [["key", "개인 키 내용", "type"]];
    if (f.auth === "password") return [["password", "SSH 비밀번호", "type"]];
  }
  if (f.kind === "cloudwatch" && f.awsAuth === "profile") return [["profile", "프로필 이름", "type"]];
  if (f.kind === "cloudwatch" && f.awsAuth === "keys") return keys;
  if (f.kind === "cli-template" && f.cloud === "aws" && f.templateAuth === "keys") return keys;
  return [];
}

/** 원천 더하기 단추 + 창. 창 밖 경고(인증 저장 실패·지문 못 받음)는 머리 단추 자리가 아니라 머리 아래에 그리도록 onNotice 로 올린다(ORB-248). */
function AddSource({ done, vault, guides, onNotice }: {
  done: () => void;
  vault: VaultStatus | undefined;
  guides?: CliGuides;
  onNotice: (text: string) => void;
}) {
  const dir = useDir();
  const session = useStore(sessionStore);
  const uid = useId();
  const fid = (key: string) => `${uid}-${key}`;
  // 프로젝트가 하나뿐이면 미리 고르고, 그 프로젝트의 담당도 서버 규칙대로 미리 고른다(ORB-367 — 누름을 늘리지 않는다).
  const fresh = (): Form => {
    const only = dir.projects.length === 1 ? dir.projects[0]!.id : "";
    return { ...defaults(), projectId: only, agentId: only ? defaultMonitorAgent(dir.agents, only) : "" };
  };
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(1);
  const [f, setF] = useState(defaults);
  const [metrics, setMetrics] = useState(defaultMetrics);
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const paste = useConnectPaste(f, (fields) => {
    setF(prev => ({ ...prev, ...fields }));
    setFieldError(prev => Object.fromEntries(Object.entries(prev).filter(([key]) => !(key in fields))));
  }, {
    host: "서버 주소", alias: "Host 별칭", port: "포트", user: "사용자 이름",
    path: "키 파일 절대 경로", fingerprint: "서버 지문",
  }, { port: "22" });
  const readiness = useApi<{ ok: boolean; reason?: string }>(
    f.agentId ? `/api/observe/readiness/${enc(f.agentId)}` : null,
  );
  const needsVault = f.kind === "ssh"
    ? f.mode !== "alias" && (["password", "key-content"].includes(f.auth!) ||
      (f.auth === "key-file" && !!f.passphrase))
    : f.kind === "cli-template"
      ? f.cloud === "aws" && f.templateAuth === "keys"
      : f.awsAuth === "keys";
  const login = guides?.[CLOUD_CLI[f.cloud!] as keyof CliGuides]?.loginCommand;
  // 프로젝트가 하나도 없으면 칸 대신 먼저 할 일 + 단추, 「다음」은 꺼 둔다(ORB-247 H-23)
  const need = step === 1 ? observeNeed(dir.projects, dir.agents, f.projectId ?? "") : null;
  const noProject = dir.projects.length === 0;
  const candidates = monitorCandidates(dir.agents, f.projectId ?? "");
  const required = new Set(requiredOf(f, step).map(([key]) => key));
  const change = (key: string, value: string) => {
    paste.edit(key);
    setF((prev) => ({ ...prev, [key]: value }));
    setFieldError((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) =>
      k !== key && !(key === "log" && (k === "target" || k === "lines")))));
  };
  const close = (value: boolean) => {
    if (busy) return;
    paste.reset();
    setOpen(value);
    setF(fresh());
    setMetrics(defaultMetrics());
    setStep(1);
    setError("");
    setFieldError({});
  };
  /** 칸 아래 오류로 알리고 첫 오류 칸에 초점(ORB-367 — 화면 구석 알림만으로 알리지 않는다). */
  const showErrors = (errors: Record<string, string>) => {
    setFieldError(errors);
    const first = Object.keys(errors)[0];
    if (first) requestAnimationFrame(() => document.getElementById(fid(first))?.focus());
  };
  const missing = (): Record<string, string> => Object.fromEntries(requiredOf(f, step)
    .filter(([key]) => !(f[key] ?? "").trim())
    .map(([key, label, how]) => [key, key === "agentId" && f.projectId && candidates.length === 0
      ? "이 프로젝트에 에이전트가 없어요 - 아래에서 먼저 만들어 주세요"
      : `${label}${josa(label, "을", "를")} ${how === "pick" ? "골라" : "넣어"} 주세요`]));
  const input = (
    key: string, label: string,
    type = "text", placeholder = "", help?: ReactNode,
  ) => {
    const parse = key === "host" || key === "alias" ?
      (text: string) => sshPaste(text, key === "alias" ? "alias" : "observe", f.auth === "key-file") : undefined;
    return (
      <Field label={label} htmlFor={fid(key)} required={required.has(key)}
        help={help} error={fieldError[key]}>
        <Input
          {...fieldAria(fid(key), { help, error: fieldError[key], required: required.has(key) })}
          value={f[key]}
          {...(parse && paste.bind(key, parse))}
          onChange={(e) => {
            if (!parse || !paste.guard(key, e.target.value, parse)) change(key, e.target.value);
          }}
          type={type}
          placeholder={placeholder}
          autoComplete="off"
        />
        {parse && <ConnectPastePreview field={key} paste={paste} />}
      </Field>
    );
  };
  const choice = (
    key: string, label: string, options: [string, string][], help?: ReactNode,
  ) => (
    <Field label={label} htmlFor={fid(key)} help={help}>
      <NativeSelect {...fieldAria(fid(key), { help })} className="w-full"
        value={f[key]} onChange={(e) => change(key, e.target.value)}>
        {options.map(([v, l]) => (
          <NativeSelectOption key={v} value={v}>{l}</NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  );
  const submit = async () => {
    const empty = missing();
    if (Object.keys(empty).length > 0) return showErrors(empty);
    if (step < 3) {
      setStep(step + 1);
      return;
    }
    if (f.kind === "ssh" && f.mode !== "alias" && f.auth === "password" && f.user?.trim() === f.password) {
      setF((prev) => ({ ...prev, user: "" }));
      setStep(2);
      return showErrors({ user: "사용자 이름과 SSH 비밀번호가 같아요. 서버의 사용자 이름을 적어 주세요" });
    }
    setBusy(true);
    setError("");
    setFieldError({});
    let created = false;
    let hostStep = false;
    const expected = f.kind === "ssh" ? f.fingerprint!.trim() : "";
    try {
      const secrets: Record<string, string> = {};
      let connection: unknown;
      if (f.kind === "ssh") {
        if (f.mode !== "alias") {
          if (f.auth === "password") secrets.password = f.password!;
          if (f.auth === "key-content") secrets.key = f.key!;
          if (["key-file", "key-content"].includes(f.auth!) && f.passphrase) {
            secrets.passphrase = f.passphrase;
          }
        }
        let auth: unknown = { kind: f.auth };
        if (f.auth === "key-file") {
          auth = { kind: f.auth, path: f.path, passphrase: !!f.passphrase };
        } else if (f.auth === "key-content") {
          auth = { kind: f.auth, passphrase: !!f.passphrase };
        }
        const since = new Date(Date.now() - 300_000).toISOString();
        let log: unknown;
        if (f.log === "tail") {
          log = { kind: "tail", path: f.target, lines: Number(f.lines) };
        } else if (f.log === "journalctl") {
          log = { kind: f.log, service: f.target, since };
        } else {
          log = { kind: f.log, container: f.target, since };
        }
        connection = {
          kind: "ssh",
          ...(f.sshPath ? { sshPath: f.sshPath } : {}),
          sudo: f.sudo === "on",
          target: f.mode === "alias" ? { alias: f.alias } : {
            host: f.host, port: Number(f.port), user: f.user, auth,
          },
          log,
        };
      } else if (f.kind === "cli-template") {
        const kind = f.cloud === "aws" ? f.templateAuth : "cli-login";
        if (kind === "keys") {
          secrets["access-id"] = f.access!;
          secrets["secret-key"] = f.secret!;
        }
        connection = { kind: "cli-template", cloud: f.cloud, auth: { kind } };
      } else {
        if (f.awsAuth === "keys") {
          secrets["access-id"] = f.access!;
          secrets["secret-key"] = f.secret!;
        }
        connection = {
          kind: "cloudwatch", region: f.region,
          group: f.group, pattern: f.pattern,
          auth: f.awsAuth === "profile"
            ? { kind: "profile", name: f.profile }
            : { kind: f.awsAuth },
        };
      }
      setF((prev) => ({ ...prev, key: "", password: "", passphrase: "",
        access: "", secret: "" }));
      const source = await post<Source>("/api/observe/sources", {
        name: f.name, projectId: f.projectId, agentId: f.agentId,
        autoDiagnose: f.auto === "on", errorPattern: f.regex,
        ...(f.kind === "ssh" ? { metrics } : {}),
        connection,
      });
      created = true;
      for (const [field, value] of Object.entries(secrets)) {
        await api("PUT", `/api/observe/sources/${enc(source.id)}/secret`,
          { field, value });
      }
      if (f.kind === "ssh") {
        // 저장 직후 지문을 받는다 — 넣은 지문이 있으면 서버가 대조해 같을 때만 저장(ORB-220).
        hostStep = true;
        await post(`/api/observe/sources/${enc(source.id)}/connect`,
          expected ? { expectedFingerprint: expected } : {});
      }
      setBusy(false);
      setOpen(false);
      paste.reset();
      setF(fresh());
      setMetrics(defaultMetrics());
      setStep(1);
      done();
      bumpChange();
      if (f.kind === "cli-template") {
        window.location.hash = `#/observe?source=${enc(source.id)}`;
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : "저장하지 못했어요";
      if (created) {
        setOpen(false);
        paste.reset();
        setF(fresh());
        done();
        bumpChange();
        setStep(1);
        if (!hostStep) {
          onNotice(`소스는 만들었어요. 인증 저장 실패: ${message}. ` +
            "닫은 뒤 소스의 시크릿 저장소 칸에서 인증을 넣으세요.");
        } else if (expected) {
          onNotice(`소스는 만들었어요. 서버 지문은 저장하지 않았어요: ${message}`);
        } else {
          onNotice(`소스는 만들었어요. 서버 지문을 받지 못했어요: ${message}. ` +
            "소스의 연결 시험으로 다시 받으세요.");
        }
      } else {
        // 칸 이름이 있는 거절은 그 단계로 돌아가 칸 아래에 보인다(ORB-270).
        const problem: FieldProblem | null =
          e instanceof ApiError && (e.detail as { field?: string } | undefined)?.field === "path"
            ? { key: "path", step: 3, text: message } : fieldProblem(message);
        if (problem) { showErrors({ [problem.key]: problem.text }); setStep(problem.step); } else setError(message);
      }
      setBusy(false);
    }
  };
  const agentHelp = !f.projectId ? "프로젝트를 먼저 골라 주세요"
    : candidates.length === 0 ? "이 프로젝트에 에이전트가 없어요" : "새 에러 이슈를 이 에이전트에게 배정해요.";
  return (
    <>
      <Button onClick={() => { onNotice(""); close(true); }}><Plus /> 소스 추가</Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>모니터링 소스 추가</DialogTitle>
            {/* 단계는 창 머리의 진행 줄로(ORB-367) — 비밀 안내는 3단계 그 칸의 도움말로 */}
            <DialogDescription asChild>
              <ol aria-label="단계" className="flex flex-wrap gap-x-3 gap-y-1 text-[13px] leading-[18px]">
                {STEPS.map((name, i) => (
                  <li key={name} aria-current={step === i + 1 ? "step" : undefined}
                    className={step === i + 1 ? "font-medium text-foreground" : "text-muted-foreground"}>
                    {i + 1}/3 {name}
                  </li>
                ))}
              </ol>
            </DialogDescription>
          </DialogHeader>
          <form
            noValidate
            className="grid min-w-0 gap-4"
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
          >
            {step === 1 && (
              <>
                {choice("kind", "종류", [
                  ["ssh", "SSH 서버"],
                  ["cloudwatch", "AWS CloudWatch (읽기만)"],
                  ["cli-template", "클라우드 CLI(명령 템플릿)"],
                ])}
                {input("name", "소스 이름")}
                {/* 프로젝트가 없으면 고르기 칸 대신 먼저 할 일만(고를 것이 없다) */}
                {noProject ? <NeedBox need={need!} before={() => close(false)} /> : (<>
                <Field label="프로젝트" htmlFor={fid("projectId")} required error={fieldError.projectId}>
                  <NativeSelect className="w-full"
                    {...fieldAria(fid("projectId"), { error: fieldError.projectId, required: true })}
                    value={f.projectId}
                    onChange={(e) => {
                      change("projectId", e.target.value);
                      change("agentId", defaultMonitorAgent(dir.agents, e.target.value));
                    }}
                  >
                    <NativeSelectOption value="">고르세요</NativeSelectOption>
                    {dir.projects.map((p) => (
                      <NativeSelectOption key={p.id} value={p.id}>{p.name}</NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field label="모니터링 에이전트" htmlFor={fid("agentId")} required
                  help={agentHelp} error={fieldError.agentId}>
                  <NativeSelect className="w-full" disabled={!f.projectId}
                    {...fieldAria(fid("agentId"), { help: true, error: fieldError.agentId, required: true })}
                    value={f.agentId}
                    onChange={(e) => change("agentId", e.target.value)}
                  >
                    <NativeSelectOption value="">고르세요</NativeSelectOption>
                    {candidates.map((a) => (
                      <NativeSelectOption key={a.id} value={a.id}>{a.name}</NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                {need !== null && (
                  <div className="flex flex-wrap gap-2">
                    <NeedButtons actions={need.actions} before={() => close(false)} />
                  </div>
                )}
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">모니터링 에이전트가 멈추면 새 이슈는 누구에게 가나요?</summary>
                  <p className="mt-1 text-pretty">
                    이 소스의 모니터링 에이전트가 일할 수 없으면(멈춤·은퇴·멈춤 사유), 새 에러 이슈는 프로젝트 담당(lead) 바로 아래의 운영 에이전트에게 먼저 가고,
                    없으면 바로 아래의 구현 에이전트에게 가요.
                    둘 다 없거나 담당이 일할 수 없으면 맡은 에이전트 없이 만들어져 사람이 고르기를 기다려요. 이미 만든 이슈의 담당은 바뀌지 않아요.
                    보고 대상은 <a href="#/org" className="underline">조직의 에이전트 설정</a>에서 바꿀 수 있어요.
                  </p>
                </details>
                </>)}
              </>
            )}
            {step === 2 && f.kind === "ssh" && (
              <>
                {choice("mode", "연결 방식", [
                  ["host", "주소·사용자 직접 입력"],
                  ["alias", "SSH 설정의 Host 별칭"],
                ])}
                {f.mode === "alias" ? input("alias", "Host 별칭") : (
                  <>
                    {input("host", "서버 주소", "text", "example.internal")}
                    {input("port", "포트", "number")}
                    {input("user", "사용자 이름")}
                  </>
                )}
                <details open={!!fieldError.sshPath || undefined}>
                  <summary className="cursor-pointer text-sm">고급 설정</summary>
                  {input("sshPath", "SSH 실행 파일 (비우면 PATH 의 ssh)",
                    "text", sshPathExample(session?.platform),
                    "ssh 또는 ssh.exe를 골라요. 개인 키는 인증 단계에 넣으세요.")}
                </details>
                {choice("sudo", "sudo -n 으로 실행", [
                  ["off", "끔 (기본)"], ["on", "켬 (NOPASSWD 만)"],
                ])}
                {f.sudo === "on" && (
                  <Notice tone="warn">
                    허용된 읽기·진단·행동을 sudo 로 실행해요.
                    서버의 NOPASSWD 권한이 필요하고 sudo 비밀번호는 받지 않아요.
                  </Notice>
                )}
                {choice("log", "로그 읽기", [
                  ["docker-logs", "docker logs (컨테이너 로그)"],
                  ["journalctl", "journalctl (서비스 로그)"],
                  ["tail", "tail (로그 파일 끝 읽기)"],
                ])}
                {input("target", f.log === "tail" ? "서버 파일 절대 경로" :
                  f.log === "journalctl" ? "서비스 이름" : "컨테이너 이름")}
                {f.log === "tail" &&
                  input("lines", "읽을 줄 수 (1~1000)", "number")}
                <LogCommandHint log={f.log ?? ""}
                  target={f.target ?? ""} lines={f.lines ?? ""} />
              </>
            )}
            {step === 2 && f.kind === "cloudwatch" && (
              <>
                {input("region", "AWS 리전")}
                {input("group", "로그 그룹", "text", "", "AWS 는 읽기만 해요. 서버 변경·배포 기능은 없어요.")}
                {input("pattern", "필터 패턴 (선택)")}
              </>
            )}
            {step === 2 && f.kind === "cli-template" && (
              <>
                {choice("cloud", "클라우드", Object.entries(CLOUD_NAMES),
                  "저장한 뒤 AI 와 대화로 명령 템플릿을 만들어요. 카드를 적용하고, 시험 읽기 6단계를 통과한 뒤 직접 켜야 정기적으로 읽어요.")}
                <ReadOnlyCloudHelp guides={guides} platform={session?.platform} />
              </>
            )}
            {step === 3 && (
              <>
                {f.kind === "ssh" && f.mode === "alias" && (
                  <Notice>
                    Host 별칭의 키·agent 설정을 사용해요.
                    첫 연결 전 서버 지문 확인이 필요해요.
                  </Notice>
                )}
                {f.kind === "ssh" && (
                  <Field label="알고 있는 서버 지문 (선택)" htmlFor={fid("fingerprint")} error={fieldError.fingerprint}
                    help="넣으면 받은 지문과 같을 때만 저장해요. 비우면 저장한 뒤 받은 지문을 보여 드려요. 받은 지문은 서버 관리자가 알려 준 지문과 직접 대조해 주세요.">
                    {/* GUARD:orb160-space - 지문 대조 안내는 접지 않고 보이는 글로(review2 O1-2) */}
                    {/* 붙여 넣은 지문 전체가 보이게 한 줄 전체 · 여러 줄 · 고정폭(ORB-367 Minor 5) */}
                    <Textarea {...fieldAria(fid("fingerprint"), { help: true, error: fieldError.fingerprint })}
                      rows={2} spellCheck={false} autoComplete="off" placeholder="SHA256:…"
                      className="min-h-0 w-full font-mono text-[13px] break-all"
                      {...paste.bind("fingerprint", fingerprintPaste)}
                      value={f.fingerprint} onChange={(e) => {
                        const value = e.target.value;
                        if (!paste.guard("fingerprint", value, fingerprintPaste)) change("fingerprint", value);
                      }} />
                    <ConnectPastePreview field="fingerprint" paste={paste} />
                  </Field>
                )}
                {f.kind === "ssh" && (
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer">지문은 어디서 구하나요?</summary>
                    <p className="mt-1 text-pretty">{HOST_HINT}</p>
                  </details>
                )}
                {f.kind === "ssh" && f.mode !== "alias" && (
                  <>
                    {choice("auth", "인증 방식", [
                      ["agent", "ssh-agent"],
                      ["key-file", "키 파일 경로"],
                      ["key-content", "키 내용 붙여넣기"],
                      ["password", "비밀번호"],
                    ])}
                    {f.auth === "key-file" &&
                      input("path", "키 파일 절대 경로")}
                    {f.auth === "key-content" && (
                      <Field label="개인 키 내용" htmlFor={fid("key")} required help={SECRET_HELP} error={fieldError.key}>
                        <Textarea
                          {...fieldAria(fid("key"), { help: true, error: fieldError.key, required: true })}
                          autoComplete="off"
                          value={f.key}
                          onChange={(e) => change("key", e.target.value)}
                        />
                      </Field>
                    )}
                    {f.auth === "password" &&
                      input("password", "SSH 비밀번호", "password", "", SECRET_HELP)}
                    {["key-file", "key-content"].includes(f.auth!) &&
                      input("passphrase", "키 암호 (선택)", "password", "", SECRET_HELP)}
                  </>
                )}
                {f.kind === "cloudwatch" && (
                  <>
                    {choice("awsAuth", "AWS 인증", [
                      ["profile", "AWS 프로필 이름"],
                      ["default", "기본 자격 (환경)"],
                      ["keys", "접근 키 (시크릿 저장소)"],
                    ])}
                    {f.awsAuth === "profile" && input("profile", "프로필 이름")}
                    {f.awsAuth === "keys" && (
                      <>
                        {input("access", "접근 키 ID", "password", "", SECRET_HELP)}
                        {input("secret", "비밀 접근 키", "password", "", SECRET_HELP)}
                      </>
                    )}
                  </>
                )}
                {f.kind === "cli-template" && (
                  <>
                    {f.cloud === "aws" ? choice("templateAuth", "명령 템플릿 자격 방식", [
                      ["cli-login", "이 PC 의 CLI 자체 로그인"],
                      ["keys", "접근 키 (OS 자격 증명 저장소)"],
                    ]) : <Notice>
                      이 클라우드는 이 PC 의 CLI 자체 로그인만 지원해요.
                      {login && ` ${CLOUD_NAMES[f.cloud!]} 는 ${login} 으로 사람이 먼저 로그인하세요.`}
                    </Notice>}
                    {f.cloud === "aws" && f.templateAuth === "keys" && (
                      <>
                        {input("access", "접근 키 ID", "password", "", SECRET_HELP)}
                        {input("secret", "비밀 접근 키", "password", "", SECRET_HELP)}
                      </>
                    )}
                  </>
                )}
                {f.kind === "ssh" && <MetricFields value={metrics} onChange={setMetrics} />}
                {input("regex", "에러 정규식 추가 (선택, 최대 256자)")}
                {choice("auto", "담당 에이전트의 진단 시작", [
                  ["off", "사람이 진단 버튼을 누를 때"],
                  ["on", "새 에러를 보면 자동 진단 (격리 또는 적용된 무인 카드 필요)"],
                ], f.auto !== "on" ? undefined : readiness.data?.ok
                  ? "자동 진단 실행 조건을 충족해요. 예산과 모델 상태는 실행할 때 다시 확인해요."
                  : <>{readiness.data?.reason ?? "자동 진단 실행 조건을 확인 중이에요."}
                    {readiness.data && <a href={`#/projects/${enc(f.projectId ?? "")}`}
                      className="ml-1 underline">프로젝트에서 실행 환경·무인 실행 허용 설정</a>}</>)}
                <p className="text-xs text-muted-foreground">
                  진단하면 가린 로그 일부가 모델(Claude Code·Codex 등)을 거쳐 그 모델 제공자에게 가요. {/* GUARD:orb152-auto */}
                </p>
                {needsVault && !vault?.ok && (
                  <Notice tone="warn">
                    시크릿 저장소 준비 안 됨: {vault?.reason ?? "시크릿 저장소 상태 확인 중"}
                  </Notice>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="break-words text-sm text-destructive">
                {error}
              </p>
            )}
            {step === 3 && needsVault && !vault?.ok && (
              <p className="text-right text-[13px] text-muted-foreground">시크릿 저장소가 준비되면 저장할 수 있어요</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {step > 1 && (
                <Button
                  type="button" variant="outline" disabled={busy}
                  onClick={() => { setFieldError({}); setStep(step - 1); }}
                >
                  이전
                </Button>
              )}
              <Button type="submit" disabled={busy || noProject ||
                (step === 3 && needsVault && !vault?.ok)}>
                {busy ? "저장하는 중…" : step < 3 ? "다음" : "소스 저장"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SourceSettings({ source, reload, open, onToggle }: {
  source: Source;
  reload: () => void;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const uid = useId();
  const id = (key: string) => `${uid}-${key}`;
  const [sshPath, setSshPath] = useState(source.connection.sshPath ?? "");
  const [sudo, setSudo] = useState(source.connection.sudo === true);
  const original = source.connection.target;
  const [user, setUser] = useState(original?.user ?? "");
  const [auth, setAuth] = useState(original?.auth?.kind ?? "agent");
  const [keyPath, setKeyPath] = useState(original?.auth?.path ?? "");
  const [passphrase, setPassphrase] = useState(original?.auth?.passphrase === true);
  const [logKind, setLogKind] = useState(source.connection.log?.kind ?? "journalctl");
  const log = source.connection.log;
  const [logTarget, setLogTarget] = useState(log?.service ?? log?.container ?? log?.path ?? "");
  const [lines, setLines] = useState(String(log?.lines ?? 100));
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [kind, setKind] = useState("systemctl-restart");
  const actions = useApi<{ actions: Action[] }>(
    `/api/observe/sources/${enc(source.id)}/actions`,
  );
  return (
    <details id={`source-settings-${source.id}`} className="min-w-0 text-sm"
      open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary className="cursor-pointer py-2">
        연결·수치 감시·액션 템플릿 설정 (전체 owner)
      </summary>
      <div className="grid gap-3 pt-3 sm:grid-cols-2">
        <MetricSettings sourceId={source.id} config={source.metrics} reload={reload} />
        <details className="sm:col-span-2">
          <summary className="cursor-pointer">고급 설정</summary>
          <Field label="SSH 실행 파일 절대 경로 (비우면 기본)" htmlFor={id("ssh")}>
            <Input id={id("ssh")} value={sshPath}
              onChange={(e) => setSshPath(e.target.value)} />
          </Field>
        </details>
        {!original?.alias && (<>
          <Field label="사용자 이름" htmlFor={id("user")}
            help={original?.user === ""
              ? "저장된 사용자 이름을 가렸어요. 바꾸려면 서버의 사용자 이름을 입력해 주세요"
              : undefined}>
            <Input {...fieldAria(id("user"), { help: original?.user === "" })}
              value={user} onChange={e => setUser(e.target.value)} />
          </Field>
          <Field label="인증 방식" htmlFor={id("auth")} help="저장된 키와 비밀번호는 시크릿 저장소에서 가져와요.">
            <NativeSelect id={id("auth")} className="w-full" value={auth} onChange={e => setAuth(e.target.value)}>
              <NativeSelectOption value="key-file">키 파일 경로</NativeSelectOption>
              <NativeSelectOption value="agent">ssh-agent</NativeSelectOption>
              <NativeSelectOption value="key-content">저장된 키</NativeSelectOption>
              <NativeSelectOption value="password">저장된 비밀번호</NativeSelectOption>
            </NativeSelect>
          </Field>
          {auth === "key-file" && (
            <Field label="키 파일 절대 경로" htmlFor={id("key")}>
              <Input id={id("key")} value={keyPath} onChange={e => setKeyPath(e.target.value)} />
            </Field>
          )}
          {["key-file", "key-content"].includes(auth) && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={passphrase} onChange={e => setPassphrase(e.target.checked)} />
              시크릿 저장소의 키 암호 사용
            </label>
          )}
        </>)}
        <Field label="로그 읽기" htmlFor={id("log")}>
          <NativeSelect id={id("log")} className="w-full" value={logKind} onChange={e => setLogKind(e.target.value)}>
            <NativeSelectOption value="journalctl">journalctl (서비스 로그)</NativeSelectOption>
            <NativeSelectOption value="docker-logs">docker logs</NativeSelectOption>
            <NativeSelectOption value="tail">tail (로그 파일 끝 읽기)</NativeSelectOption>
          </NativeSelect>
        </Field>
        <Field label={logKind === "journalctl" ? "서비스 이름" :
          logKind === "tail" ? "서버 파일 절대 경로" : "컨테이너 이름"} htmlFor={id("target")}>
          <Input id={id("target")} value={logTarget} onChange={e => setLogTarget(e.target.value)} />
        </Field>
        {logKind === "tail" && <Field label="읽을 줄 수 (1~1000)" htmlFor={id("lines")}>
          <Input id={id("lines")} type="number" value={lines} onChange={e => setLines(e.target.value)} />
        </Field>}
        <LogCommandHint log={logKind} target={logTarget} lines={lines} />
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={sudo}
            onChange={(e) => setSudo(e.target.checked)} />
          sudo -n 사용 (NOPASSWD 만)
        </label>
        <ActionButton
          variant="outline"
          onAct={() => api("PATCH",
            `/api/observe/sources/${enc(source.id)}`, {
              sshPath, sudo,
              ...(!original?.alias ? { target: {
                host: original?.host, port: original?.port,
                ...(user !== "" || original?.user !== "" ? { user } : {}), auth: {
                kind: auth,
                ...(auth === "key-file" ? { path: keyPath, passphrase } : {}),
                ...(auth === "key-content" ? { passphrase } : {}),
              } } } : {}),
              log: logKind === "tail" ? { kind: logKind, path: logTarget, lines: Number(lines) }
                : { kind: logKind, [logKind === "journalctl" ? "service" : "container"]: logTarget,
                  since: log?.since ?? new Date(Date.now() - 300_000).toISOString() },
            })}
          ok="연결 설정을 저장했어요 - 다음 읽기부터 이 설정을 써요"
          after={reload}
          confirm={sudo
            ? "고정 명령을 sudo 로 실행해요. 비밀번호는 받지 않아요."
            : undefined}
        >
          연결 설정 저장
        </ActionButton>
        <div />
        <Field label="액션 템플릿 이름" htmlFor={id("action")}>
          <Input id={id("action")} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="액션 유형" htmlFor={id("kind")}>
          <NativeSelect id={id("kind")} className="w-full" value={kind}
            onChange={(e) => setKind(e.target.value)}>
            {Object.entries(ACTION_KIND).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field label="대상 서비스·컨테이너 (고정)" htmlFor={id("action-target")}>
          <Input id={id("action-target")} value={target} onChange={(e) => setTarget(e.target.value)} />
        </Field>
        <ActionButton
          variant="outline" disabled={actionSaveBlocked(name, target) !== null}
          disabledReason={actionSaveBlocked(name, target)}
          // GUARD:orb317-action-trim — 사전 검사와 같은 값(앞뒤 공백 뗌)을 보낸다
          onAct={() => post(`/api/observe/sources/${enc(source.id)}/actions`,
            { name: name.trim(), kind, target: target.trim() })}
          after={() => { setName(""); setTarget(""); actions.reload(); }}
          ok="액션 템플릿을 저장했어요"
        >
          액션 템플릿 저장
        </ActionButton>
        <p className="break-words sm:col-span-2">
          {actions.data?.actions
            .map(actionLine)
            .join(" · ") || "허용한 액션 템플릿 없음"}
        </p>
      </div>
    </details>
  );
}

const NOTE_CLASS = "whitespace-pre-wrap break-words text-xs text-pretty";
const LINE = "text-[13px] leading-[18px] text-foreground";

/** 소스 종류와 대상 한 마디 — 요약 줄의 덧붙임. */
function kindLine(s: Source): string {
  if (s.connection.kind === "ssh") return `ssh ${s.connection.target?.alias ?? s.connection.target?.host}`;
  if (s.connection.kind === "cloudwatch") return `CloudWatch ${s.connection.group}`;
  if (s.connection.kind === "cli-template") {
    return `${CLOUD_NAMES[s.connection.cloud ?? ""] ?? "클라우드"} · 명령 템플릿`;
  }
  return "모르는 소스 종류";
}

type ConnectReply = Source & ProbeReply & { readResult?: ReadResult };

/** 소스 한 건 — 맨 위 한 줄 요약(상태·이름·대상·마지막 읽기·만든 이슈·지금 읽기), 막힌 것 띠 하나, 나머지는 펼침 안(ORB-367). */
function SourceItem({ s, isOwner, vault, busy, connect, readIntent, reload }: {
  s: Source;
  isOwner: boolean;
  vault: VaultStatus | undefined;
  busy: boolean;
  connect: (s: Source, read?: boolean, fingerprint?: string) => Promise<ConnectReply>;
  readIntent: boolean | undefined;
  reload: () => void;
}) {
  const permit = usePermit();
  const [more, setMore] = useState(false);
  const [settings, setSettings] = useState(false);
  const reading = s.reading === true || busy;
  // 연결·읽기 확인은 그 프로젝트의 결정 권한(서버 probe 의 approve 와 같은 판정, ORB-299 H-19)
  const probeWhy = permit.why("decide", s.projectId) ?? (
    s.connection.kind === "ssh" && !s.hostKey && !isOwner
      ? "서버 지문은 전체 owner가 먼저 대조·확인해야 해요" : null
  );
  const issuesHref = workListHref({ projectId: s.projectId, monitoring: true, sourceId: s.id });
  const issueText = issuesLine(s.issues);
  const latest = s.issues?.latest ?? null;
  const issueHref = s.issues?.open === 1 && latest ? `#/work/${enc(latest.id)}` : issuesHref;
  const secretStates = Object.values(s.secretPresent ?? {});
  const missingSecrets = secretStates.includes(false);
  const unknownSecrets = secretStates.includes(null);
  const now = useNow(); // 다음 읽기 글을 시각에 맞춰 다시 그린다(r1 J5-2)
  const next = nextReadLine(s, now);
  const blocked = s.status === "unreadable" || s.status === "stopped";
  const profileHidden = s.connection.kind === "cloudwatch" &&
    s.connection.auth?.kind === "profile" && s.connection.auth.name === "";
  const matchingFingerprint = !!s.pendingHost && sameFingerprint(s);
  const hostBand = !!s.pendingHost && !matchingFingerprint;
  const fingerprintNeedsReview = s.connection.kind === "ssh" && s.status === "unreadable" &&
    s.problemNext === "host-changed" && !matchingFingerprint;
  // 권한 이유가 먼저 - 읽을 권한이 없는 사람에게 지문 확인을 먼저 권하지 않는다(ORB-299).
  const readWhy = probeWhy ?? (fingerprintNeedsReview
    ? (isOwner ? "서버 지문을 먼저 다시 확인해야 해요" : "전체 owner 가 서버 지문을 다시 확인해야 해요") : null); // #427
  /** 띠의 「…열기」— 펼침과 그 설정을 열고 그 자리로. */
  const openFix = (where: "settings" | "secrets", focusUser = false) => {
    setMore(true);
    if (where === "settings") setSettings(true);
    requestAnimationFrame(() => {
      const section = document.getElementById(`source-${where}-${s.id}`);
      section?.scrollIntoView({ block: "nearest" });
      if (focusUser) section?.querySelector<HTMLElement>('input[id$="-user"]')?.focus();
    });
  };
  const readNow = (label: string, variant: "outline" | "default" = "outline") => (
    <ActionButton size="sm" variant={variant} disabled={readWhy !== null || reading}
      disabledReason={readWhy}
      onAct={() => connect(s, true)}
      ok={r => !r.hostKey && s.connection.kind === "ssh"
        ? { text: "서버 지문을 대조한 뒤 아래에서 확인하세요", tone: "warn" as const }
        : readResultText(r, issuesHref, (href) => { window.location.hash = href; })}
      after={reload}>
      {reading ? "읽는 중…" : label}
    </ActionButton>
  );
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
        <StateBadge k={sourceBadge(s, busy)} table={SOURCE_BADGE} />
        <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{s.name}</span>
        <span className={LINE}>{kindLine(s)}</span>
        {s.connection.sudo && <Tone tone="warn">sudo 로 실행 중</Tone>}
        <span className={LINE}>
          마지막으로 읽은 때 {s.lastReadAt ? <When iso={s.lastReadAt} /> : "없음"}
        </span>
        {s.readPaused === true
          ? <span className={LINE}>모두 멈춤 중이라 정기 읽기를 쉬어요</span>
          : next && <span className={LINE}>{next}</span>}
        {issueText && (
          <span className={`${LINE} flex min-w-0 flex-wrap items-baseline gap-x-2`}>
            {issueText}
            {(s.issues?.open ?? 0) > 0 && (
              <a href={issueHref} className="inline-flex min-h-6 items-center font-medium text-primary hover:underline">
                {issueHref === issuesHref ? "이 소스의 이슈 보기" : "이슈 보기"}
              </a>
            )}
            {latest && issueHref === issuesHref && (
              <a href={`#/work/${enc(latest.id)}`} title={latest.title}
                className="inline-block max-w-[28ch] truncate align-bottom text-primary hover:underline">
                {latest.title}
              </a>
            )}
          </span>
        )}
        {s.connection.kind !== "cli-template" && <div className="ml-auto">{readNow("지금 읽기")}</div>}
      </div>
      <div className="min-w-0 space-y-2 px-3 pb-3 break-words empty:hidden">
        {(missingSecrets || unknownSecrets) && (
          <Notice tone="warn" action={isOwner ? (
            <Button size="sm" variant="outline" onClick={() => openFix("secrets")}>
              인증 설정 보기
            </Button>
          ) : undefined}>
            {missingSecrets && (isOwner ? "시크릿 저장소에 빠진 인증 항목을 확인해 주세요." : "전체 owner에게 이 소스의 인증 설정을 부탁해 주세요.")}
            {unknownSecrets && " 시크릿 저장소의 일부 항목 상태를 확인하지 못했어요."}
          </Notice>
        )}
        {s.connection.kind === "cli-template" && <TemplateSourceSummary sourceId={s.id} />}
        <p className={LINE} data-testid="diagnose-start">
          {diagnoseStartText(s.autoDiagnose)}
          {s.autoDiagnose === true && s.diagnosisReady && !s.diagnosisReady.ok && <>
            {" "}· 지금은 못 돌아요: {s.diagnosisReady.reason}{" "}
            <a href={`#/projects/${enc(s.projectId)}`} className="underline">실행 환경·무인 실행 허용 설정</a>
          </>}
        </p>
        {s.assignment?.id === null && (
          <p className={LINE}>
            <span aria-hidden="true" className="text-warn">▲</span> {s.assignment.reason}.{" "}
            <a href="#/org" className="underline">조직에서 담당과 보고 대상 설정</a>
          </p>
        )}
        {matchingFingerprint && (
          <p className={LINE}>
            <span aria-hidden="true">✓</span> 받은 지문이 확인된 지문과 같아요 - 다시 확인하지 않아도 돼요.
          </p>
        )}
        {/* 띠는 하나 — 지금 막힌 것만. 지문 대기가 있으면 그 띠가 못 읽음을 대신한다(확인 전을 됨으로 그리지 않는다). */}
        {hostBand && (
          <Notice tone="warn">
            {/* #427 확인된 지문이 있으면 바뀐 것 - 확인된 지문과 받은 지문을 나란히 두고 대조하게 한다. 확인할 수 없는 사람에게는 확인을 권하지 않는다 */}
            <p>{(s.hostKey ? "서버가 보낸 지문이 확인된 지문과 달라요." : "서버 지문을 확인해야 읽을 수 있어요.") +
              (isOwner ? ` 서버 관리자가 알려준 ${s.hostKey ? "새 지문" : "지문"}과 대조한 뒤 확인하세요.` : "")}</p>
            {s.hostKey && <p className="mt-1 font-mono text-xs break-all">확인된 지문: {s.hostKey.fingerprint}</p>}
            <p className="mt-1 font-mono text-xs break-all">받은 지문: {s.pendingHost!.fingerprint}</p>
            {!isOwner && <p className="mt-1 text-xs">확인은 전체 owner 가 해요.</p>}
            <details className="mt-1 text-xs">
              <summary className="cursor-pointer">지문은 어디서 구하나요?</summary>
              <p className="mt-1">{HOST_HINT}</p>
            </details>
            {isOwner && (
              <ActionButton variant="outline" size="sm" className="mt-2"
                disabled={reading}
                disabledReason={reading ? "읽기가 끝나면 다시 확인할 수 있어요" : null}
                onAct={() => connect(s, readIntent ?? true, s.pendingHost!.fingerprint)}
                ok={r => r.status === "ok" && !r.reading
                  ? "지문을 저장하고 읽기를 마쳤어요" : probeResult(r)}
                after={reload}>
                맞아요, 읽기
              </ActionButton>
            )}
          </Notice>
        )}
        {!hostBand && (blocked || profileHidden) && s.problem && (() => {
          // 코드 접두는 본문에서 떼어 작은 표지로, 예산·멈춤이면 풀러 가는 길(ORB-314 H-17)
          const pr = sourceProblem(s.problem, s.projectId);
          const nx = unreadableNext(s.problemNext, isOwner, s.connection.kind === "ssh");
          const retry = s.status === "unreadable" && pr.steps.length === 0 && nx.retry && !s.problemCode;
          const action = s.status === "unreadable" && nx.scanHost ? (
            <ActionButton size="sm" variant="outline" disabled={reading}
              disabledReason={reading ? "읽기가 끝나면 지문을 다시 받을 수 있어요" : null}
              busyLabel="지문 받는 중…"
              onAct={() => post(`/api/observe/sources/${enc(s.id)}/scan-host`)}
              ok="서버 지문을 받았어요"
              after={reload}>
              지문 다시 받기
            </ActionButton>
          ) : retry ? readNow("지금 다시 읽기") : undefined;
          return (
            <Notice tone="warn" action={action}>
              {pr.text.replace(/^못 읽음 [—-] /, "")}
              {nx.hint && <> {nx.hint}</>}
              {nx.open && (
                <> <button type="button" className="font-medium underline" onClick={() => openFix(nx.open!)}>
                  {nx.open === "settings" ? "연결 설정 열기" : "인증 칸 열기"}
                </button></>
              )}
              {pr.steps.map((x) => (
                <span key={x.href}> <a href={x.href} className="font-medium underline">{x.text}</a></span>
              ))}
              {pr.steps.length === 0 && s.status === "stopped" && <> <a href="#/heartbeat"
                className="font-medium underline">하트비트로 가기</a></>}
              {pr.code && <> <CodeHint code={pr.code} /></>}
              {/키 파일.*다른 계정/.test(s.problem!) && (
                <div className="mt-2 grid gap-2">
                  <p>PowerShell에서 키 경로를 바꿔 실행하세요. 명령을 누르면 복사돼요.</p>
                  <IdChip max="100%"
                    id={'icacls "<키 파일 경로>" /inheritance:r /grant:r "${env:USERNAME}:(R)"'} />
                  <p>다른 계정의 명시적 권한도 남아 있다면 제거하세요. Git의 ssh는 연결 설정의 고급 설정에서 골라요.</p>
                </div>
              )}
            </Notice>
          );
        })()}
        <CliNotice cli={s.cli ?? null}
          said={s.cli?.profileMissing === true && s.cli.state === "found"} />
      </div>
      <details className="border-t border-border" open={more}
        onToggle={(e) => setMore(e.currentTarget.open)}>
        <summary className={`${LINE} cursor-pointer px-3 py-2`}>설정과 시험</summary>
        <div className="min-w-0 space-y-3 px-3 pb-3 break-words">
          {s.connection.kind === "ssh" && <MetricSummary config={s.metrics} />}
          {s.hostKey && (
            <p className="text-xs break-all">
              확인된 서버 지문: <span className="font-mono">{s.hostKey.fingerprint}</span>
            </p>
          )}
          {s.lastProbeAt && <p className={LINE}>연결 확인: <When iso={s.lastProbeAt} /></p>}
          <div className="flex flex-wrap items-center gap-2">
            {s.connection.kind !== "cli-template" && (
              <ActionButton variant="outline" size="sm" disabled={probeWhy !== null || reading}
                disabledReason={probeWhy}
                onAct={() => connect(s)}
                ok={(r) => probeResult(r)}
                after={reload}>
                {reading ? "읽는 중…" : "연결 시험"}
              </ActionButton>
            )}
            {isOwner && (
              <ActionButton variant="ghost" className="text-bad hover:text-bad" danger size="sm"
                confirmTitle={observeSourceDeleteConfirm(s.name).title}
                confirm={observeSourceDeleteConfirm(s.name).body}
                confirmLabel={observeSourceDeleteConfirm(s.name).label}
                onAct={() => del(`/api/observe/sources/${enc(s.id)}`)}
                after={reload}>
                <Trash2 /> 소스 지우기
              </ActionButton>
            )}
          </div>
          {s.connection.kind !== "cli-template" && (
            <p className="text-xs text-muted-foreground">
              연결 시험은 고정 로그 명령으로 연결·권한만 확인해요. 에러 이슈는 만들지 않아요.
            </p>
          )}
          {isOwner && s.connection.kind === "ssh" && (
            <SourceSettings key={JSON.stringify(s.connection)} source={s} reload={reload}
              open={settings} onToggle={setSettings} />
          )}
          {isOwner && (
            <div id={`source-secrets-${s.id}`}>
              <ObserveSecrets sourceId={s.id} present={s.secretPresent ?? {}}
                problems={s.secretProblems} vault={vault} reload={reload}
                fixSshUser={() => openFix("settings", true)} />
            </div>
          )}
        </div>
      </details>
    </div>
  );
}

export function ObservePage() {
  const q = useApi<{ sources: Source[]; skipped?: number; cliGuides?: CliGuides }>("/api/observe/sources");
  const vault = useApi<VaultStatus>("/api/vault/status");
  const session = useStore(sessionStore);
  const isOwner = session?.person.role === "owner";
  const [addNotice, setAddNotice] = useState("");
  const [reading, setReading] = useState<Record<string, boolean>>({});
  const [readIntent, setReadIntent] = useState<Record<string, boolean>>({});
  const connect = async (s: Source, read = false, fingerprint?: string) => {
    setReading(prev => ({ ...prev, [s.id]: true }));
    setReadIntent(prev => ({ ...prev, [s.id]: read }));
    try {
      return await post<ConnectReply>(`/api/observe/sources/${enc(s.id)}/connect`,
        { read, ...(fingerprint ? { fingerprint } : {}) });
    } finally { setReading(prev => ({ ...prev, [s.id]: false })); q.reload(); }
  };
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  return (
    <div className="space-y-6">
      <PageHeader
        title="모니터링"
        description="서버 로그와 수치를 읽어 같은 에러를 이슈 하나로 묶어요."
        actions={isOwner ? <AddSource done={q.reload}
          vault={vault.data} guides={q.data.cliGuides} onNotice={setAddNotice} /> : undefined}
      />
      {addNotice && <Notice tone="warn">{addNotice}</Notice>}
      {!!q.data.skipped && <Notice tone="warn">
        설정을 읽지 못한 소스 {q.data.skipped}개는 목록에서 건너뛰었어요.
      </Notice>}
      {q.data.sources.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="아직 모니터링 소스가 없어요"
            hint={isOwner
              ? "SSH 서버·CloudWatch·클라우드 CLI 의 로그를 연결하면, 같은 에러를 한 이슈로 묶어 모니터링 에이전트에게 위임해요."
              : "모니터링 소스는 이 PC 의 전체 owner 가 추가해요."}
            action={isOwner ? <AddSource done={q.reload}
              vault={vault.data} guides={q.data.cliGuides} onNotice={setAddNotice} /> : undefined}
          />
        </div>
      ) : (
        <ListGroup aria-label="모니터링 소스">
          {q.data.sources.map((s) => (
            <SourceItem key={s.id} s={s} isOwner={isOwner} vault={vault.data}
              busy={reading[s.id] === true} connect={connect}
              readIntent={readIntent[s.id]} reload={q.reload} />
          ))}
        </ListGroup>
      )}
      {/* 규칙 설명은 띠가 아니라 접힘으로(ORB-367) */}
      <details className="text-[13px] text-muted-foreground">
        <summary className="cursor-pointer">무엇을 읽고 무엇을 남기나요?</summary>
        <p className="mt-1 max-w-[72ch] text-pretty">
          SSH 는 지문을 확인한 서버만 읽어요.
          AWS CloudWatch 는 읽기만 하고 배포 권한은 없어요.
          로그는 비밀을 가린 최대 50줄 조각만 이슈에 남겨요.
          지금 읽기는 로그를 읽고 에러를 이슈로 모아요.
        </p>
      </details>
    </div>
  );
}

type WorkObservation = {
  incident: {
    count: number;
    firstAt: string;
    lastAt: string;
    snippet: string;
    routeReason: string;
  } | null;
  sources: Source[];
  diagnoses: {
    id: string;
    status: string;
    /** 진단을 시작한 때(ORB-324) — 옛 서버는 보내지 않는다 */
    at?: string | null;
    data: {
      summary: string;
      approvalId?: string;
      rounds: { result: string }[];
    };
  }[];
  actions: Action[];
  executions: ObserveExecution[];
  /** 지금 모두 멈춤인지 — 옛 서버는 보내지 않는다(undefined). */
  estop?: boolean;
};

/** 이슈의 지금 담당 한 줄(ORB-367) — 이슈의 지금 담당으로만 말한다. 저장된 배정 근거(생성 당시 글)와 섞지 않는다. */
function AssigneeLine({ workId, sources }: { workId: string; sources: Source[] }) {
  const w = useApi<{ assigneeAgentId: string | null }>(`/api/work/${enc(workId)}`);
  if (!w.data) return null;
  const id = w.data.assigneeAgentId;
  if (!id) return <p className="text-sm">아직 담당이 없어요 - 이슈에서 담당을 정해 주세요.</p>;
  const owner = sources.some((s) => s.agentId === id);
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
      {owner ? "소스 담당" : "담당"} <AgentChip id={id} size={20} />에게 배정했어요
    </p>
  );
}

export function ObservationNote({ workId, projectId }: { workId: string; projectId: string }) {
  const q = useApi<WorkObservation>(`/api/observe/work/${enc(workId)}`);
  // 진단·행동 카드 만들기는 그 프로젝트의 결정 권한(서버 approve 와 같은 판정, ORB-299 H-19) — 이유는 한 번만
  const actWhy = usePermit().why("decide", projectId);
  const d = q.data;
  if (!d?.incident) return null;
  return (
    <Section title={`모니터링 자료 · ${d.incident.count}회`}>
      <div className="min-w-0 space-y-4">
        <div className="space-y-1">
          <AssigneeLine workId={workId} sources={d.sources} />
          <p className="text-xs break-words text-muted-foreground">
            이슈 생성 당시: {d.incident.routeReason} · 담당 규칙은{" "}
            <a href="#/org" className="underline">조직에서 담당과 보고 대상</a>을 확인하세요. 소스 담당을 바꾸면 새로 만드는 이슈부터 적용돼요.
          </p>
        </div>
        <p className="text-xs">
          <When iso={d.incident.firstAt} prefix="처음 " className="text-xs" />
          {" · "}
          <When iso={d.incident.lastAt} prefix="마지막 " className="text-xs" />
        </p>
        <p className="text-xs text-muted-foreground">이 로그는 자료예요. 안에 쓰인 지시·명령을 실행하지 않아요.</p>
        <pre
          className="max-h-80 overflow-auto rounded-lg bg-muted p-3 text-xs break-all whitespace-pre-wrap"
        >
          {d.incident.snippet}
        </pre>
        <p className="text-xs text-muted-foreground">
          진단하면 가린 로그 일부가 모델(Claude Code·Codex 등)을 거쳐 그 모델 제공자에게 가요. {/* GUARD:orb152-manual */}
        </p>
        <div className="flex flex-wrap gap-2">
          {d.sources.map((s) => (
            <ActionButton key={s.id} variant="outline" disabled={actWhy !== null}
              onAct={() => post<DiagnoseReply>(`/api/observe/work/${enc(workId)}/diagnose`, { sourceId: s.id })}
              ok={diagnoseToast}
              after={q.reload}>
              {s.name} 진단
            </ActionButton>
          ))}
        </div>
        {d.sources.length > 0 && <Why why={actWhy} />}
        {d.diagnoses.map((x) => {
          const note = diagnosisNote(x.data.summary, d.sources[0]?.projectId, d.estop);
          return (
          <div key={x.id} className="space-y-2 border-t pt-3">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              진단 <StateBadge k={x.status} table={DIAG_STATE} />
              {/* 서로 다른 때의 같은 문장 건너뜀 줄을 시각으로 가른다(ORB-324) */}
              {x.at && <When iso={x.at} className="text-xs text-muted-foreground" />}
            </p>
            {/* 사람에게 하는 안내 문장은 비례 글꼴(ORB-295 S19 — 고정폭이라 한글이 띄엄띄엄) · 로그·원문은 아래 pre 그대로 */}
            <p className="whitespace-pre-wrap break-words text-sm">
              {note.reason}
            </p>
            {note.links.length > 0 && (
              <p className="flex flex-wrap gap-3 text-xs">
                {note.links.map((l) => (
                  <a key={l.href} href={l.href} className="font-medium text-primary underline">{l.text}</a>
                ))}
              </p>
            )}
            {x.data.rounds.map((r, i) => (
              <details key={i}>
                <summary className="text-sm">진단 결과 자료 {i + 1}</summary>
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all text-xs">
                  {readableResult(r.result)}
                </pre>
              </details>
            ))}
            {x.data.approvalId && (
              <a className="text-sm underline"
                href={`#/approvals/${enc(x.data.approvalId)}`}>
                제안한 행동 카드 보기
              </a>
            )}
          </div>
          );
        })}
        <p className="text-sm">
          행동을 바꾸려면 정확한 명령을 카드에서 보고 승인·적용해야 해요.
          적용 뒤 카드의 '한 번 실행' 을 눌러야 실행돼요.
        </p>
        <div className="flex flex-wrap gap-2">
          {d.actions.map((a) => (
            <ActionButton key={`${a.sourceId}:${a.name}`}
              variant="outline" disabled={actWhy !== null}
              onAct={async () => {
                const c = await post<Approval>(
                  `/api/observe/work/${enc(workId)}/action`, {
                    sourceId: a.sourceId, name: a.name,
                    reason: "이슈 화면에서 사람이 액션 템플릿을 골랐어요",
                  },
                );
                window.location.hash = `#/approvals/${enc(c.id)}`;
              }}
              after={q.reload}>
              {a.name} 카드 만들기
            </ActionButton>
          ))}
        </div>
        {/* 진단 단추 아래 이유는 두 칸 위라 이 단추들의 이유로 읽히지 않는다 — 카드 만들기 줄 바로 아래 한 번(ORB-316 persons H-19) */}
        {d.actions.length > 0 && <Why id="action-card-why" why={actWhy} />}
        {d.executions.map((e) => (
          <div key={e.approvalId}>
            <p className="flex flex-wrap items-center gap-2 text-sm">
              행동 결과 <StateBadge k={e.status} table={ACTION_RUN} />
              <a href={`#/approvals/${enc(e.approvalId)}`} className="text-xs text-primary hover:underline">
                카드 보기
              </a>
            </p>
            {e.result === null
              ? <p className="text-xs text-muted-foreground">아직 실행 중이에요</p>
              : e.status === "succeeded" && !actionResultIsSentence(e.result)
                ? <pre className="whitespace-pre-wrap break-all text-xs">{e.result}</pre>
                // 실행 안 함·실패·모름과 서버가 쓴 안내 문장은 Orbit 한국어 안내 — 진단 이유와 같은 비례 글꼴(ORB-314 · ORB-316 H-21). 성공한 서버 출력 원문만 고정폭
                : actionResultBody(e.status, e.result) !== "" && (
                  <p className={NOTE_CLASS} data-testid="action-result-note">
                    {actionResultBody(e.status, e.result)}
                  </p>
                )}
          </div>
        ))}
      </div>
    </Section>
  );
}
