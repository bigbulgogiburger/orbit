// 실행 장소 — 두뇌·검사를 어디서 돌릴지 정해요. local(이 PC) · docker(컨테이너, 검사는 늘 네트워크 없음 = 격리) · ssh(두뇌만 원격, 검사는 이 PC = 격리 아님).
// 격리는 사람이 고르는 칸이 아니라 종류로 정해요. docker 장소를 고른 프로젝트만 사람 없는 자동 실행(하트비트)이 열려요.
// 프로젝트의 장소는 검사 자리를, 두뇌 프로필의 location 은 그 두뇌가 도는 자리를 정해요(#41). docker 의 "두뇌 네트워크 나감(bridge)" 은 목록·검진에 늘 보여요.
// 만들기·지우기·검진은 이 PC 전체 설정이라 owner 만, 프로젝트에 장소 고르기는 그 프로젝트의 관리자만(서버가 다시 막는다).
import { useState } from "react";
import { Container, Globe, Laptop, Plus, Server, ShieldAlert, ShieldCheck, Stethoscope, Trash2 } from "lucide-react";
import { cn } from "cn";
import { newerDoctor, toolVerdict } from "@/lib/exec-doctor";
import { ActionButton, EmptyState, ErrorState, FormActions, IdChip, NeedButtons, Notice, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why, WRAP_TABS, jumpToForm } from "@/components/common";
import { NEED_PROJECT } from "@/lib/empty";
import { execDeleteConfirm } from "@/lib/confirm";
import { SpecForm } from "@/components/spec-form";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApi } from "@/hooks/use-api";
import { usePermit } from "@/hooks/use-permit";
import { del, enc, post } from "@/lib/api";
import { bumpChange, sessionStore, toast, useStore } from "@/lib/store";

/** 고른 장소가 지금과 같아 꺼진 「바꾸기」의 이유(ORB-316 J-31 — 예전엔 마우스를 올려야 보였다). */
export const EXEC_SAME_WHY = "지금 장소와 같아요 - 다른 장소를 고르면 바꿀 수 있어요";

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
const KIND_GRAD: Record<Kind, string> = {
  local: "from-[#c9c4d8] to-[#9a94b0]",
  docker: "from-[#4fa6f2] to-[#2fbf92]",
  ssh: "from-[#ff9a6b] to-[#7c5cff]",
};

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
      <summary className="cursor-pointer">자세히(도구가 낸 원문)</summary>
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
        이 PC 의 docker 는 <b className="font-mono">{context}</b> 를 써요. 이 장소는 엔진(context)이 비어 있어 기본 엔진(default)을 찾다가 못 닿았어요.
        <span className="mt-2 flex flex-wrap gap-2">
          <ActionButton
            size="sm"
            className="rounded-full"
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
    <li className="flex flex-col gap-1.5 rounded-2xl bg-muted/50 px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-sm">{tool} 프로그램</b>
        {/* 프로그램이 이 PC 에 있는지만 — 원격·엔진에 닿는지는 아래 장소 검진(ORB-249 감사 J-32: 'ssh ✓ 사용 가능'과 원격 실패가 함께 보여 헷갈렸다) */}
        {d === null ? <Tone tone="muted">- 아직 헬스 체크 안 함</Tone> : <StateBadge k={d.ok ? "pass" : "fail"} text={toolVerdict(d)} />}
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
  return (
    <li className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-2xl bg-linear-135 text-white shadow-sm", KIND_GRAD[l.kind])}>
          <I className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <b className="min-w-0 truncate text-sm" title={l.name}>{l.name}</b>
            <span className="text-xs text-muted-foreground">{KIND_TEXT[l.kind]}</span>
            {l.builtin && <Tone tone="muted">늘 있음</Tone>}
          </div>
          {/* 고정폭은 id·해시·숫자에만 — 'Orbit 이 도는 이 PC' 같은 문장은 보통 글꼴(ORB-266) */}
          <p className="truncate text-xs text-muted-foreground" title={summary(l)}>
            {summary(l)}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <Isolation kind={l.kind} isolated={l.isolated} />
            {bridged(l) && <BridgeBadge />}
            {l.usedBy.length > 0 ? (
              <Tone tone="info">쓰는 프로젝트 {l.usedBy.length}</Tone>
            ) : (
              !l.builtin && <span className="text-muted-foreground">아직 고른 프로젝트 없음</span>
            )}
            {!l.builtin && <IdChip id={l.id} max="7rem" />}
            {doc && <StateBadge k={doc.ok ? "pass" : "fail"} text={locationVerdict(l.kind, doc.ok)} />}
            {doc?.at && <When iso={doc.at} className="text-xs" />}
            {doc && !doc.ok && doc.reason && <span className="break-words text-bad">{doc.reason}</span>}
          </div>
          {doc && !doc.ok && <DoctorDetail text={doc.detail} />}
          {doc && !doc.ok && doc.suggestContext && <SuggestContext l={l} context={doc.suggestContext} onDone={setDoc} />}
          {doc && (doc.warnings ?? []).length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-warn">
              {(doc.warnings ?? []).map((w) => (
                <li key={w} className="break-words">
                  주의: {w}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {owner && !l.builtin && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
          <ActionButton size="sm" variant="secondary" className="rounded-full" onAct={() => post<LocationDoctor>(`/api/exec-locations/${enc(l.id)}/doctor`, {})} after={setDoc}>
            <Stethoscope /> 헬스 체크
          </ActionButton>
          <ActionButton
            size="sm"
            variant="ghost"
            className="rounded-full text-bad hover:text-bad"
            onAct={() => del(`/api/exec-locations/${enc(l.id)}`)}
            confirmTitle={delAsk.title}
            confirm={delAsk.body}
            confirmLabel={delAsk.label}
            blocked={delAsk.blocked}
            danger
            ok="지웠어요"
            after={onChange}
          >
            <Trash2 /> 지우기
          </ActionButton>
        </div>
      )}
    </li>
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
          ? "검사는 이 PC 에서 돌아요(격리 아님 - 자동 실행은 열리지 않아요). 원격에서 도는 것은 모델 프로필의 location 을 이 장소로 고른 모델이에요."
          : "이 PC 에서 돌아요 - 격리가 아니라 자동 실행은 열리지 않아요(무인 로컬 실행 카드가 없으면).";
  return (
    <li className="flex flex-wrap items-center gap-2 px-3 py-3 sm:gap-3">
      <div className="min-w-0 flex-[1_1_14rem]">
        <a href={`#/projects/${encodeURIComponent(p.id)}`} title={p.name} className="block min-w-0 truncate text-sm font-semibold hover:underline">
          {p.name}
        </a>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="min-w-0 truncate text-muted-foreground" title={p.execLocation}>{p.execLocation}</span>
          {p.known ? <Isolation kind={p.kind} isolated={p.isolated} /> : <Tone tone="bad">모르는 장소 · 격리 아님</Tone>}
          {bridged(current) && <BridgeBadge />}
        </div>
      </div>
      {/* 꺼진 「바꾸기」 이유는 title 이 아니라 단추 줄 아래 오른쪽 한 줄(ORB-316 J-31 · #294) — viewer 는 고르기·바꾸기 모두 끈다(ORB-318 S124) */}
      <FormActions className="min-w-0 max-w-full gap-1.5">
        <NativeSelect size="sm" value={pick} disabled={manageWhy !== null} onChange={(e) => setPick(e.target.value)} aria-label={`실행 환경 - ${p.name}`} className="min-w-0 max-w-full">
          {!p.known && <NativeSelectOption value={p.execLocation}>{p.execLocation} (모름)</NativeSelectOption>}
          {locations.map((l) => (
            <NativeSelectOption key={l.id} value={l.name}>
              {l.name} · {KIND_TEXT[l.kind]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <ActionButton
          size="sm"
          className="rounded-full"
          disabled={manageWhy !== null || pick === p.execLocation || target === undefined}
          disabledReason={manageWhy !== null ? (quiet ? null : manageWhy) : !locations.some((l) => l.name !== p.execLocation) ? "고를 다른 실행 환경이 없어요 - 먼저 위에서 실행 환경을 만들어 주세요" : pick !== p.execLocation ? "고른 장소를 찾지 못했어요 - 목록을 새로 읽어 주세요" : EXEC_SAME_WHY}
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
      </FormActions>
    </li>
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
        <p className="text-xs text-pretty text-muted-foreground">
          검사는 늘 컨테이너 안에서 네트워크 없이 돌아요(--network none). 모델은 프로필의 location 을 이 환경으로 고르면 컨테이너 안에서 돌아요 - 클라우드 모델(claude·codex)는
          모델 네트워크를 bridge 로 해야 모델 API 에 닿아요. 이 PC 에 docker 가 있어야 하고, 원격 엔진 context 는 쓸 수 없어요.
        </p>
        {/* 340px 곁 칸이라 한 열 — 두 열이면 칸이 140px 로 좁아 예시 'node:22-bookworm'·'비우면 default(이 PC)'가 잘렸다(ORB-325 8). ssh 양식도 같게 */}
        <SpecForm
          submitLabel="docker 장소 만들기"
          fields={[
            { name: "name", label: "이름", placeholder: "box", required: true, mono: true, hint: "영어 소문자로 시작하는 2~40자" },
            { name: "image", label: "이미지", placeholder: "node:22-bookworm", required: true, mono: true },
            {
              name: "brainNetwork",
              label: "모델 네트워크",
              type: "select",
              options: [
                ["none", "없음(기본)"],
                ["bridge", "bridge - 모델이 바깥에 나감"],
              ],
              hint: "검사는 늘 네트워크 없음",
            },
            { name: "context", label: "docker context", placeholder: "비우면 default(이 PC)", mono: true, hint: "Colima·Docker Desktop 등 다른 이 PC 엔진" },
          ]}
          onSubmit={async (v) => create({ kind: "docker", name: v.name, config: { image: v.image, brainNetwork: v.brainNetwork, context: v.context } }, String(v.name))}
        />
      </TabsContent>
      <TabsContent value="ssh" className="space-y-3">
        <p className="text-xs text-pretty text-muted-foreground">
          모델 프로필의 location 을 이 장소로 고른 모델이 원격 저장소 옆 임시 작업공간에서 돌고, 바뀐 것만 이 PC 후보로 가져와요. 검사는 이 PC 에서 돌아요 - 격리가
          아니에요. 원격 저장소에 같은 커밋이 있어야 하고, 암호 질문 없이(BatchMode) 접속돼야 해요.
        </p>
        <SpecForm
          submitLabel="ssh 장소 만들기"
          fields={[
            { name: "name", label: "이름", placeholder: "build-box", required: true, mono: true },
            { name: "host", label: "호스트", placeholder: "build.example.com", required: true, mono: true },
            { name: "user", label: "사용자", placeholder: "dev", mono: true },
            { name: "port", label: "포트", type: "number", placeholder: "22" },
            { name: "remoteRoot", label: "원격 저장소 경로", placeholder: "/srv/repo", required: true, mono: true, wide: true },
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
    <div className="space-y-6">
      <PageHeader
        title="실행 환경"
        description="모델과 검사를 어디서 돌릴지 정해요. docker 에 둔 프로젝트는 사람 없는 자동 검사가 열리고, 무인 위임·진단은 모델의 실행 환경도 격리여야 열려요(무인 로컬 실행 허용 카드가 있으면 이 PC 에서도 열려요). 격리는 종류로 정하고, 사람이 고르는 칸이 아니에요."
        actions={
          owner ? (
            <Button size="sm" className="rounded-full" onClick={() => jumpToForm("new-location")}>
              <Plus /> 장소 만들기
            </Button>
          ) : undefined
        }
      />
      <Notice tone="info" icon={<ShieldCheck className="size-4" aria-hidden="true" />}>
        <b>docker</b> = 검사는 컨테이너 안(네트워크 없음) → 격리, 모델은 프로필이 고르면 컨테이너 안. <b>ssh</b> = 모델만 원격, 검사는 이 PC → 격리 아님. <b>local</b> = 이 PC →
        격리 아님. 모델이 도는 곳은 모델 프로필의 location 이 정해요.
      </Notice>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          <Section title="장소" description={`${locations.length}곳 · local 은 늘 있어요`} bodyClassName="px-2 pb-2">
            <ul className="divide-y divide-border/50">
              {locations.map((l) => (
                <LocationRow key={l.id + JSON.stringify(l.config)} l={l} owner={owner} onChange={refresh} />
              ))}
            </ul>
          </Section>
          <Section title="프로젝트별 실행 환경" description="바꾸면 그 프로젝트의 검사·자동 실행 자리가 바뀌어요(프로젝트 관리자만)" bodyClassName="px-2 pb-2">
            {projects.length === 0 ? (
              <EmptyState compact title="프로젝트가 아직 없어요" hint="저장소를 붙이면 여기서 실행 환경을 고를 수 있어요." action={<NeedButtons actions={NEED_PROJECT.actions} />} />
            ) : (
              <ul className="divide-y divide-border/50">
                {sharedWhy !== null && <li className="px-3 py-2"><Why why={sharedWhy} /></li>}
                {projects.map((p, i) => (
                  <ProjectLocation key={`${p.id}:${p.execLocation}`} p={p} locations={locations} manageWhy={manageWhys[i]!} quiet={sharedWhy !== null} onChange={refresh} />
                ))}
              </ul>
            )}
          </Section>
        </div>
        <div className="min-w-0 space-y-6">
          <Section title="도구 헬스 체크" description="docker·ssh 가 이 PC 에 있고 답하는지 - 장소의 '헬스 체크' 으로 다시 재요">
            <ul className="space-y-2">
              <ToolCard tool="docker" d={doctor.docker} />
              <ToolCard tool="ssh" d={doctor.ssh} />
            </ul>
          </Section>
          {owner ? (
            <Section title="새 장소" id="new-location">
              <AddLocation onDone={refresh} />
            </Section>
          ) : (
            <Section title="새 장소">
              <p className="text-sm text-pretty text-muted-foreground">실행 환경은 이 PC 전체 설정이라 owner 만 만들고 지워요.</p>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}
