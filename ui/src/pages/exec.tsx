// 실행 장소 - 두뇌·검사를 어디서 돌릴지 정해요. local(이 PC) · docker(컨테이너, 검사는 늘 네트워크 없음 = 격리) · ssh(두뇌만 원격, 검사는 이 PC = 격리 아님).
// 격리는 사람이 고르는 칸이 아니라 종류로 정해요. docker 장소를 고른 프로젝트만 사람 없는 자동 실행(하트비트)이 열려요.
// 프로젝트의 장소는 검사 자리를, 두뇌 프로필의 location 은 그 두뇌가 도는 자리를 정해요(#41). docker 의 "두뇌 네트워크 나감(bridge)" 은 목록·검진에 늘 보여요.
// 만들기·지우기·검진은 이 PC 전체 설정이라 owner 만, 프로젝트에 장소 고르기는 그 프로젝트의 관리자만(서버가 다시 막는다).
import { useState } from "react";
import { Container, Globe, Laptop, Plus, Server, ShieldAlert, ShieldCheck, Stethoscope, Trash2 } from "lucide-react";
import { doctorReasonText, newerDoctor, toolVerdict } from "@/lib/exec-doctor";
import { ActionButton, EmptyState, ErrorState, FormActions, IdChip, NeedButtons, Notice, PageHeader, PageSkeleton, ListGroup, ListRow, Field, fieldAria, Section, StateBadge, Tone, When, Why } from "@/components/common";
import { NEED_PROJECT } from "@/lib/empty";
import { execDeleteConfirm } from "@/lib/confirm";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useApi } from "@/hooks/use-api";
import { usePermit } from "@/hooks/use-permit";
import { del, enc, post } from "@/lib/api";
import { bumpChange, sessionStore, useStore } from "@/lib/store";

/** 고른 장소가 지금과 같아 꺼진 「바꾸기」의 이유(ORB-316 J-31 - 예전엔 마우스를 올려야 보였다). */
export const EXEC_SAME_WHY = "지금 실행 환경과 같아요 - 다른 실행 환경을 고르면 바꿀 수 있어요";
const DOCKER_MODEL_NOTE = "자동 위임과 진단은 모델도 docker에서 돌아야 해요.";
/** 자동 실행이 열리는 조건(ORB-330 ①②) - 머리 설명을 한 줄로 줄이면서 접힌 안내로 옮겼다. 사실은 그대로 둔다. */
export const EXEC_AUTO_NOTE = [
  "프로젝트의 실행 환경이 docker면 자동 검사를 해요.",
  DOCKER_MODEL_NOTE,
  "이 PC 무인 실행을 허용하면 이 PC에서도 자동으로 실행돼요.",
  "격리는 실행 환경 종류에 따라 정해져요.",
];

type Kind = "local" | "docker" | "ssh";
type Location = {
  id: string;
  kind: Kind;
  name: string;
  config: { image?: string; network?: string; brainNetwork?: "none" | "bridge"; context?: string | null; host?: string; user?: string | null; port?: number | null; remoteRoot?: string };
  isolated: boolean;
  createdAt: string | null;
  builtin: boolean;
  usedBy: { id: string; name: string }[];
  /** 이 데몬에서 누른 마지막 장소 검진(ORB-297 S61) - 설정이 바뀌었거나 데몬을 다시 켰으면 null */
  lastDoctor?: LocationDoctor | null;
  hostKeyUnreadable?: true;
};
type ToolDoctor = { tool: "docker" | "ssh"; ok: boolean; version: string | null; reason: string | null; at: string; detail?: string | null };
type ProjectRow = { id: string; name: string; execLocation: string; kind: Kind | null; isolated: boolean; known: boolean };
type Overview = { locations: Location[]; doctor: { docker: ToolDoctor | null; ssh: ToolDoctor | null }; projects: ProjectRow[] };
type LocationDoctor = { location: string; kind: Kind; ok: boolean; reason: string | null; warnings?: string[]; suggestContext?: string | null; detail?: string | null; at?: string; commitMissing?: true; unreachable?: true };
const KIND_TEXT: Record<Kind, string> = { local: "이 PC", docker: "컨테이너(docker)", ssh: "원격(ssh)" };
const KIND_ICON: Record<Kind, typeof Laptop> = { local: Laptop, docker: Container, ssh: Server };

const bridged = (l: Location | undefined): boolean => l?.kind === "docker" && l.config.brainNetwork === "bridge";

function summary(l: Location): string {
  if (l.kind === "docker") return `${l.config.image ?? "?"} · 검사 네트워크 없음${l.config.context ? ` · context ${l.config.context}` : ""}`;
  if (l.kind === "ssh") {
    const who = l.config.user ? `${l.config.user}@` : "";
    const port = l.config.port ? `:${l.config.port}` : "";
    return `${who}${l.config.host ?? "?"}${port} · ${l.config.remoteRoot ?? "?"}`;
  }
  return "Orbit 이 도는 이 PC";
}

/** 두뇌가 바깥에 나가는 docker 장소 - 색 + 글자 + 기호(격리 표시는 그대로지만 사람이 알아야 한다). */
function BridgeBadge() {
  return (
    <Tone tone="warn" title="이 실행 환경에서 도는 모델은 컨테이너 밖(모델 API 등)에 닿아요. 검사는 늘 네트워크 없음이에요.">
      <Globe className="size-3.5" aria-hidden="true" /> 모델이 네트워크에 나감
    </Tone>
  );
}

/** 격리 표시 - 색 + 글자 + 기호. */
function Isolation({ kind, isolated }: { kind: Kind | null; isolated: boolean }) {
  if (isolated)
    return (
      <Tone tone="ok">
        <ShieldCheck className="size-3.5" aria-hidden="true" /> 격리
      </Tone>
    );
  return (
    // 같은 '격리 아님'은 장소 종류와 상관없이 같은 색(ORB-295 J-36 - local 회색·ssh 주황이 섞였다)
    <Tone tone="warn">
      <ShieldAlert className="size-3.5" aria-hidden="true" /> {kind === "ssh" ? "격리 아님 · 검사는 이 PC" : "격리 아님"}
    </Tone>
  );
}

/** 검진 실패 원문(docker·ssh 가 낸 글) - 요약은 위에 한국어로, 원문은 접어서 끝까지(ORB-249). */
function DoctorDetail({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="min-h-6 cursor-pointer">자세히(도구가 낸 원문)</summary>
      <pre className="mt-1 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</pre>
    </details>
  );
}

/**
 * context 를 비운 docker 장소가 기본 엔진에 못 닿았을 때 - 검진이 찾은 이 PC 엔진 context 로 바꾸기(ORB-249, 맥 Docker Desktop = desktop-linux).
 * 검진 버튼이 전체 owner 에게만 있어 이 칸도 owner 에게만 보인다. 서버가 바꾸기 직전에 이 PC 엔진인지 다시 본다(원격이면 거절). 바꾼 뒤 바로 다시 검진한다.
 */
function SuggestContext({ l, context, onDone }: { l: Location; context: string; onDone: (d: LocationDoctor) => void }) {
  return (
    <div className="mt-2">
      <Notice tone="info">
        기본 엔진에 연결하지 못했어요. 이 PC 에서 찾은 엔진으로 바꿀 수 있어요. <IdChip id={context} />
        <span className="mt-2 flex flex-wrap gap-2">
          <ActionButton
            size="sm"
            variant="outline"
            className="rounded-md"
            confirmTitle="이 엔진으로 바꿀까요?"
            confirm={`실행 환경 ${l.name} 의 docker 엔진을 '${context}' 로 바꿔요. 이미지·네트워크 설정은 그대로예요. 이 PC 의 엔진인지 바꾸기 직전에 다시 확인해요.`}
            confirmLabel="바꾸기"
            ok="엔진을 바꿨어요. 아래에서 연결 결과를 확인해 주세요."
            onAct={async () => {
              await post(`/api/exec-locations/${enc(l.id)}/context`, { context });
              return post<LocationDoctor>(`/api/exec-locations/${enc(l.id)}/doctor`, {});
            }}
            after={(d) => { onDone(d); bumpChange(); }}
          >
            이 엔진으로 바꾸기
          </ActionButton>
        </span>
      </Notice>
    </div>
  );
}

function locationVerdict({ kind, ok, unreachable }: LocationDoctor): string {
  if (ok) return kind === "ssh" ? "원격 연결 됨" : kind === "docker" ? "엔진 연결 됨" : "쓸 수 있음";
  if (unreachable && kind === "ssh") return "원격에 닿지 못했어요";
  if (unreachable && kind === "docker") return "엔진에 닿지 못했어요";
  return "확인에 실패했어요";
}

function ToolCard({ tool, d }: { tool: "docker" | "ssh"; d: ToolDoctor | null }) {
  return (
    <li className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-sm">{tool} 프로그램</b>
        {/* 프로그램이 이 PC 에 있는지만 - 원격·엔진에 닿는지는 아래 장소 검진(ORB-249 감사 J-32: 'ssh ✓ 사용 가능'과 원격 실패가 함께 보여 헷갈렸다) */}
        {d === null ? <Tone tone="muted"><span aria-hidden="true">○</span> 아직 연결 확인 전</Tone> : <StateBadge k={d.ok ? "pass" : "fail"} text={toolVerdict(d)} />}
        {d && <When iso={d.at} className="ml-auto text-xs" />}
      </div>
      {d?.version && <p className="truncate font-mono text-xs text-muted-foreground" title={d.version}>{d.version}</p>}
      {d && !d.ok && d.reason && <p className="text-xs break-words text-bad">{doctorReasonText(d.reason)}</p>}
      {d && !d.ok && <DoctorDetail text={d.detail} />}
    </li>
  );
}

function LocationRow({ l, owner, onChange }: { l: Location; owner: boolean; onChange: () => void }) {
  const [mine, setDoc] = useState<LocationDoctor | null>(null);
  const doc = l.hostKeyUnreadable ? null : newerDoctor(mine, l.lastDoctor);
  const I = KIND_ICON[l.kind];
  const delAsk = execDeleteConfirm(l.name, l.usedBy.length);
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="min-w-0">
      <ListRow className="flex-wrap sm:flex-nowrap [&>div:last-child]:min-w-0 [&>div:last-child]:max-w-full [&>div:last-child]:shrink [&>button>span:last-child]:flex-wrap [&>button>span:last-child]:max-w-full [&>button>span:last-child]:shrink" icon={<I className="size-4" />} title={<>{l.name}<span className="sr-only">{expanded ? "상세 접기" : "상세 펼치기"}</span></>} titleText={l.name} meta={`${KIND_TEXT[l.kind]} · 쓰는 프로젝트 ${l.usedBy.length}개`}
        onClick={() => setExpanded((v) => !v)}
        badges={<><Isolation kind={l.kind} isolated={l.isolated} />
          {l.hostKeyUnreadable ? <StateBadge k="HOLD" text="서버 열쇠를 읽지 못했어요" />
            : doc ? <StateBadge k={doc.ok ? "pass" : "fail"} text={locationVerdict(doc)} />
            : <Tone tone="muted"><span aria-hidden="true">○</span> 확인 전</Tone>}
          {doc?.commitMissing && <StateBadge k="HOLD" text="커밋 받기 전 실행 대기" />}{bridged(l) && <BridgeBadge />}
        </>}
        action={owner && !l.builtin ? <ActionButton size="sm" variant="outline" onAct={() => post<LocationDoctor>(`/api/exec-locations/${enc(l.id)}/doctor`, {})} after={setDoc}><Stethoscope /> 연결 확인</ActionButton> : undefined} />
      {/* 연결 확인 실패의 이유와 고치는 길은 펼치지 않아도 줄 바로 아래에(저장된 실패도 같다) */}
      {doc && !doc.ok && (doc.reason || (owner && doc.suggestContext)) && (
        <div className="space-y-2 px-3 pb-2 text-sm">
          {doc.reason && <p role="status" className="break-words text-bad">{doctorReasonText(doc.reason)}</p>}
          {doc && !doc.ok && owner && doc.suggestContext && <SuggestContext l={l} context={doc.suggestContext} onDone={setDoc} />}
        </div>
      )}
      <div hidden={!expanded} className="space-y-3 border-t border-border p-3 text-sm">
        <p className="break-words">{summary(l)}</p>
        <IdChip id={l.id} />
        {doc?.at && <When iso={doc.at} />}
        {doc && !doc.ok && <DoctorDetail text={doc.detail} />}
        {doc && (doc.warnings ?? []).map((w) => <p key={w} className="break-words text-warn">주의: {w}</p>)}
        {owner && !l.builtin && <ActionButton size="sm" variant="ghost" className="text-bad" onAct={() => del(`/api/exec-locations/${enc(l.id)}`)} confirmTitle={delAsk.title} confirm={delAsk.body} confirmLabel={delAsk.label} blocked={delAsk.blocked} danger ok="지웠어요" after={onChange}><Trash2 /> 지우기</ActionButton>}
      </div>
    </div>
  );
}

/** 프로젝트 한 줄 - 장소를 고르고 확인창으로 바꾼다. 확인창을 연 사이 그 프로젝트의 장소가 바뀌면 막는다. */
function ProjectLocation({ p, locations, manageWhy, quiet, onChange }: { p: ProjectRow; locations: Location[]; manageWhy: string | null; quiet: boolean; onChange: () => void }) {
  const [pick, setPick] = useState(p.execLocation);
  const target = locations.find((l) => l.name === pick || l.id === pick);
  const current = locations.find((l) => l.name === p.execLocation || l.id === p.execLocation);
  const effect =
    target === undefined
      ? ""
      : target.isolated
        ? `자동 검사는 네트워크 없이 docker 안에서 돌아요. ${DOCKER_MODEL_NOTE}${bridged(target) ? " 이 실행 환경을 고른 모델은 네트워크에 나가요(bridge)." : ""}`
        : target.kind === "ssh"
          ? "검사는 이 PC에서 돌아요. 자동 검사를 하려면 이 PC 무인 실행을 허용해 주세요. 모델에 이 실행 환경을 지정하면 모델은 원격에서 돌아요."
          : "검사는 이 PC에서 돌아요. 자동 검사와 위임, 진단은 이 PC 무인 실행을 허용해야 해요.";
  return (
    <ListRow className="flex-wrap sm:flex-nowrap [&>div:last-child]:min-w-0 [&>div:last-child]:max-w-full [&>div:last-child]:shrink" title={<a href={`#/projects/${encodeURIComponent(p.id)}`} title={p.name} className="inline-flex min-h-6 items-center hover:underline">{p.name}</a>}
      meta={current?.name ?? "확인 못 함"}
      badges={<>{p.known ? <Isolation kind={p.kind} isolated={p.isolated} /> : <Tone tone="bad">? 모르는 실행 환경 · 격리 아님</Tone>}{bridged(current) && <BridgeBadge />}</>}
      action={
      <FormActions className="min-w-0 max-w-full gap-1.5">
        <Field label="바꿀 실행 환경" htmlFor={`project-location-${p.id}`} className="[&>label]:sr-only"><NativeSelect {...fieldAria(`project-location-${p.id}`)} size="sm" value={pick} disabled={manageWhy !== null} onChange={(e) => setPick(e.target.value)} aria-label={`실행 환경 - ${p.name}`} className="min-w-0 max-w-full">
          {!p.known && <NativeSelectOption value={p.execLocation}>{p.execLocation} (모름)</NativeSelectOption>}
          {locations.map((l) => (
            <NativeSelectOption key={l.id} value={l.name}>
              {l.name} · {KIND_TEXT[l.kind]}
            </NativeSelectOption>
          ))}
        </NativeSelect></Field>
        <ActionButton
          size="sm"
          variant="outline"
          disabled={manageWhy !== null || pick === p.execLocation || target === undefined}
          disabledReason={manageWhy !== null ? (quiet ? null : manageWhy) : target === undefined ? "고른 실행 환경을 찾지 못했어요 - 목록을 새로 읽어 주세요" : null}
          freeze={() => ({ from: p.execLocation, to: pick })}
          changed={(f) => f.from !== p.execLocation}
          onAct={(f) => post(`/api/projects/${enc(p.id)}/exec-location`, { location: f.to })}
          confirmTitle="실행 환경을 바꿀까요?"
          confirm={
            <>
              <b>{p.name}</b> 의 실행 환경을 <b>{p.execLocation}</b> → <b>{pick}</b> 로 바꿔요. {effect}
            </>
          }
          confirmLabel="바꾸기"
          ok="바꿨어요"
          after={onChange}
        >
          바꾸기
        </ActionButton>
      </FormActions>}
    />
  );
}

export function ExecPage() {
  const session = useStore(sessionStore);
  const permit = usePermit();
  const q = useApi<Overview>("/api/exec-locations");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data || !session) return <PageSkeleton />;
  const owner = session.person.role === "owner";
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  const { locations, doctor, projects } = q.data;
  // 실행 장소 바꾸기는 그 프로젝트 관리 권한(서버 canManageProject) - 화면도 같은 판정으로 미리 끈다(ORB-318 S124).
  // 모든 줄의 이유가 같으면(viewer 등) 칸 머리에 한 번만, 줄마다 되풀이하지 않는다.
  const manageWhys = projects.map((p) => permit.why("manage", p.id));
  const sharedWhy = manageWhys.length > 0 && manageWhys.every((w) => w !== null && w === manageWhys[0]) ? manageWhys[0]! : null;
  return (
    <div className="space-y-7">
      <PageHeader
        title="실행 환경"
        description="모델과 검사를 어디서 돌릴지 정해요."
        actions={
          owner ? <Button asChild size="sm" className="rounded-md">
            <a href="#/exec/new"><Plus /> 실행 환경 만들기</a>
          </Button> : undefined
        }
      />
      <details className="text-xs text-muted-foreground">
        <summary className="min-h-6 cursor-pointer">무인 실행 조건</summary>
        <ul className="list-disc space-y-1 ps-4">{EXEC_AUTO_NOTE.map(line => <li key={line}>{line}</li>)}</ul>
      </details>
      <ListGroup title="등록된 실행 환경" count={locations.length} aria-label="등록된 실행 환경">
        {locations.map((l) => <LocationRow key={l.id + JSON.stringify(l.config)} l={l} owner={owner} onChange={refresh} />)}
      </ListGroup>
      <Section title="도구 연결 확인" description="프로그램이 깔려 있는지와 실행 환경에 연결되는지를 따로 확인해요.">
        {/* 위 실행 환경 목록과 같은 모양(테두리 상자 하나 + 선으로 나눈 줄) - 회색 상자 두 개에 상태색 글을 올리지 않는다 */}
        <ul className="surface divide-y divide-border overflow-hidden"><ToolCard tool="docker" d={doctor.docker} /><ToolCard tool="ssh" d={doctor.ssh} /></ul>
      </Section>
      <Section title="프로젝트별 실행 환경">
        <Why why={sharedWhy} />
        {projects.length > 0 && <p className="mb-3 text-xs text-muted-foreground">{locations.length < 2 ? "고를 다른 실행 환경이 없어요 - 먼저 실행 환경을 만들어 주세요" : EXEC_SAME_WHY}</p>}
        {projects.length === 0 ? <EmptyState title="프로젝트가 아직 없어요" hint="저장소를 붙이면 실행 환경을 고를 수 있어요." action={<span className="secondary-actions contents"><NeedButtons actions={NEED_PROJECT.actions} /></span>} /> :
          <ListGroup aria-label="프로젝트별 실행 환경" className="[--list-row-action-width:21rem]">{projects.map((p, i) => <ProjectLocation key={`${p.id}:${p.execLocation}`} p={p} locations={locations} manageWhy={manageWhys[i]!} quiet={sharedWhy !== null} onChange={refresh} />)}</ListGroup>}
      </Section>
      {!owner && <Why why="실행 환경은 이 PC 전체 설정이라 전체 owner 만 만들고 지워요." />}
    </div>
  );
}
