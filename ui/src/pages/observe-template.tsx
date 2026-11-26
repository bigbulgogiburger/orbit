import { useId, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ActionButton, EmptyState, ErrorState, Field, Notice, PageHeader, PageSkeleton, Section, StatusStrip, Tone } from "@/components/common";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useApi } from "@/hooks/use-api";
import { go } from "@/hooks/use-route";
import { enc, post } from "@/lib/api";
import { NEED_TOOL_BLOCK_BRAIN, canChatWithoutTools, pickBrain, pickableBrains } from "@/lib/brains";
import { bumpChange, sessionStore, toast, useStore } from "@/lib/store";
import { firstWhy } from "@/lib/form-why";
import { absTime, localStamp } from "@/lib/format";
import { WHY_OWNER } from "@/lib/permissions";
import { templateBlockedByNewerCard, templateCardClosed, templateNewerOpen, templateRuleName, templateStage } from "@/lib/observe";
import type { Approval, Brain } from "@/lib/types";
import type { Source } from "@/pages/observe";

// observe-templates API 의 공개 JSON 모양. 판정·가림은 서버에서 끝난 결과만 표시한다.
type TemplateSpec = {
  cli: string; program: { exe: string; prefix: string[] };
  args: (string | { slot: "start" | "end" | "filter" })[];
  slots: Record<string, unknown>; parse: Record<string, unknown>;
  env: { name: string; field: string }[];
};
type Check = { ok: boolean; items: { rule: string; ok: boolean; reason: string }[] };
type TestReport = { templateId: string; hash: string; at: string; ok: boolean; steps: { step: "cli" | "credentials" | "response" | "parse" | "errors" | "sample"; ok: true | false | "skipped"; reason: string; detail?: string; code?: "cli-missing" | "login" | "sso" | "keys" | "permission" }[] };
type Template = { id: string; sourceId: string; version: number; spec: TemplateSpec; hash: string; status: "proposed" | "applied" | "enabled" | "retired"; approvalId: string | null; test: TestReport | null; card: (Approval & { test: TestReport | null }) | null };
type Draft = { id: string; sourceId: string; brain: string; status: "open" | "proposed"; busy: string | null; chat: { role: "human" | "assistant"; text: string; question?: boolean; runId?: string; rejected?: boolean }[]; proposal: TemplateSpec | null; check: Check | null; approvalId: string | null };
const STEP_LABELS = { cli: "① CLI 있음", credentials: "② 자격", response: "③ 응답", parse: "④ 해석", errors: "⑤ 에러 줄 수", sample: "⑥ 가린 샘플" };
const STATUS = { proposed: "카드 적용 대기", applied: "적용됨 · 정기 읽기 꺼짐", enabled: "정기 읽기 켜짐", retired: "이전 버전" };
const CARD_STATUS: Record<string, string> = { open: "답변 대기", answered: "답 접수 · 적용 필요", applied: "적용됨", expired: "만료", superseded: "새 카드로 대체됨" };

export const CLOUD_NAMES: Record<string, string> = {
  aws: "AWS", azure: "Azure", gcp: "GCP", ncp: "NCP", nhn: "NHN",
};
export const CLOUD_CLI: Record<string, string> = { aws: "aws", azure: "az", gcp: "gcloud" };

const connectionKinds = [
  ["ssh", "SSH 서버", "서버에서 서비스나 파일의 로그를 읽어요."],
  ["cloudwatch", "AWS CloudWatch", "AWS 로그 그룹의 로그를 읽어요."],
  ["cli-template", "클라우드 CLI", "이 PC의 클라우드 CLI로 로그를 읽어요."],
] as const;

export function ObserveConnectionKind({ current, disabled = false, compact = false }: {
  current: typeof connectionKinds[number][0]; disabled?: boolean; compact?: boolean;
}) {
  return <nav aria-label="모니터링 연결 방식">
    <ul className="grid gap-3 sm:grid-cols-3">
      {connectionKinds.map(([kind, name, help]) => {
        const href = kind === "ssh" ? "#/observe/new?step=1" : `#/observe/new?kind=${kind}`;
        const fit = "h-auto min-h-8 w-full whitespace-normal py-1 text-center";
        return <li key={kind} className="min-w-0 space-y-1">
          {kind === current ? <Button asChild className={fit}>
            <span aria-current="page"><Check aria-hidden="true" />{name}</span>
          </Button> : disabled ? <Button disabled className={fit} variant="outline">{name}</Button>
            : <Button asChild className={fit} variant="outline"><a href={href}>{name}</a></Button>}
          {!compact && <p className="text-xs text-muted-foreground">{help}</p>}
        </li>;
      })}
    </ul>
  </nav>;
}

// 서버(cli-guide.ts)가 계산해 내려 준 값만 보인다. 설치 링크·로그인 명령을 화면에서 만들지 않는다.
export type CliStatus = {
  cli: string; state: "found" | "missing" | "unknown"; path: string | null; installUrl: string;
  loginCommand: string | null; loginNeeded: boolean; keysRejected?: boolean; message: string;
  profileMissing?: boolean;
};
export type CliGuides = Record<"aws" | "az" | "gcloud", { installUrl: string; loginCommand: string; ssoLoginCommand?: string }>;

function CopyCommand({ command }: { command: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      toast("복사했어요", "ok");
    } catch {
      toast("복사하지 못했어요", "bad");
    }
  };
  return <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
    <code className="break-all rounded bg-muted px-1.5 py-0.5 text-xs">{command}</code>
    <Button type="button" size="sm" variant="outline" aria-label={`${command} 복사`} onClick={copy}>복사</Button>
  </span>;
}

/** said = 바로 위 단계 이유 줄이 같은 말(로그인 없음·CLI 없음)을 이미 했다 - 상자는 문장 없이 설치 문서·로그인 명령만(ORB-329 6). */
export function CliNotice({ cli, said = false }: { cli: CliStatus | null | undefined; said?: boolean }) {
  if (!cli) return null;
  if (cli.state === "unknown" && !cli.loginNeeded && !cli.keysRejected) return <Notice tone="info">{cli.message}</Notice>;
  const missing = cli.state === "missing";
  if (!missing && !cli.loginNeeded && !cli.keysRejected && !cli.profileMissing) return null;
  const kind = missing ? "missing" : cli.loginNeeded || cli.profileMissing ? "login" : "keys";
  return <Notice tone="warn">
    <div className="min-w-0 space-y-2 break-words" data-cli-notice={kind}>
      {!said && <p>{cli.message}</p>}
      {missing && (cli.installUrl.startsWith("https://")
        ? <p><a href={cli.installUrl} target="_blank" rel="noreferrer noopener" className="break-all text-primary underline">공식 설치 문서</a></p>
        : <p className="break-all">설치 문서: {cli.installUrl}</p>)}
      {/* 키 거절(금고·환경변수 키)은 로그인으로 못 고친다 - 로그인 명령을 보이지 않는다(Codex 델타9). */}
      {cli.loginCommand && kind !== "keys" && <p className="flex flex-wrap items-center gap-2">{missing ? "설치 뒤 로그인" : "다시 로그인"}<CopyCommand command={cli.loginCommand} /></p>}
    </div>
  </Notice>;
}

// 시험 읽기 단계의 구조화 코드(cli-missing·login)를 같은 안내 상자로 바꾼다. 값은 틀 API 의 cliGuides 뿐이다.
function stepCli(code: "cli-missing" | "login" | "sso" | "keys" | "permission", cli: string, guides: CliGuides | undefined, sourceLogin?: string | null): CliStatus | null {
  const g = guides?.[cli as keyof CliGuides];
  // 권한 부족은 설치·로그인으로 못 고친다 - 단계 문구(IAM·역할 권한 확인)만 보인다.
  if (!g || code === "permission") return null;
  // 금고 키 거절은 로그인 명령으로 못 고친다 - 로그인 명령을 보이지 않는다(Codex r1).
  if (code === "keys") return { cli, state: "found", path: null, installUrl: g.installUrl, loginCommand: null, loginNeeded: false, keysRejected: true,
    message: "클라우드 키가 거절됐거나 만료됐어요. 소스의 시크릿 저장소 키를 확인하세요 - 이 PC 환경변수의 AWS 키를 쓰는 소스면 그 환경변수를요. 로그인으로는 고쳐지지 않아요." };
  // SSO 세션 만료는 SSO 로그인 명령(API 값) - 일반 로그인 명령으로는 갱신되지 않는다(Codex 델타10). 키 방식 원천(null)이면 명령 없음.
  if (code === "sso") return { cli, state: "found", path: null, installUrl: g.installUrl, loginCommand: sourceLogin === null ? null : g.ssoLoginCommand ?? null, loginNeeded: true,
    message: "SSO 세션이 만료됐어요. SSO 로그인 명령으로 다시 로그인하세요." };
  const missing = code === "cli-missing";
  // 원천이 금고 키 방식이면 서버가 로그인 명령을 null 로 준다 - 그 값을 따른다(Codex 델타).
  return { cli, state: missing ? "missing" : "found", path: null, installUrl: g.installUrl, loginCommand: sourceLogin === undefined ? g.loginCommand : sourceLogin, loginNeeded: !missing,
    message: missing ? "이 PC 에서 CLI 를 찾지 못했어요. 공식 문서로 설치한 뒤 로그인하세요." : "CLI 로그인이 없거나 만료됐어요. 사람이 직접 다시 로그인하세요." };
}

/** 읽기 전용 역할·로그인 안내 - Windows 진입점 안내는 Orbit 이 Windows 에서 돌 때만(세션 platform, ORB-315 H-18). */
export function ReadOnlyCloudHelp({ guides, platform }: { guides?: CliGuides; platform?: string }) {
  const windows = platform === "win32"; // GUARD:orb315-windows-only
  return <details className="min-w-0 rounded-lg border p-3 text-sm">
    <summary className="cursor-pointer font-medium">{windows ? "읽기 전용 역할·로그인·Windows 진입점 안내" : "읽기 전용 역할·로그인 안내"}</summary>
    <div className="mt-3 space-y-3 break-words">
      <p>Orbit 은 클라우드 설정을 바꾸지 않아요. 클라우드 관리자가 읽기 전용 역할을 준비해 주세요.</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>Azure: Log Analytics Reader</li>
        <li>GCP: roles/logging.viewer</li>
        <li>AWS: CloudWatchLogsReadOnlyAccess</li>
        <li>NCP: 읽기 서브 계정</li>
        <li>NHN: 이 로그를 읽을 권한이 있는지 관리자에게 물어봐 주세요.</li>
      </ul>
      <p>Azure·GCP 는 이 PC 에서 {guides ? <><code>{guides.az.loginCommand}</code> / <code>{guides.gcloud.loginCommand}</code></> : "CLI"} 으로 로그인한 방식만 지원해요. 로그인은 사람이 직접 하세요.</p>
      <p>AWS 에서 시크릿 저장소 키를 쓰면 그 읽기 자식에만 전달해요. 대화에 키·토큰·로그 본문을 붙이지 마세요.</p>
      <Notice tone="warn">NCP·NHN 은 읽기 동사를 아직 확인하지 못해 카드 발급이 막혀 있어요. 실제 계정 연결은 AWS 를 포함해 별도 확인이 필요해요.</Notice>
      {windows && <>
        <Notice tone="info">Windows 에서는 az.cmd·gcloud.cmd 를 실행하지 않아요. 설치된 Python 실행 파일과 진입점을 템플릿에 고정하세요.</Notice>
        <p>Azure: <code>python.exe -I -m azure.cli</code></p>
        <p>GCP: 번들 <code>python.exe -I</code> 뒤에 <code>lib\\gcloud.py</code> 의 절대 경로를 넣어요. 설치 경로가 바뀌면 새 카드가 필요해요.</p>
      </>}
    </div>
  </details>;
}

function previewable(spec: TemplateSpec): boolean {
  return !!spec && typeof spec.program?.exe === "string" && Array.isArray(spec.program.prefix) && spec.program.prefix.every(p => typeof p === "string") &&
    Array.isArray(spec.args) && spec.args.every(a => typeof a === "string" || !!a && typeof a === "object" && ["start", "end", "filter"].includes(a.slot));
}
function SpecPreview({ spec, hash, check }: { spec: TemplateSpec; hash?: string; check?: Check | null }) {
  if (!previewable(spec)) return <Notice tone="warn">✕ 정적 검사 실패 - 템플릿의 필수 칸·종류를 확인하세요.</Notice>;
  const argv = [spec.program.exe, ...spec.program.prefix, ...spec.args.map((arg) => typeof arg === "string" ? arg : `⟨${arg.slot}⟩`)];
  return <div className="min-w-0 space-y-3 text-sm">
    <p className="font-medium">명령 전문(argv · 한 칸이 인자 하나)</p>
    <pre aria-label="명령 템플릿 argv 전문" className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs">{JSON.stringify(argv, null, 2)}</pre>
    <p className="break-all">해시: {hash ?? "카드 발급 뒤 고정된 해시를 아래 버전에서 확인하세요."}</p>
    <details><summary className="cursor-pointer">칸·출력 해석·자식 환경 이름</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs">{JSON.stringify({ slots: spec.slots, parse: spec.parse, env: spec.env }, null, 2)}</pre></details>
    {check && <div aria-label="정적 검사 결과" className="space-y-2">
      <p>거르기 결과 - 연결 확인은 시험 읽기에서</p>
      {check.items.map((item) => <p key={item.rule}><Tone tone={item.ok ? "ok" : "bad"}>{item.ok ? "✓" : "✕"}</Tone> {templateRuleName(item.rule)} · {item.reason}</p>)}
    </div>}
  </div>;
}

export function TemplateTestResults({ report, guides, cli, sourceLogin, applied = false, showEnableHint = true, newerCard = false }: { report: TestReport | null; guides?: CliGuides; cli?: string; sourceLogin?: string | null; applied?: boolean; showEnableHint?: boolean; /** 더 새 판의 고정 카드가 있어 이 판은 시험할 수 없음(RV8) */ newerCard?: boolean }) {
  // 시험 전 글은 카드 상태에 따라 - 이미 적용된 판에 '먼저 승인·적용하세요'라고 하지 않는다(ORB-315 H-26).
  if (!report) return <p className="text-sm text-muted-foreground">{newerCard ? "아직 시험 읽기를 하지 않았어요. 더 새 판의 고정 카드가 있어 이 판은 시험할 수 없어요." : applied ? "아직 시험 읽기를 하지 않았어요. 위의 「시험 읽기」를 누르세요." : "아직 시험 읽기를 하지 않았어요. 먼저 카드를 승인·적용하세요."}</p>;
  return <div className="min-w-0 space-y-3" aria-live="polite">
    <p className="text-sm">{report.ok ? <>시험 읽기 통과{showEnableHint && " · 켜기를 눌러야 정기적으로 읽어요."}</> : "시험 읽기를 통과하지 못했어요. 실패한 단계의 이유를 확인하세요."}</p>
    <p className="break-all text-xs text-muted-foreground"><span title={absTime(report.at)}>{localStamp(report.at)}</span> · 시험 해시 {report.hash}</p>
    <ol aria-label="시험 읽기 6단계" className="space-y-3">
      {report.steps.map((step) => <li key={step.step} data-step={step.step} className="min-w-0 rounded-lg border p-3 text-sm">
        <p className="flex flex-wrap items-center gap-2"><Tone tone={step.ok === true ? "ok" : step.ok === false ? "bad" : "muted"}>{step.ok === true ? "✓ 통과" : step.ok === false ? "✕ 실패" : "↷ 건너뜀"}</Tone><span className="font-medium">{STEP_LABELS[step.step]}</span></p>
        <p className="mt-2 whitespace-pre-wrap break-words">{step.reason}</p>
        {step.ok === false && step.code && cli && <div className="mt-2"><CliNotice cli={stepCli(step.code, cli, guides, sourceLogin)} said={step.code === "login" || step.code === "cli-missing" /* GUARD:orb329-cli-once */} /></div>}
        {step.detail && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs">{step.detail}</pre>}
      </li>)}
    </ol>
  </div>;
}

export function TemplateVersionPanel({ template: t, blockedByNewerCard, newerOpen = true, isOwner, canTest, refresh, guides, sourceLogin }: { template: Template; blockedByNewerCard: boolean; /** 막은 더 새 카드가 아직 열려 있음 - 아니면 새 판을 제안(RV9) */ newerOpen?: boolean; isOwner: boolean; canTest: boolean; refresh: () => void; guides?: CliGuides; sourceLogin?: string | null }) {
  const report = t.test;
  const cardClosed = templateCardClosed(t);
  const applied = t.card?.status === "applied" && t.card.answer === "approve" && t.card.identityVerified === true && t.card.channel !== "messenger";
  const canEnable = isOwner && !blockedByNewerCard && applied && t.status === "applied" && report?.ok === true && report.templateId === t.id && report.hash === t.hash && report.steps.length === 6 && report.steps.every((step) => step.ok === true);
  // 꺼진 버튼의 이유(ORB-265)
  const notApplied = !applied || !["applied", "enabled"].includes(t.status);
  const testWhy = firstWhy([!canTest, "시험 읽기는 전체 owner·approver 만 할 수 있어요"], [cardClosed, "닫힌 카드로는 시험 읽기를 할 수 없어요"], [blockedByNewerCard, "더 새 고정 카드가 있어요"], [notApplied, "고정 승인 카드에 답하고 적용한 뒤에 할 수 있어요"]);
  const enableWhy = canEnable ? null : firstWhy(
    [!isOwner, WHY_OWNER], [t.status === "enabled", "이미 켜져 있어요"], [blockedByNewerCard, "더 새 고정 카드가 있어요"],
    [cardClosed, "카드가 닫혀 이 판을 켤 수 없어요"], [notApplied, "고정 승인 카드에 답하고 적용한 뒤에 켤 수 있어요"],
    "이 판으로 시험 읽기 여섯 단계를 모두 통과해야 켤 수 있어요",
  );
  const disableWhy = firstWhy([!isOwner, WHY_OWNER], [t.status !== "enabled", "켜져 있지 않아요"]);
  const check = t.card?.payload?.check as Check | undefined;
  return <Section title={`명령 템플릿 v${t.version}`} description={cardClosed ? "카드 닫힘" : STATUS[t.status]}>
    <div className="min-w-0 space-y-4">
      <SpecPreview spec={t.spec} hash={t.hash} check={check} />
      {t.approvalId && <div className="space-y-2 rounded-lg border p-3 text-sm" aria-label="고정 승인 카드">
        <a className="break-all text-primary hover:underline" href={`#/approvals/${enc(t.approvalId)}`}>카드 보기 · {t.card ? CARD_STATUS[t.card.status] : "상태 확인 필요"}</a>
        {t.card?.expiredReason && <Notice tone="warn">{t.card.expiredReason}</Notice>}
        <p>{cardClosed ? "새 만들기 대화에서 새 판을 제안해요." : blockedByNewerCard ? (newerOpen ? "더 새 판의 고정 카드가 있어요. 그 판에서 이어 가요." : "더 새 판의 카드도 닫혔어요. 새 만들기 대화에서 새 판을 제안해요.") : "카드에 답하고 적용한 뒤 이 화면으로 돌아와 시험 읽기를 누르세요. 적용만으로는 실행하지 않아요."}</p>
      </div>}
      <div className="space-y-3 rounded-lg border p-3" aria-label="카드 적용 뒤 확인">
        <h3 className="font-medium">적용 뒤 확인 · 시험 읽기</h3>
        <ActionButton size="sm" variant="outline" disabled={testWhy !== null} disabledReason={testWhy} onAct={() => post<TestReport>(`/api/observe/templates/${enc(t.id)}/test`, {})} after={refresh}
          ok={(r) => r.ok ? "시험 읽기를 통과했어요. 사람이 켜야 정기적으로 읽어요." : { text: "시험 읽기 실패 - 단계별 이유를 확인하세요.", tone: "warn" }}>시험 읽기</ActionButton>
        {(!cardClosed || report) && <TemplateTestResults report={report} guides={guides} cli={t.spec?.cli} sourceLogin={sourceLogin} applied={!notApplied} showEnableHint={!cardClosed && !blockedByNewerCard} newerCard={blockedByNewerCard} />}
      </div>
      <div className="flex flex-wrap gap-2">
        <ActionButton disabled={!canEnable} disabledReason={enableWhy} freeze={() => ({ id: t.id, hash: t.hash, testAt: report?.at })} changed={(seen) => seen.hash !== t.hash || seen.testAt !== report?.at || !canEnable}
          confirm={`명령 템플릿 v${t.version}로 하트비트가 로그를 반복해서 읽도록 켤까요?`} onAct={(seen) => post(`/api/observe/templates/${enc(seen.id)}/enable`, {})} after={refresh}>켜기</ActionButton>
        <ActionButton variant="outline" disabled={disableWhy !== null} disabledReason={disableWhy} onAct={() => post(`/api/observe/templates/${enc(t.id)}/disable`, {})} after={refresh}>끄기</ActionButton>
      </div>
      {!canEnable && !cardClosed && !blockedByNewerCard && t.status !== "enabled" && <p className="text-xs text-muted-foreground">같은 해시의 시험 읽기 6단계가 전부 ✓ 이고 카드가 적용돼야 전체 owner 가 켤 수 있어요. 서버가 다시 확인해요.</p>}
    </div>
  </Section>;
}

export function TemplateSourceSummary({ sourceId }: { sourceId: string }) {
  const q = useApi<{ templates: Template[] }>(`/api/observe/sources/${enc(sourceId)}/templates`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  const enabled = q.data?.templates.find((t) => t.status === "enabled");
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    <Tone tone={enabled ? "ok" : "muted"}>{q.loading ? "명령 템플릿 확인 중" : enabled ? `켜짐 · v${enabled.version}` : "꺼짐"}</Tone>
    {q.data?.templates[0] && <span>최신 v{q.data.templates[0].version}</span>}
    <a href={`#/observe?source=${enc(sourceId)}`} className="text-primary hover:underline">명령 템플릿 만들기/보기</a>
  </div>;
}

function DraftLauncher({ sourceId, isOwner }: { sourceId: string; isOwner: boolean }) {
  const brains = useApi<{ brains: Brain[] }>("/api/brains");
  const [brain, setBrain] = useState("");
  const listed = pickableBrains(brains.data);
  const usable = listed.filter(canChatWithoutTools);
  const chosen = pickBrain(brain, usable);
  const id = useId();
  return <Section title="명령 템플릿 만들기" description="AI 는 질문하거나 읽기 템플릿을 제안해요. 명령을 실행하거나 자격에 접근하지 않아요.">
    <div className="space-y-3">
      {brains.error && <ErrorState error={brains.error} onRetry={brains.reload} />}
      <Field label="템플릿 제안 모델" htmlFor={id}>
        <NativeSelect id={id} aria-label="템플릿 제안 모델" className="w-full" disabled={!isOwner || brains.loading || usable.length === 0} value={chosen} onChange={(e) => setBrain(e.target.value)}>
          <NativeSelectOption value="">모델을 고르세요</NativeSelectOption>
          {listed.map((b) => <NativeSelectOption key={b.name} value={b.name} disabled={!canChatWithoutTools(b)}>{b.label} · {b.name}{!canChatWithoutTools(b) ? " · 쓸 수 없는 종류" : ""}</NativeSelectOption>)}
        </NativeSelect>
      </Field>
      {brains.data !== undefined && usable.length === 0 && <p className="text-xs text-pretty text-warn"><span aria-hidden="true">▲</span> {NEED_TOOL_BLOCK_BRAIN} <a href="#/brains" className="font-medium underline">모델 화면으로 가기</a></p>}
      <ActionButton disabled={!isOwner || !chosen} disabledReason={isOwner ? "대화할 모델을 골라 주세요" : null} onAct={() => post<Draft>(`/api/observe/sources/${enc(sourceId)}/template-drafts`, { brain: chosen })} after={(d) => { bumpChange(); go(`#/observe?source=${enc(sourceId)}&draft=${enc(d.id)}`); }}>새 만들기 대화</ActionButton>
      {!isOwner && <p className="text-sm text-muted-foreground">새 대화·카드 발급·켜기·끄기는 전체 owner 만 할 수 있어요.</p>}
    </div>
  </Section>;
}

function DraftWorkspace({ sourceId, draftId, isOwner, refresh }: { sourceId: string; draftId: string; isOwner: boolean; refresh: () => void }) {
  const q = useApi<Draft>(`/api/observe/template-drafts/${enc(draftId)}`);
  const [message, setMessage] = useState("");
  const inputId = useId();
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const d = q.data;
  if (d.sourceId !== sourceId) return <Notice tone="warn">이 대화는 선택한 소스의 대화가 아니에요. 소스 목록에서 다시 열어 주세요.</Notice>;
  const lockWhy = firstWhy([!isOwner, WHY_OWNER], [!!d.busy, "AI 가 답을 만드는 중이에요 - 끝나면 할 수 있어요"], [d.status !== "open", "카드를 발급했거나 닫힌 대화예요 - 새 대화를 시작해 주세요"]);
  const disabled = lockWhy !== null;
  const reload = () => { q.reload(); refresh(); };
  return <div className="grid min-w-0 items-start gap-6 lg:grid-cols-2">
    <Section title="만들기 대화" description={`${d.brain} · 질문에 답하며 읽을 리소스와 시간·필터 칸을 정하세요.`}>
      <div className="space-y-3" aria-label="명령 템플릿 만들기 대화" aria-live="polite">
        {d.chat.length === 0 && <p className="text-sm text-muted-foreground">클라우드와 읽을 리소스, CLI 설치 경로를 알려 주세요. 비밀 값은 보내지 마세요.</p>}
        {d.chat.map((m, i) => <article key={i} className={`min-w-0 rounded-lg border p-3 ${m.question ? "border-primary bg-primary/10" : m.role === "human" ? "ml-4" : "mr-4 bg-muted"}`} aria-label={m.question ? "AI 질문" : undefined}>
          <span className="text-xs font-medium">{m.role === "human" ? "사람" : m.question ? "AI 가 물어요" : "AI"}{m.rejected ? " · 답 거절" : ""}</span>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm">{m.text}</p>
          {m.runId && <a href={`#/runs?run=${enc(m.runId)}`} className="mt-2 block break-all text-xs text-primary hover:underline">실행 기록 {m.runId}</a>}
        </article>)}
        {d.busy && <p role="status">답을 만들고 있어요.</p>}
      </div>
      <div className="mt-4 space-y-2">
        <Field label="보낼 말" htmlFor={inputId} help="키·토큰·로그 본문은 넣지 마세요.">
          <Textarea id={inputId} aria-describedby={`${inputId}-help`} placeholder="읽을 리소스와 CLI 설치 경로 등을 적어 주세요." maxLength={8000} disabled={disabled} value={message} onChange={(e) => setMessage(e.target.value)} />
        </Field>
        <ActionButton size="sm" disabled={disabled || !message.trim()} disabledReason={firstWhy(lockWhy, "보낼 말을 적어 주세요")} freeze={() => message} onAct={(text) => post<Draft>(`/api/observe/template-drafts/${enc(d.id)}/chat`, { message: text })}
          ok={(reply) => reply.chat.at(-1)?.rejected ? { text: reply.chat.at(-1)!.text, tone: "warn" } : "답을 받았어요"} after={() => { setMessage(""); reload(); }}>보내기</ActionButton>
      </div>
      {d.status === "proposed" && <p className="mt-3 text-sm">카드를 발급한 대화예요. 템플릿 본체를 바꾸려면 새 대화에서 새 버전을 제안하세요.</p>}
    </Section>
    <Section title="읽기 템플릿 제안" description="명령과 거르기 결과를 살핀 뒤 카드로 고정하세요.">
      {d.proposal ? <div className="space-y-4">
        <SpecPreview spec={d.proposal} check={d.check} />
        <ActionButton disabled={disabled || !previewable(d.proposal) || d.check?.ok !== true} disabledReason={firstWhy(lockWhy, [!previewable(d.proposal), "제안이 아직 완성되지 않았어요 - 대화로 마저 채워 주세요"], "정적 검사를 통과해야 카드를 받을 수 있어요 - 위 검사 결과를 확인해 주세요")} onAct={() => post<Approval>(`/api/observe/template-drafts/${enc(d.id)}/propose`, {})} after={reload}>카드 발급</ActionButton>
        {d.approvalId && <a className="block break-all text-sm text-primary hover:underline" href={`#/approvals/${enc(d.approvalId)}`}>발급한 승인 카드 보기</a>}
        <Notice>제안·정적 검사·카드 발급만으로는 실행하지 않아요. 카드 적용 뒤 아래 버전에서 시험 읽기를 하세요.</Notice>
      </div> : <EmptyState compact title="아직 제안이 없어요" hint="AI 질문에 답하면 읽기 템플릿과 거르기 결과가 여기에 보여요." />}
    </Section>
  </div>;
}

export function ObserveTemplatePage({ sourceId, draftId }: { sourceId: string; draftId?: string | null }) {
  const sources = useApi<{ sources: Source[]; skipped?: number; cliGuides?: CliGuides }>("/api/observe/sources");
  const q = useApi<{ templates: Template[]; cliGuides?: CliGuides }>(`/api/observe/sources/${enc(sourceId)}/templates`);
  const session = useStore(sessionStore);
  const isOwner = session?.person.role === "owner";
  const canTest = isOwner || session?.person.role === "approver";
  const refresh = () => { sources.reload(); q.reload(); bumpChange(); };
  if (sources.error) return <ErrorState error={sources.error} onRetry={sources.reload} />;
  if (!sources.data) return <PageSkeleton />;
  const skipped = !!sources.data.skipped && <Notice tone="warn">설정을 읽지 못한 소스 {sources.data.skipped}개는 목록에서 건너뛰었어요.</Notice>;
  const source = sources.data.sources.find((s) => s.id === sourceId);
  if (!source || source.connection.kind !== "cli-template") return <div className="space-y-6">
    <PageHeader title="명령 템플릿" />
    <StatusStrip tone="warn" label="확인 못 함" action={<Button asChild variant="outline"><a href="#/observe">모니터링으로 돌아가기</a></Button>}>
      명령 템플릿 소스를 찾지 못했어요.
    </StatusStrip>
    {skipped}
  </div>;
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const guides = q.data.cliGuides ?? sources.data.cliGuides;
  const { templates } = q.data;
  const stage = templateStage(templates);
  return <div className="space-y-6">
    <PageHeader title={`${source.name} · ${CLOUD_NAMES[source.connection.cloud ?? ""] ?? "클라우드"} 읽기 명령 템플릿`} description="대화 → 제안 → 카드 적용 → 시험 읽기 → 켜기" actions={<a href="#/observe" className="text-sm text-primary hover:underline">모니터링 소스 목록</a>} />
    {isOwner && <ObserveConnectionKind current="cli-template" compact />}
    {/* 지금 단계와 다음 할 일(ORB-367 O1-4) - 버튼은 아래 각 단계 자리에 그대로 둔다(건너뛰기 버튼 없음) */}
    <StatusStrip tone={stage.tone} label={stage.label}>{stage.text}</StatusStrip>
    {skipped}
    <p className="text-[13px] leading-[18px] text-muted-foreground">사람이 카드를 적용하기 전에는 실행하지 않아요. 시험을 통과한 뒤 사람이 켜야 정기적으로 읽어요.</p>
    <ReadOnlyCloudHelp guides={guides} platform={session?.platform} />
    {draftId && <DraftWorkspace key={draftId} sourceId={sourceId} draftId={draftId} isOwner={isOwner} refresh={refresh} />}
    <DraftLauncher sourceId={sourceId} isOwner={isOwner} />
    <div className="space-y-6" aria-label="고정 명령 템플릿 버전과 카드 적용 뒤 확인">
      {templates.length === 0 && <EmptyState compact title="아직 고정한 명령 템플릿이 없어요" hint="대화에서 제안받은 뒤 카드 발급을 누르세요." />}
      {templates.map((t) => <TemplateVersionPanel key={t.id} template={t} blockedByNewerCard={templateBlockedByNewerCard(t, templates)} newerOpen={templateNewerOpen(t, templates)} isOwner={isOwner} canTest={canTest} refresh={refresh} guides={guides} sourceLogin={source.cli ? source.cli.loginCommand : undefined} />)}
    </div>
  </div>;
}
