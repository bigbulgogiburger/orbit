// 실행 장소 — 두뇌·검사를 어디서 돌릴지 정해요. local(이 PC) · docker(컨테이너, 검사는 늘 네트워크 없음 = 격리) · ssh(두뇌만 원격, 검사는 이 PC = 격리 아님).
// 격리는 사람이 고르는 칸이 아니라 종류로 정해요. docker 장소를 고른 프로젝트만 사람 없는 자동 실행(하트비트)이 열려요.
// 프로젝트의 장소는 검사 자리를, 두뇌 프로필의 location 은 그 두뇌가 도는 자리를 정해요(#41). docker 의 "두뇌 네트워크 나감(bridge)" 은 목록·검진에 늘 보여요.
// 만들기·지우기·검진은 이 PC 전체 설정이라 owner 만, 프로젝트에 장소 고르기는 그 프로젝트의 관리자만(서버가 다시 막는다).
import { useState } from "react";
import { Container, Globe, Laptop, Plus, Server, ShieldAlert, ShieldCheck, Stethoscope, Trash2 } from "lucide-react";
import { newerDoctor, toolVerdict } from "@/lib/exec-doctor";
import { ActionButton, EmptyState, ErrorState, FormActions, IdChip, NeedButtons, Notice, PageHeader, PageSkeleton, ListGroup, ListRow, Field, fieldAria, Section, StateBadge, Tone, When, Why, WRAP_TABS, jumpToForm } from "@/components/common";
import { NEED_PROJECT } from "@/lib/empty";
import { execDeleteConfirm } from "@/lib/confirm";
import { SpecForm } from "@/components/spec-form";
import { sshPaste } from "@/lib/connect-paste-fields";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApi } from "@/hooks/use-api";
import { usePermit } from "@/hooks/use-permit";
import { del, enc, post } from "@/lib/api";
import { bumpChange, sessionStore, toast, useStore } from "@/lib/store";

/** 고른 장소가 지금과 같아 꺼진 「바꾸기」의 이유(ORB-316 J-31 — 예전엔 마우스를 올려야 보였다). */
export const EXEC_SAME_WHY = "지금 장소와 같아요 - 다른 장소를 고르면 바꿀 수 있어요";
/** 자동 실행이 열리는 조건(ORB-330 ①②) - 머리 설명을 한 줄로 줄이면서 접힌 안내로 옮겼다. 사실은 그대로 둔다. */
export const EXEC_AUTO_NOTE = "docker 에 둔 프로젝트는 사람 없는 자동 검사가 열려요. 무인 위임·진단은 모델의 실행 환경도 격리여야 열려요(무인 로컬 실행 허용 카드가 있으면 이 PC 에서도 열려요). 격리는 종류로 정하고, 사람이 고르는 칸이 아니에요.";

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
  /** 이 데몬에서 누른 마지막 장소 검진(ORB-297 S61) — 설정이 바뀌었거나 데몬을 다시 켰으면 null */
  lastDoctor?: LocationDoctor | null;
};
type ToolDoctor = { tool: "docker" | "ssh"; ok: boolean; version: string | null; reason: string | null; at: string; detail?: string | null };
type ProjectRow = { id: string; name: string; execLocation: string; kind: Kind | null; isolated: boolean; known: boolean };
type Overview = { locations: Location[]; doctor: { docker: ToolDoctor | null; ssh: ToolDoctor | null }; projects: ProjectRow[] };
type LocationDoctor = { location: string; kind: Kind; ok: boolean; reason: string | null; warnings?: string[]; suggestContext?: string | null; detail?: string | null; at?: string };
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

/** 두뇌가 바깥에 나가는 docker 장소 — 색 + 글자 + 기호(격리 표시는 그대로지만 사람이 알아야 한다). */
function BridgeBadge() {
  return (
    <Tone tone="warn" title="이 장소에서 도는 모델은 컨테이너 밖(모델 API 등)에 닿아요. 검사는 늘 네트워크 없음이에요.">
      <Globe className="size-3.5" aria-hidden="true" /> 모델이 네트워크에 나감
    </Tone>
  );
}

/** 격리 표시 — 색 + 글자 + 기호. */
function Isolation({ kind, isolated }: { kind: Kind | null; isolated: boolean }) {
  if (isolated)
    return (
      <Tone tone="ok">
        <ShieldCheck className="size-3.5" aria-hidden="true" /> 격리
      </Tone>
    );
  return (
    // 같은 '격리 아님'은 장소 종류와 상관없이 같은 색(ORB-295 J-36 — local 회색·ssh 주황이 섞였다)
    <Tone tone="warn">
      <ShieldAlert className="size-3.5" aria-hidden="true" /> {kind === "ssh" ? "격리 아님 · 검사는 이 PC" : "격리 아님"}
    </Tone>
  );
}

/** 검진 실패 원문(docker·ssh 가 낸 글) — 요약은 위에 한국어로, 원문은 접어서 끝까지(ORB-249). */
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
 * context 를 비운 docker 장소가 기본 엔진에 못 닿았을 때 — 검진이 찾은 이 PC 엔진 context 로 바꾸기(ORB-249, 맥 Docker Desktop = desktop-linux).
 * 검진 단추가 전체 owner 에게만 있어 이 칸도 owner 에게만 보인다. 서버가 바꾸기 직전에 이 PC 엔진인지 다시 본다(원격이면 거절). 바꾼 뒤 바로 다시 검진한다.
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
            ok="엔진을 바꿨어요 - 다시 헬스 체크했어요"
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

/** 장소 검진 결과 표지 글 — 무엇에 닿았는지(원격·엔진)를 말한다. 도구 표의 '이 PC 에 있음'과 헷갈리지 않게. */
const locationVerdict = (kind: Kind, ok: boolean): string =>
  // 실패는 '검진 실패'까지만 — 닿았는데 원격 저장소가 없는 것처럼 왜 실패했는지는 아래 이유 줄이 말한다(Codex 249 r2)
  kind === "ssh" ? (ok ? "원격 연결 됨" : "원격 헬스 체크 실패") : kind === "docker" ? (ok ? "엔진 연결 됨" : "엔진 헬스 체크 실패") : ok ? "쓸 수 있음" : "쓸 수 없음";

function ToolCard({ tool, d }: { tool: "docker" | "ssh"; d: ToolDoctor | null }) {
  return (
    <li className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-sm">{tool} 프로그램</b>
        {/* 프로그램이 이 PC 에 있는지만 — 원격·엔진에 닿는지는 아래 장소 검진(ORB-249 감사 J-32: 'ssh ✓ 사용 가능'과 원격 실패가 함께 보여 헷갈렸다) */}
        {d === null ? <Tone tone="muted"><span aria-hidden="true">○</span> 아직 헬스 체크 안 함</Tone> : <StateBadge k={d.ok ? "pass" : "fail"} text={toolVerdict(d)} />}
        {d && <When iso={d.at} className="ml-auto text-xs" />}
      </div>
      {d?.version && <p className="truncate font-mono text-xs text-muted-foreground" title={d.version}>{d.version}</p>}
      {d && !d.ok && d.reason && <p className="text-xs break-words text-bad">{d.reason}</p>}
      {d && !d.ok && <DoctorDetail text={d.detail} />}
    </li>
  );
}

function LocationRow({ l, owner, onChange }: { l: Location; owner: boolean; onChange: () => void }) {
  const [mine, setDoc] = useState<LocationDoctor | null>(null);
  const doc = newerDoctor(mine, l.lastDoctor);
  const I = KIND_ICON[l.kind];
  const delAsk = execDeleteConfirm(l.name, l.usedBy.length);
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="min-w-0">
      <ListRow className="flex-wrap sm:flex-nowrap [&>div:last-child]:min-w-0 [&>div:last-child]:max-w-full [&>div:last-child]:shrink [&>button>span:last-child]:flex-wrap [&>button>span:last-child]:max-w-full [&>button>span:last-child]:shrink" icon={<I className="size-4" />} title={<>{l.name}<span className="sr-only">{expanded ? "상세 접기" : "상세 펼치기"}</span></>} titleText={l.name} meta={`${KIND_TEXT[l.kind]} · 쓰는 프로젝트 ${l.usedBy.length}개`}
        onClick={() => setExpanded((v) => !v)}
        badges={<><Isolation kind={l.kind} isolated={l.isolated} />{doc ? <StateBadge k={doc.ok ? "pass" : "fail"} text={locationVerdict(l.kind, doc.ok)} /> : <Tone tone="muted"><span aria-hidden="true">○</span> 확인 전</Tone>}{bridged(l) && <BridgeBadge />}</>}
        action={owner && !l.builtin ? <ActionButton size="sm" variant="outline" onAct={() => post<LocationDoctor>(`/api/exec-locations/${enc(l.id)}/doctor`, {})} after={setDoc}><Stethoscope /> 헬스 체크</ActionButton> : undefined} />
      {/* 헬스 체크 실패의 이유와 고치는 길은 펼치지 않아도 줄 바로 아래에(저장된 실패도 같다) */}
      {doc && !doc.ok && (doc.reason || (owner && doc.suggestContext)) && (
        <div className="space-y-2 px-3 pb-2 text-sm">
          {doc.reason && <p role="status" className="break-words text-bad">{doc.reason}</p>}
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

/** 프로젝트 한 줄 — 장소를 고르고 확인창으로 바꾼다. 확인창을 연 사이 그 프로젝트의 장소가 바뀌면 막는다. */
function ProjectLocation({ p, locations, manageWhy, quiet, onChange }: { p: ProjectRow; locations: Location[]; manageWhy: string | null; quiet: boolean; onChange: () => void }) {
  const [pick, setPick] = useState(p.execLocation);
  const target = locations.find((l) => l.name === pick || l.id === pick);
  const current = locations.find((l) => l.name === p.execLocation || l.id === p.execLocation);
  const effect =
    target === undefined
      ? ""
      : target.isolated
        ? `검사가 컨테이너(네트워크 없음) 안에서 돌고, 사람 없는 자동 검사(하트비트)가 열려요. 무인 위임·진단은 모델의 실행 환경도 격리여야 열려요.${bridged(target) ? " 이 장소를 고른 모델은 네트워크에 나가요(bridge)." : ""}`
        : target.kind === "ssh"
          ? "검사는 이 PC 에서 돌아요(격리 아님 - 자동 실행은 열리지 않아요). 모델의 실행 환경을 이 장소로 고르면 그 모델은 원격에서 돌아요."
          : "이 PC 에서 돌아요 - 격리가 아니라 자동 실행은 열리지 않아요(무인 로컬 실행 카드가 없으면).";
  return (
    <ListRow className="flex-wrap sm:flex-nowrap [&>div:last-child]:min-w-0 [&>div:last-child]:max-w-full [&>div:last-child]:shrink" title={<a href={`#/projects/${encodeURIComponent(p.id)}`} title={p.name} className="inline-flex min-h-6 items-center hover:underline">{p.name}</a>}
      meta={current?.name ?? "확인 못 함"}
      badges={<>{p.known ? <Isolation kind={p.kind} isolated={p.isolated} /> : <Tone tone="bad">? 모르는 장소 · 격리 아님</Tone>}{bridged(current) && <BridgeBadge />}</>}
      action={
      <FormActions className="min-w-0 max-w-full gap-1.5">
        <Field label="바꿀 장소" htmlFor={`project-location-${p.id}`} className="[&>label]:sr-only"><NativeSelect {...fieldAria(`project-location-${p.id}`)} size="sm" value={pick} disabled={manageWhy !== null} onChange={(e) => setPick(e.target.value)} aria-label={`실행 환경 - ${p.name}`} className="min-w-0 max-w-full">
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
          disabledReason={manageWhy !== null ? (quiet ? null : manageWhy) : target === undefined ? "고른 장소를 찾지 못했어요 - 목록을 새로 읽어 주세요" : null}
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

function AddLocation({ onDone }: { onDone: () => void }) {
  const create = async (body: unknown, name: string) => {
    await post("/api/exec-locations", body);
    toast(`만들었어요: ${name}`, "ok");
    onDone();
  };
  return (
    <Tabs defaultValue="docker" className="gap-4">
      <TabsList className={WRAP_TABS}>
        <TabsTrigger value="docker">docker · 격리</TabsTrigger>
        <TabsTrigger value="ssh">ssh · 원격 모델</TabsTrigger>
      </TabsList>
      <TabsContent value="docker" className="space-y-3">
        <SpecForm
          submitLabel="장소 저장"
          fields={[
            { name: "name", label: "이름", placeholder: "box", required: true, mono: true, hint: "영어 소문자로 시작하는 2~40자" },
            { name: "image", label: "이미지", hint: "검사는 컨테이너 안에서 네트워크 없이 돌아요", placeholder: "node:22-bookworm", required: true, mono: true },
            {
              name: "brainNetwork",
              label: "모델 네트워크",
              type: "select",
              options: [
                ["none", "없음(기본)"],
                ["bridge", "bridge - 모델이 바깥에 나감"],
              ],
              hint: "검사는 늘 네트워크 없음. claude·codex 같은 클라우드 모델은 bridge 여야 모델 API 에 닿아요.",
            },
            { name: "context", label: "docker context", placeholder: "비우면 default(이 PC)", mono: true, hint: "Colima·Docker Desktop 등 다른 이 PC 엔진" },
          ]}
          onSubmit={async (v) => create({ kind: "docker", name: v.name, config: { image: v.image, brainNetwork: v.brainNetwork, context: v.context } }, String(v.name))}
        />
      </TabsContent>
      <TabsContent value="ssh" className="space-y-3">
        <SpecForm
          submitLabel="장소 저장"
          fields={[
            { name: "name", label: "이름", placeholder: "build-box", required: true, mono: true },
            { name: "host", label: "호스트", hint: "모델만 원격에서 돌고 검사는 이 PC 에서 돌아요. 격리는 아니에요", placeholder: "build.example.com", required: true, mono: true, paste: text => sshPaste(text, "exec") },
            { name: "user", label: "사용자", placeholder: "dev", mono: true },
            { name: "port", label: "포트", type: "number", placeholder: "22" },
            { name: "remoteRoot", label: "원격 저장소 경로", hint: "같은 commit 이 있는 저장소와 비밀번호 질문 없는 접속이 필요해요", placeholder: "/srv/repo", required: true, mono: true, wide: true },
          ]}
          onSubmit={async (v) => create({ kind: "ssh", name: v.name, config: { host: v.host, user: v.user, port: v.port, remoteRoot: v.remoteRoot } }, String(v.name))}
        />
      </TabsContent>
    </Tabs>
  );
}

export function ExecPage() {
  const session = useStore(sessionStore);
  const permit = usePermit();
  const [adding, setAdding] = useState(false);
  const q = useApi<Overview>("/api/exec-locations");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data || !session) return <PageSkeleton />;
  const owner = session.person.role === "owner";
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  const { locations, doctor, projects } = q.data;
  // 실행 장소 바꾸기는 그 프로젝트 관리 권한(서버 canManageProject) — 화면도 같은 판정으로 미리 끈다(ORB-318 S124).
  // 모든 줄의 이유가 같으면(viewer 등) 칸 머리에 한 번만, 줄마다 되풀이하지 않는다.
  const manageWhys = projects.map((p) => permit.why("manage", p.id));
  const sharedWhy = manageWhys.length > 0 && manageWhys.every((w) => w !== null && w === manageWhys[0]) ? manageWhys[0]! : null;
  return (
    <div className="space-y-7">
      <PageHeader
        title="실행 환경"
        description="모델과 검사를 어디서 돌릴지 정해요."
        actions={
          owner ? (
            <Button size="sm" variant={adding ? "outline" : "default"} className="rounded-md" onClick={() => { setAdding(true); requestAnimationFrame(() => jumpToForm("new-location")); }}>
              <Plus /> 장소 만들기
            </Button>
          ) : undefined
        }
      />
      <details className="text-xs text-muted-foreground"><summary className="min-h-6 cursor-pointer">자동 실행이 열리는 조건</summary><Why why={EXEC_AUTO_NOTE} /></details>
      <ListGroup title="장소" count={locations.length} aria-label="실행 환경의 장소">
        {locations.map((l) => <LocationRow key={l.id + JSON.stringify(l.config)} l={l} owner={owner} onChange={refresh} />)}
      </ListGroup>
      <Section title="도구 헬스 체크" description="프로그램 설치 여부와 장소 연결 결과는 서로 달라요.">
        {/* 위 '장소' 목록과 같은 모양(테두리 상자 하나 + 선으로 나눈 줄) - 회색 상자 두 개에 상태색 글을 올리지 않는다 */}
        <ul className="surface divide-y divide-border overflow-hidden"><ToolCard tool="docker" d={doctor.docker} /><ToolCard tool="ssh" d={doctor.ssh} /></ul>
      </Section>
      <Section title="프로젝트별 실행 환경">
        <Why why={sharedWhy} />
        {projects.length > 0 && <p className="mb-3 text-xs text-muted-foreground">{locations.length < 2 ? "고를 다른 실행 환경이 없어요 - 먼저 실행 환경을 만들어 주세요" : EXEC_SAME_WHY}</p>}
        {projects.length === 0 ? <EmptyState title="프로젝트가 아직 없어요" hint="저장소를 붙이면 실행 환경을 고를 수 있어요." action={<span className="secondary-actions contents"><NeedButtons actions={NEED_PROJECT.actions} /></span>} /> :
          <ListGroup aria-label="프로젝트별 실행 환경" className="[--list-row-action-width:21rem]">{projects.map((p, i) => <ProjectLocation key={`${p.id}:${p.execLocation}`} p={p} locations={locations} manageWhy={manageWhys[i]!} quiet={sharedWhy !== null} onChange={refresh} />)}</ListGroup>}
      </Section>
      {owner && adding && <Section variant="boxed" title="새 장소" id="new-location"><AddLocation onDone={() => { setAdding(false); refresh(); }} /></Section>}
      {!owner && <Why why="실행 환경은 이 PC 전체 설정이라 전체 owner 만 만들고 지워요." />}
    </div>
  );
}
