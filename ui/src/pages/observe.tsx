// 관측 원천 설정과 일감 자료(ORB-52).
import { useId, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  ACTION_KIND, actionLine, actionSaveBlocked, sameFingerprint,
} from "@/lib/observe-add";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  ActionButton, AgentChip, CodeHint, EmptyState, ErrorState, Field, ListGroup,
  Notice, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why, fieldAria,
} from "@/components/common";
import { KeyCommand } from "@/components/key-command";
import { LogCommandHint } from "@/components/log-command-hint";
import {
  MetricSettings, MetricSummary, UNSAVED_OBSERVE_CHANGES, useObserveSettings, type MetricConfig, type MetricState,
} from "@/components/observe-metrics";
import { observeSourceDeleteConfirm } from "@/lib/confirm";
import { OBSERVE_DECISION_TEXT } from "@/lib/card-text";
import { keyPermissionCommand, sshFailureCopy } from "@/lib/connect-steps";
import { workListHref } from "@/lib/goal-work";
import { useApi, useNow } from "@/hooks/use-api";
import { usePermit } from "@/hooks/use-permit";
import { WHY_VIEWER } from "@/lib/permissions";
import {
  ObserveSecrets, type SecretPresence, type SecretProblems, type VaultStatus,
} from "@/components/observe-secrets";
import { api, del, enc, post } from "@/lib/api";
import { sessionStore, useStore } from "@/lib/store";
import { ACTION_RUN, actionResultBody, actionResultIsSentence } from "@/lib/labels";
import {
  DIAG_STATE, SOURCE_BADGE, diagnoseStartText, diagnoseToast, diagnosisNote,
  hintRepeats, issuesLine, nextReadLine, probeResult, readResultText, readableResult,
  sourceBadge, sourceProblem, unreadableNext,
  type DiagnoseReply, type ProblemNext, type ProbeReply, type ReadResult, type SourceIssues,
} from "@/lib/observe";
import { collapseWorkTitle } from "@/lib/work-title";
import type { Approval, ObserveExecution } from "@/lib/types";
import { SERVICE_ROUTE_HELP, serviceOptions, showServicePicker, type ServiceList } from "@/lib/observe-service";
import {
  CLOUD_NAMES, CliNotice, TemplateSourceSummary,
  type CliGuides, type CliStatus,
} from "@/pages/observe-template";

export type Source = {
  id: string;
  projectId: string;
  name: string;
  agentId: string;
  assignment?: { id: string | null; reason: string };
  /** 서비스(저장소, ORB-476) - 고른 소스에만 있다. repoName 은 목록 응답이 붙인 저장소 이름(그 사이 프로젝트에서 빠졌으면 칸 없음). */
  repoRoot?: string;
  repoName?: string;
  reading?: boolean;
  diagnosisReady?: { ok: boolean; reason?: string };
  status: string;
  setupPending?: boolean;
  catchingUp?: boolean;
  problem: string | null;
  /** 못 읽음의 다음 길(ORB-367) - 옛 서버·옛 행은 없음. */
  problemNext?: ProblemNext | null;
  problemReason?: string | null;
  /** CLI 문제 코드(ORB-144) - 있으면 CliNotice 가 설치·로그인 길을 말한다. */
  problemCode?: string | null;
  lastReadAt: string | null;
  /** 마지막 '연결·읽기 확인' 성공(ORB-259) - 에러는 모으지 않는다. */
  lastProbeAt?: string | null;
  /** 다음 정기 읽기 시각(서버 계산, 정기 읽기 대상이 아니면 null). */
  nextReadAt?: string | null;
  /** 모두 멈춤(ESTOP) 중이라 정기 읽기를 쉬는가(ORB-291 S08). */
  readPaused?: boolean;
  /** 새 에러를 보면 리드가 스스로 진단을 시작하는가(만들 때 고른 값). */
  autoDiagnose?: boolean;
  /** 이 소스가 만든 열린 이슈(ORB-367) - null 은 모름, 옛 서버는 없음. */
  issues?: SourceIssues;
  metrics?: MetricConfig;
  metricState?: MetricState;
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
const HOST_HINT = "서버 관리자에게 받거나, 서버에서 " +
  "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub 로 확인하세요. " +
  "AWS 콘솔 → EC2 인스턴스 → 작업 → 모니터링 및 문제 해결 → 시스템 로그 가져오기의 ED25519 지문과 대조하세요.";

function readTarget(log: Source["connection"]["log"]) {
  return log?.service ?? log?.container ?? log?.path ?? "";
}
function connectionFields(c: Source["connection"]) {
  return {
    sshPath: c.sshPath ?? "", sudo: c.sudo === true, user: c.target?.user ?? "",
    auth: c.target?.auth?.kind ?? "agent", keyPath: c.target?.auth?.path ?? "",
    passphrase: c.target?.auth?.passphrase === true,
    logKind: c.log?.kind ?? "journalctl", logTarget: readTarget(c.log), lines: String(c.log?.lines ?? 100),
  };
}
const newAction = { name: "", target: "", kind: "systemctl-restart" };

function SourceSettings({ source, reload, open, onToggle }: {
  source: Source;
  reload: () => void;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const uid = useId();
  const id = (key: string) => `${uid}-${key}`;
  const original = source.connection.target;
  const log = source.connection.log;
  const keys = (f: ReturnType<typeof connectionFields>) => [
    f.sshPath, f.sudo, f.user, f.auth, f.auth === "key-file" ? f.keyPath : null,
    ["key-file", "key-content"].includes(f.auth) ? f.passphrase : null,
    f.logKind, f.logTarget, f.logKind === "tail" ? f.lines : null,
  ];
  const { value, setValue, dirty, commit, sending } = useObserveSettings(connectionFields(source.connection),
    (a, b) => JSON.stringify(keys(a)) === JSON.stringify(keys(b)));
  const { sshPath, sudo, user, auth, keyPath, passphrase, logKind, logTarget, lines } = value;
  const change = <K extends keyof typeof value>(key: K, next: typeof value[K]) => setValue({ ...value, [key]: next });
  const [action, setAction] = useState(newAction);
  const [actionKind, setActionKind] = useState(newAction.kind);
  const { name, target, kind } = action;
  const actions = useApi<{ actions: Action[] }>(
    `/api/observe/sources/${enc(source.id)}/actions`,
  );
  const actionDirty = (!!name.trim() || !!target.trim() || kind !== actionKind) &&
    !actions.data?.actions.some(a => a.name === name.trim() && a.target === target.trim() && a.kind === kind);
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
              onChange={(e) => change("sshPath", e.target.value)} />
          </Field>
        </details>
        {!original?.alias && (<>
          <Field label="사용자 이름" htmlFor={id("user")}
            help={original?.user === ""
              ? "저장된 사용자 이름을 가렸어요. 바꾸려면 서버의 사용자 이름을 입력해 주세요"
              : undefined}>
            <Input {...fieldAria(id("user"), { help: original?.user === "" })}
              value={user} onChange={e => change("user", e.target.value)} />
          </Field>
          <Field label="인증 방식" htmlFor={id("auth")} help="저장된 키와 비밀번호는 시크릿 저장소에서 가져와요.">
            <NativeSelect id={id("auth")} className="w-full" value={auth}
              onChange={e => change("auth", e.target.value)}>
              <NativeSelectOption value="key-file">키 파일 경로</NativeSelectOption>
              <NativeSelectOption value="agent">ssh-agent</NativeSelectOption>
              <NativeSelectOption value="key-content">저장된 키</NativeSelectOption>
              <NativeSelectOption value="password">저장된 비밀번호</NativeSelectOption>
            </NativeSelect>
          </Field>
          {auth === "key-file" && (
            <Field label="키 파일 절대 경로" htmlFor={id("key")}>
              <Input id={id("key")} value={keyPath} onChange={e => change("keyPath", e.target.value)} />
            </Field>
          )}
          {["key-file", "key-content"].includes(auth) && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={passphrase} onChange={e => change("passphrase", e.target.checked)} />
              시크릿 저장소의 키 암호 사용
            </label>
          )}
        </>)}
        <Field label="로그 읽기" htmlFor={id("log")}>
          <NativeSelect id={id("log")} className="w-full" value={logKind}
            onChange={e => change("logKind", e.target.value)}>
            <NativeSelectOption value="journalctl">journalctl (서비스 로그)</NativeSelectOption>
            <NativeSelectOption value="docker-logs">docker logs</NativeSelectOption>
            <NativeSelectOption value="tail">tail (로그 파일 끝 읽기)</NativeSelectOption>
          </NativeSelect>
        </Field>
        <Field label={logKind === "journalctl" ? "서비스 이름" :
          logKind === "tail" ? "서버 파일 절대 경로" : "컨테이너 이름"} htmlFor={id("target")}>
          <Input id={id("target")} data-observe-log-target="" value={logTarget}
            onChange={e => change("logTarget", e.target.value)} />
        </Field>
        {logKind === "tail" && <Field label="읽을 줄 수 (1~1000)" htmlFor={id("lines")}>
          <Input id={id("lines")} type="number" value={lines} onChange={e => change("lines", e.target.value)} />
        </Field>}
        <LogCommandHint log={logKind} target={logTarget} lines={lines} />
        <label className="flex items-center gap-2">
          <input type="checkbox" data-observe-sudo="" checked={sudo}
            onChange={(e) => change("sudo", e.target.checked)} />
          sudo -n 사용 (NOPASSWD 만)
        </label>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <ActionButton
            variant={dirty ? "default" : "outline"} aria-describedby={dirty ? id("connection-dirty") : undefined}
            onAct={async () => {
              sending(true);
              const saved = await api<Pick<Source, "connection">>("PATCH", `/api/observe/sources/${enc(source.id)}`, {
                sshPath, sudo,
                ...(!original?.alias ? { target: {
                  host: original?.host, port: original?.port,
                  ...(user !== "" || original?.user !== "" ? { user } : {}),
                  auth: {
                    kind: auth,
                    ...(auth === "key-file" ? { path: keyPath, passphrase } : {}),
                    ...(auth === "key-content" ? { passphrase } : {}),
                  },
                } } : {}),
                log: logKind === "tail" ? { kind: logKind, path: logTarget, lines: Number(lines) }
                  : { kind: logKind, [logKind === "journalctl" ? "service" : "container"]: logTarget,
                    since: log?.since ?? new Date(Date.now() - 300_000).toISOString() },
              }).catch(error => { sending(false); throw error; });
              commit(value, connectionFields(saved.connection));
            }}
            ok="연결 설정을 저장했어요 - 다음 읽기부터 이 설정을 써요"
            after={reload}
            confirm={sudo ? "고정 명령을 sudo 로 실행해요. 비밀번호는 받지 않아요." : undefined}
          >
            연결 설정 저장
          </ActionButton>
          {dirty && <p id={id("connection-dirty")} role="status">{UNSAVED_OBSERVE_CHANGES}</p>}
        </div>
        <Field label="액션 템플릿 이름" htmlFor={id("action")}>
          <Input id={id("action")} value={name} onChange={(e) => setAction({ ...action, name: e.target.value })} />
        </Field>
        <Field label="액션 유형" htmlFor={id("kind")}>
          <NativeSelect id={id("kind")} className="w-full" value={kind}
            onChange={(e) => setAction({ ...action, kind: e.target.value })}>
            {Object.entries(ACTION_KIND).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field label="대상 서비스·컨테이너 (고정)" htmlFor={id("action-target")}>
          <Input id={id("action-target")} value={target}
            onChange={(e) => setAction({ ...action, target: e.target.value })} />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton
            variant={actionDirty ? "default" : "outline"}
            aria-describedby={actionDirty ? id("action-dirty") : undefined}
            disabled={actionSaveBlocked(name, target) !== null} disabledReason={actionSaveBlocked(name, target)}
            // GUARD:orb317-action-trim - 사전 검사와 같은 값(앞뒤 공백 뗌)을 보낸다
            onAct={() => post(`/api/observe/sources/${enc(source.id)}/actions`,
              { name: name.trim(), kind, target: target.trim() })}
            after={() => {
              setAction(current => current === action ? { ...newAction, kind } : current);
              setActionKind(kind);
              actions.reload();
            }}
            ok="액션 템플릿을 저장했어요"
          >
            액션 템플릿 저장
          </ActionButton>
          {actionDirty && <p id={id("action-dirty")} role="status">{UNSAVED_OBSERVE_CHANGES}</p>}
        </div>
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

/** 소스 종류와 대상 한 마디 - 요약 줄의 덧붙임. */
function kindLine(s: Source): string {
  if (s.connection.kind === "ssh") {
    const host = s.connection.target?.alias ?? s.connection.target?.host;
    const log = s.connection.log;
    const reader = log?.kind === "docker-logs" ? "docker logs" : log?.kind;
    const target = readTarget(log);
    return `ssh ${host ?? ""} · ${reader && target ? `${reader} ${target}` : "읽는 대상 확인 못 함"}`;
  }
  if (s.connection.kind === "cloudwatch") return `CloudWatch ${s.connection.group}`;
  if (s.connection.kind === "cli-template") {
    return `${CLOUD_NAMES[s.connection.cloud ?? ""] ?? "클라우드"} · 명령 템플릿`;
  }
  return "모르는 소스 종류";
}

type ConnectReply = Source & ProbeReply & { readResult?: ReadResult };

/**
 * 이미 있는 소스의 서비스(저장소) 고르기(ORB-476 R21) - 종류(ssh · cloudwatch · 명령 템플릿)와 상관없이 같은 칸. 펼쳤을 때만 서비스 목록을 읽는다.
 * 저장소가 하나뿐인 프로젝트는 칸을 숨긴다(그 저장소로 본다). 이미 고른 값이 있으면 비울 수 있게 칸을 남긴다.
 */
export function SourceService({ s, open, reload }: { s: Source; open: boolean; reload: () => void }) {
  const q = useApi<ServiceList>(open ? `/api/projects/${enc(s.projectId)}/services` : null, s.projectId);
  const [chosen, setChosen] = useState(s.repoRoot ?? "");
  const fieldId = `source-service-${s.id}`;
  const rows = q.data?.services;
  if (!rows) return q.error ? <p className="text-xs text-warn">서비스 목록을 읽지 못했어요. 펼침을 닫았다 열면 다시 읽어요.</p> : null;
  const repos = rows.map((r) => ({ rootCommit: r.root, name: r.repoName }));
  if (!showServicePicker(repos.length, s.repoRoot)) {
    return repos.length === 1 ? <p className="text-xs text-muted-foreground">저장소가 하나라 이 소스의 사고는 그 저장소 일로 봐요.</p> : null;
  }
  const same = chosen === (s.repoRoot ?? "");
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="source-service-picker">
      <Field label="서비스(저장소)" htmlFor={fieldId} help={SERVICE_ROUTE_HELP}>
        <NativeSelect {...fieldAria(fieldId, { help: true })} className="w-full" value={chosen}
          onChange={(e) => setChosen(e.target.value)}>
          {serviceOptions(repos, rows, s.repoRoot).map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <ActionButton size="sm" variant="outline" disabled={same} disabledReason={same ? "지금 서비스와 같아요" : null}
        onAct={() => api("PUT", `/api/observe/sources/${enc(s.id)}/service`, { repoRoot: chosen || null })}
        ok={chosen ? "서비스를 정했어요" : "서비스를 비웠어요"}
        after={reload}>
        서비스 저장
      </ActionButton>
    </div>
  );
}

/** 소스 한 건 - 맨 위 한 줄 요약(상태·이름·대상·마지막 읽기·만든 이슈·지금 읽기), 막힌 것 띠 하나, 나머지는 펼침 안(ORB-367). */
function SourceItem({ s, isOwner, platform, vault, busy, connect, readIntent, reload }: {
  s: Source;
  isOwner: boolean;
  platform?: string;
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
  const assigned = s.assignment === undefined ? s.agentId : s.assignment.id;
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
  // 권한 이유가 먼저 - 읽을 권한이 없는 사람에게 지문 확인을 먼저 권하지 않는다(ORB-299, #427).
  const readWhy = probeWhy ?? (fingerprintNeedsReview
    ? (isOwner ? "서버 지문을 먼저 다시 확인해야 해요" : "전체 owner 가 서버 지문을 다시 확인해야 해요") : null);
  /** 띠의 「…열기」- 펼침과 그 설정을 열고 그 자리로. */
  const openFix = (where: "settings" | "secrets", field?: string) => {
    setMore(true);
    if (where === "settings") setSettings(true);
    requestAnimationFrame(() => {
      const section = document.getElementById(`source-${where}-${s.id}`);
      section?.scrollIntoView({ block: "nearest" });
      if (field) section?.querySelector<HTMLElement>(field)?.focus();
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
        <span className={`${LINE} min-w-0 [overflow-wrap:anywhere]`}>읽는 대상 {kindLine(s)}</span>
        {isOwner && s.connection.kind === "ssh" && <Button size="xs" variant="outline"
          aria-label={`${s.name} 읽는 대상 바꾸기`} onClick={() => openFix("settings", "[data-observe-log-target]")}>
          바꾸기
        </Button>}
        {s.connection.sudo && <Tone tone="warn">sudo 로 실행 중</Tone>}
        <span className={LINE}>
          마지막으로 읽은 때 {s.lastReadAt ? <When iso={s.lastReadAt} /> : "없음"}
        </span>
        {s.lastProbeAt && <span className={LINE}>연결 확인 <When iso={s.lastProbeAt} /></span>}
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
              <a href={`#/work/${enc(latest.id)}`} title={collapseWorkTitle(latest.title)}
                className="inline-block max-w-[28ch] truncate align-bottom text-primary hover:underline">
                {collapseWorkTitle(latest.title)}
              </a>
            )}
          </span>
        )}
        {s.connection.kind !== "cli-template" && <div className="ml-auto">{readNow("지금 읽기")}</div>}
      </div>
      <div className="min-w-0 space-y-2 px-3 pb-3 break-words empty:hidden">
        <div className={`${LINE} flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1`}>
          <span>담당 에이전트</span>
          {assigned ? <AgentChip id={assigned} size={18} wrapName /> : "담당을 기다려요"}
          {assigned && assigned !== s.agentId && <span className="text-muted-foreground">자동</span>}
        </div>
        {s.repoRoot && (
          <p className={LINE} data-testid="source-service">
            서비스 저장소 {s.repoName ?? <>
              <span aria-hidden="true" className="text-warn">▲ </span>
              프로젝트에서 빠진 저장소예요. 설정에서 다시 골라 주세요
            </>}
          </p>
        )}
        {s.connection.kind === "ssh" && <MetricSummary config={s.metrics} state={s.metricState} />}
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
        {/* 띠는 하나 - 지금 막힌 것만. 지문 대기가 있으면 그 띠가 못 읽음을 대신한다(확인 전을 됨으로 그리지 않는다). */}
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
          const reason = s.connection.kind === "ssh" && s.status === "unreadable" ? s.problemReason : null;
          const journal = reason === "log-permission-denied" ? sshFailureCopy(reason) : undefined;
          const target = s.connection.target;
          const keyPath = !target?.alias && target?.auth?.kind === "key-file" ? target.auth.path : undefined;
          const command = reason === "key-permissions" && keyPath
            ? keyPermissionCommand({ platform, path: keyPath }) : undefined;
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
              {journal ? <>{journal.text} {journal.next}</> : pr.text.replace(/^못 읽음 [—-] /, "")}
              {nx.hint && (!journal || !isOwner) && !hintRepeats(pr.text, nx.hint) && <> {nx.hint}</>}
              {nx.open && (
                <> <button type="button" className="font-medium underline"
                  onClick={() => openFix(nx.open!, journal ? "[data-observe-sudo]" : undefined)}>
                  {nx.open === "settings" ? "연결 설정 열기" : "인증 칸 열기"}
                </button></>
              )}
              {pr.steps.map((x) => (
                <span key={x.href}> <a href={x.href} className="font-medium underline">{x.text}</a></span>
              ))}
              {pr.steps.length === 0 && s.status === "stopped" && <> <a href="#/heartbeat"
                className="font-medium underline">하트비트로 가기</a></>}
              {pr.code && <> <CodeHint code={pr.code} /></>}
              {command && (
                <div className="mt-2">
                  <KeyCommand key={command} command={command} />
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
          {s.hostKey && (
            <p className="text-xs break-all">
              서버 확인됨: <span className="font-mono">{s.hostKey.fingerprint}</span>
            </p>
          )}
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
          {isOwner && <SourceService key={s.repoRoot ?? ""} s={s} open={more} reload={reload} />}
          {isOwner && s.connection.kind === "ssh" && (
            <SourceSettings source={s} reload={reload}
              open={settings} onToggle={setSettings} />
          )}
          {isOwner && (
            <div id={`source-secrets-${s.id}`}>
              <ObserveSecrets sourceId={s.id} present={s.secretPresent ?? {}}
                problems={s.secretProblems} vault={vault} reload={reload}
                fixSshUser={() => openFix("settings", 'input[id$="-user"]')} />
            </div>
          )}
        </div>
      </details>
    </div>
  );
}

function PendingSource({ s, isOwner, reload }: { s: Source; isOwner: boolean; reload: () => void }) {
  const target = s.connection.kind === "ssh" ? s.connection.target : null;
  const host = target && "host" in target ? target.host : null;
  const name = host && target && "user" in target && (!s.name.trim() || s.name === host.slice(0, 80))
    ? `${target.user}@${host.includes(":") ? `[${host}]` : host}:${target.port}` : s.name;
  return <div className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
    <span className="text-sm font-medium [overflow-wrap:anywhere]">{name}</span>
    <StateBadge k="setupPending" table={SOURCE_BADGE} />
    {isOwner && <div className="flex flex-wrap items-center gap-2">
      <Button asChild variant="outline" size="sm">
        <a href={`#/observe/new?step=2&source=${enc(s.id)}`}>이어서 붙이기</a>
      </Button>
      <ActionButton variant="ghost" className="text-bad" danger size="sm"
        confirmTitle="붙이던 서버를 지울까요?" confirm="붙이던 설정과 보관한 인증 정보를 지워요."
        confirmLabel="지우기" onAct={() => del(`/api/observe/sources/${enc(s.id)}`)} after={reload}>지우기</ActionButton>
    </div>}
  </div>;
}

export function ObservePage() {
  const q = useApi<{ sources: Source[]; skipped?: number; cliGuides?: CliGuides }>("/api/observe/sources");
  const vault = useApi<VaultStatus>("/api/vault/status");
  const session = useStore(sessionStore);
  const isOwner = session?.person.role === "owner";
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
        actions={isOwner ? <Button asChild><a href="#/observe/new?step=1"><Plus /> 소스 추가</a></Button> : <>
          <Button disabled variant="outline" aria-describedby="observe-add-why"><Plus /> 소스 추가</Button>
          <Why id="observe-add-why" why="이 PC의 전체 owner가 서버를 붙일 수 있어요." />
        </>}
      />
      {!!q.data.skipped && <Notice tone="warn">
        설정을 읽지 못한 소스 {q.data.skipped}개는 목록에서 건너뛰었어요.
      </Notice>}
      {q.data.sources.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="아직 모니터링 소스가 없어요"
            hint="SSH 서버, CloudWatch 또는 클라우드 CLI의 로그를 연결할 수 있어요."
          />
        </div>
      ) : (
        <ListGroup aria-label="모니터링 소스">
          {q.data.sources.map((s) => s.setupPending ? (
            <PendingSource key={s.id} s={s} isOwner={isOwner} reload={q.reload} />
          ) : (
            <SourceItem key={s.id} s={s} isOwner={isOwner} platform={session?.platform} vault={vault.data}
              busy={reading[s.id] === true} connect={connect}
              readIntent={readIntent[s.id]} reload={q.reload} />
          ))}
        </ListGroup>
      )}
      {/* 규칙 설명은 띠가 아니라 접힘으로(ORB-367) */}
      <details className="text-[13px] text-muted-foreground">
        <summary className="cursor-pointer">무엇을 읽고 무엇을 남기나요?</summary>
        <p className="mt-1 max-w-[72ch] text-pretty">
          SSH 는 처음 붙을 때 확인한 서버만 읽어요.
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
    /** 진단을 시작한 때(ORB-324) - 옛 서버는 보내지 않는다 */
    at?: string | null;
    data: {
      summary: string;
      approvalId?: string;
      rounds: { result: string }[];
    };
  }[];
  actions: Action[];
  executions: ObserveExecution[];
  /** 지금 모두 멈춤인지 - 옛 서버는 보내지 않는다(undefined). */
  estop?: boolean;
};

/** 이슈의 지금 담당 한 줄(ORB-367) - 이슈의 지금 담당으로만 말한다. 저장된 배정 근거(생성 당시 글)와 섞지 않는다. */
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

/** viewerWhyId: 이슈 상세가 머리에 그린 보기 전용 이유 한 줄의 id(ORB-537-10) - 보기 전용이면 이 칸은 이유를 다시 쓰지 않고 그 줄을 가리킨다. */
export function ObservationNote({ workId, projectId, viewerWhyId }: {
  workId: string;
  projectId: string;
  viewerWhyId?: string;
}) {
  const q = useApi<WorkObservation>(`/api/observe/work/${enc(workId)}`);
  // 진단·행동 카드 만들기는 그 프로젝트의 결정 권한(서버 approve 와 같은 판정, ORB-299 H-19) - 이유는 한 번만
  const actWhy = usePermit().why("decide", projectId);
  const viewer = viewerWhyId !== undefined && actWhy === WHY_VIEWER;
  const describedBy = viewer ? viewerWhyId : undefined;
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
            <ActionButton key={s.id} variant="outline" disabled={actWhy !== null} aria-describedby={describedBy}
              onAct={() => post<DiagnoseReply>(`/api/observe/work/${enc(workId)}/diagnose`, { sourceId: s.id })}
              ok={diagnoseToast}
              after={q.reload}>
              {s.name} 진단
            </ActionButton>
          ))}
        </div>
        {d.sources.length > 0 && !viewer && <Why why={actWhy} />}
        {d.diagnoses.map((x) => {
          const note = diagnosisNote(x.data.summary, d.sources[0]?.projectId, d.estop);
          return (
          <div key={x.id} className="space-y-2 border-t pt-3">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              진단 <StateBadge k={x.status} table={DIAG_STATE} />
              {/* 서로 다른 때의 같은 문장 건너뜀 줄을 시각으로 가른다(ORB-324) */}
              {x.at && <When iso={x.at} className="text-xs text-muted-foreground" />}
            </p>
            {/* 사람에게 하는 안내 문장은 비례 글꼴(ORB-295 S19 - 고정폭이라 한글이 띄엄띄엄) · 로그·원문은 아래 pre 그대로 */}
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
        {d.actions.length > 0 && <p className="text-sm">
          {OBSERVE_DECISION_TEXT}
        </p>}
        <div className="flex flex-wrap gap-2">
          {d.actions.map((a) => (
            <ActionButton key={`${a.sourceId}:${a.name}`}
              variant="outline" disabled={actWhy !== null} aria-describedby={describedBy}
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
        {/* 진단 버튼 아래 이유는 두 칸 위라 이 버튼들의 이유로 읽히지 않는다 - 카드 만들기 줄 바로 아래 한 번(ORB-316 persons H-19) */}
        {d.actions.length > 0 && !viewer && <Why id="action-card-why" why={actWhy} />}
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
                // 실행 안 함·실패·모름과 서버가 쓴 안내 문장은 Orbit 한국어 안내 - 진단 이유와 같은 비례 글꼴(ORB-314 · ORB-316 H-21). 성공한 서버 출력 원문만 고정폭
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
