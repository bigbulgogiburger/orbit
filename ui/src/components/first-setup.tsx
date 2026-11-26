// 첫 세팅(ORB-196) - 에이전트가 하나도 없을 때만 홈에 뜨는 카드. ① 두뇌 연결 ② 예산 ③ 첫 프로젝트·저장소 ④ 첫 에이전트.
// 서버에 "끝냈다" 표시를 두지 않는다: 에이전트가 생기면 홈이 이 카드를 더 그리지 않고, 단계가 됐는지는 지금 데이터로 다시 계산한다(lib/setup.ts).
// 모든 변경은 이미 있는 API(두뇌·예산·저장소·에이전트)를 그대로 부른다 - 권한·CSRF·감사는 그 API 가 한다. 예산은 30 을 칸에 채워 둘 뿐,
// 사람이 "정하기"를 누르기 전에는 정책이 생기지 않는다. 전체 owner 가 아니면 진행 상태와 이유만 보인다(버튼 없음).
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BrainCircuit, Bot, Check, FolderGit2, Infinity as InfinityIcon, RefreshCw, Stethoscope, Wallet } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ActionButton, EmptyState, Field, NeedButtons, Notice, Section, Tone, Why, fieldAria } from "@/components/common";
import { Mascot } from "@/components/mascot";
import { useApi, type ApiState } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { enc, get, post } from "@/lib/api";
import { BRAIN_LINK, NEED_BRAIN, PROBE_NOT_YET, PROBE_STATE, pickableBrains, readProbe } from "@/lib/brains";
import type { ToneName } from "@/lib/labels";
import { BUDGET_DEFAULT_LIMIT, BUDGET_LIMIT_HINT, CLI_NAME, DETECT_LABEL, LIST_UNREAD, NAME_TAKEN, authPrint, brainNames, brainStep, budgetBody, budgetLimitInvalid, budgetStep, budgetSummary, canMakeAgent, probeUnchecked, setupDoneTitle, setupConnectBody, detectView, firstProjectId, probeFor, readDetected, statusFor, repoStep, type SeenProbe, type StepState } from "@/lib/setup";
import { bumpChange, openCreate, sessionStore, useStore } from "@/lib/store";
import type { Brain, DetectedBrain, Project } from "@/lib/types";
import { josa } from "@/lib/plain";
import { SANDBOX_TEXT } from "@/lib/run-text";
import { agentAction } from "@/lib/empty";

const OWNER_ONLY = "전체 owner 가 할 수 있어요 - owner 에게 부탁해 주세요.";
const STATE_CHIP: Record<StepState, { text: string; tone: ToneName }> = {
  done: { text: "됨", tone: "ok" },
  todo: { text: "할 일", tone: "warn" },
  unknown: { text: "확인 필요", tone: "muted" },
};

function Step({ n, icon: I, title, state, children }: { n: number; icon: typeof Bot; title: string; state: StepState | null; children: ReactNode }) {
  return (
    <li className="flex gap-3 rounded-md bg-muted/60 p-3">
      <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold", state === "done" ? "bg-ok-soft text-ok" : "bg-card text-muted-foreground")} aria-hidden="true">
        {state === "done" ? <Check className="size-3.5" /> : n}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <I className="size-4 text-muted-foreground" aria-hidden="true" />
          <h3 className="text-sm font-semibold">{title}</h3>
          {state && <Tone tone={STATE_CHIP[state].tone}>{STATE_CHIP[state].text}</Tone>}
        </div>
        {children}
      </div>
    </li>
  );
}

const Hint = ({ children }: { children: ReactNode }) => <p className="text-xs text-pretty text-muted-foreground">{children}</p>;

/** 감지는 화면이 열릴 때 한 번, 그리고 "다시 찾기"를 누를 때만 - 바뀜 알림(SSE)마다 CLI 를 다시 띄우지 않게 useApi 를 쓰지 않는다. */
function useDetect(enabled: boolean) {
  const [state, setState] = useState<{ list: DetectedBrain[] | null; error: boolean; loading: boolean }>({ list: null, error: false, loading: enabled });
  const run = useCallback(() => {
    if (!enabled) return;
    setState((s) => ({ ...s, loading: true }));
    get<unknown>("/api/brains/detect").then(
      (r) => {
        const list = readDetected(r);
        setState({ list, error: list === null, loading: false });
      },
      () => setState({ list: null, error: true, loading: false }),
    );
  }, [enabled]);
  useEffect(run, [run]);
  return { ...state, rerun: run };
}

const BUDGET_EMPTY_WHY = "하루 실행 한도를 적으면 「정하기」를 누를 수 있어요 - 한도 없이 두려면 「무제한」을 눌러 주세요.";

type BrainRead = Pick<ApiState<unknown>, "data" | "error" | "reload">;

function modelReadText(brains: BrainRead): string | null {
  if (brains.error !== null) return "모델 목록을 확인하지 못했어요.";
  return brains.data === undefined ? "모델 목록을 읽는 중이에요." : null;
}

const isOperatingProject = (p: Project) => !p.archived && p.mode === "sm";

function pendingDevelopmentProject(dir: ReturnType<typeof useDir>) {
  const project = dir.projects.find((p) => !p.archived && p.mode !== "sm" && p.repos.length > 0);
  if (!project || !dir.ready || !dir.countReady.agents) return null;
  return dir.agents.some((a) => a.projectId === project.id && a.status !== "retired") ? null : project;
}

export function HomeAgentEmpty({ brains, why }: { brains: BrainRead; why: string | null }) {
  const { action, hint } = agentAction(brains.error === null ? brains.data : undefined);
  return <EmptyState compact title="아직 에이전트가 없어요"
    hint={(why === null ? modelReadText(brains) ?? hint : null) ?? "프로젝트의 새 변경과 이슈를 지켜볼 에이전트를 만들 수 있어요."}
    action={why === null ? <NeedButtons actions={[action]} plus /> : <Why why={why} />} />;
}

export function FirstSetup({ brains }: { brains: BrainRead }) {
  const dir = useDir();
  const session = useStore(sessionStore);
  const owner = session?.person.role === "owner";
  const budget = useApi<unknown>("/api/budget");
  const [probes, setProbes] = useState<Record<string, SeenProbe>>({});
  const [limit, setLimit] = useState(BUDGET_DEFAULT_LIMIT);
  const [deferred, setDeferred] = useState(false);
  const operatingProject = dir.projects.find(isOperatingProject);
  const [path, setPath] = useState<"si" | "sm">(operatingProject ? "sm" : "si");
  const limitWhy = limit.trim() === "" ? BUDGET_EMPTY_WHY : null;
  const detect = useDetect(owner);
  // 「이걸로 연결」이 모델을 만들고 연결 확인까지 하는 동안 - 그 사이 목록은 이미 새 모델을 보이므로, 사람에게 '연결 확인을 눌러 주세요'라고 하지 않는다(예행 측정 J1)
  const [connecting, setConnecting] = useState<DetectedBrain["kind"] | null>(null);

  const brain = brainStep(brains.data, brains.error !== null, probes);
  const budgetState = budgetStep(budget.data, budget.error !== null, dir.projects.length);
  const developmentProjects = dir.projects.filter((p) => p.mode !== "sm");
  const repoState = repoStep(developmentProjects);
  const unreadModels = modelReadText(brains);
  const canCreateAgent = unreadModels === null && canMakeAgent(brains.data);
  // 목록을 성공적으로 읽기 전(읽는 중·오류·모양 이상)에는 null - "이걸로 연결"을 끈다. 같은 이름 POST 는 기존 두뇌를 고치기 때문이다.
  const taken = brainNames(brains.data, brains.error !== null);
  const projectId = firstProjectId(developmentProjects);
  const developmentProject = developmentProjects.find((p) => p.id === projectId);
  const body = budgetBody(limit, false);
  // 결과는 그때의 인증 지문과 같이 둔다 - 인증 설정이 바뀌면 옛 결과로 "됨"이 되지 않는다(probeFor).
  const probeOf = (name: string, auth: string) => post<unknown>(`/api/brains/${enc(name)}/probe`, {}).then((r) => {
    const p = readProbe(r);
    setProbes((m) => ({ ...m, [name]: { probe: p, auth } }));
    return p;
  });
  const connectNow = async (kind: DetectedBrain["kind"]) => {
    // 누르는 순간 목록을 다시 읽는다 - 화면이 읽은 뒤 다른 창에서 같은 이름을 만들었으면 만들지 않는다. 다시 읽기 실패도 만들지 않는다.
    const fresh = await get<unknown>("/api/brains").catch(() => null);
    const plan = setupConnectBody(kind, taken, fresh);
    if ("error" in plan) { brains.reload(); throw new Error(plan.error); }
    let made: { name: string };
    try {
      made = await post<{ name: string }>("/api/brains", plan.body);
    } catch (e) {
      // 서버가 같은 이름을 409(CONFLICT)로 거절했다 - 기존 두뇌는 그대로. 목록을 다시 읽고 이유를 보인다(연결 확인은 부르지 않는다).
      if ((e as { code?: unknown } | null)?.code === "CONFLICT") {
        brains.reload();
        throw new Error(NAME_TAKEN);
      }
      throw e;
    }
    const now = (await get<{ brains?: Brain[] }>("/api/brains").catch(() => null))?.brains?.find((b) => b.name === made.name);
    return probeOf(made.name, now === undefined ? "" : authPrint(now));
  };
  const connect = (kind: DetectedBrain["kind"]) => { setConnecting(kind); return connectNow(kind).finally(() => setConnecting(null)); };

  return (
    <section className="surface p-4 sm:p-5" aria-labelledby="first-setup-title">
      <div className="mb-4 flex items-start gap-3">
        <Mascot seed="first-setup" mood="idle" size={40} />
        <div className="min-w-0">
          <h2 id="first-setup-title" className="text-base font-semibold tracking-[-0.01em]">
            처음 한 번 하는 기본 세팅
          </h2>
          <p className="mt-0.5 text-[13px] leading-[18px] text-pretty text-muted-foreground">무엇부터 할까요? 모델과 예산을 정하고, 개발 또는 운영을 시작해요.</p>
        </div>
      </div>
      {owner && <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="시작할 일">
        <Button size="sm" variant={path === "si" ? "default" : "outline"} aria-pressed={path === "si"} onClick={() => setPath("si")}>개발 (SI, 저장소)</Button>
        <Button size="sm" variant={path === "sm" ? "default" : "outline"} aria-pressed={path === "sm"} onClick={() => setPath("sm")}>운영 (SM, 서버 모니터링)</Button>
      </div>}
      {!owner && (
        <div className="mb-4">
          <Notice tone="warn">{OWNER_ONLY}</Notice>
        </div>
      )}
      {path === "si" && operatingProject && dir.countReady.agents && (
        <div className="mb-4">
          <Notice tone="info" action={owner && <Button size="sm" variant="outline" onClick={() => setPath("sm")}>운영 세팅 이어서 하기</Button>}>
            운영 길 ④ 담당 에이전트가 남았어요 - 프로젝트 <strong className="break-words">{operatingProject.name}</strong>
          </Notice>
        </div>
      )}
      <ol className="space-y-3">
        <Step n={1} icon={BrainCircuit} title="모델 연결" state={brain.state}>
          {brains.error ? (
            <Hint>모델 목록을 확인하지 못했어요.</Hint>
          ) : brain.brains.length > 0 ? (
            <ul className="space-y-1.5">
              {brain.brains.map((b) => {
                const p = probeFor(b, probes);
                const st = statusFor(b, probes); // 이 카드의 결과, 없으면 서버에 남은 마지막 확인(ORB-272)
                // 결과를 정한 확인(로그인·키)은 서버가 맨 뒤에 붙인다 - 늘 붙는 '외부 전송' 안내가 이유 자리를 차지하지 않게 주의 줄은 뒤에서부터 찾는다(예행 측정 J1)
                const why = p?.checks.find((c) => c.level === "error")?.message ?? [...(p?.checks ?? [])].reverse().find((c) => c.level === "warn")?.message;
                // 로그인·키를 '지금 확인하지 못한' 주의(probeUnchecked)는 막힘이 아니다 - 이 칸은 '됨'이고(brainStep) 위임도 막지 않는다. 그래서 '다시 눌러라'만 되풀이하지 않고 갈 길을 말한다(예행 측정 J1 - 눌러도 같은 글이 돌았다)
                // 못 본 것(로그인·키)을 '됐다'고 말하지 않는다 - 나중에 없다고 밝혀져도 참인 말(다음 칸으로 가도 된다 · 다시 보는 길)만 쓴다
                // 자동 연결 확인이 도는 중인 새 모델(지금 연결하는 그 종류만) - 결과가 올 때까지 버튼과 '연결 확인 전'을 보이지 않는다
                const auto = connecting === b.kind && st === undefined;
                return (
                  <li key={b.name} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-mono">{b.name}</span>
                    {auto ? <Tone tone="info"><span role="status">연결 확인 중…</span></Tone> : st === undefined ? <Tone tone="muted">{PROBE_NOT_YET}</Tone> : <Tone tone={PROBE_STATE[st].tone}>{PROBE_STATE[st].text}</Tone>}
                    {owner && !auto && (
                      <ActionButton size="sm" variant="secondary" onAct={() => probeOf(b.name, authPrint(b))} ok={(p) => (p?.status === "pass" ? "연결을 확인했어요" : p?.status === "warn" ? { text: probeUnchecked(p) ? "지금은 확인하지 못했어요" : "연결은 됐어요. 주의할 점이 있어요 - 아래 이유를 봐 주세요", tone: "warn" } : { text: "연결 확인을 통과하지 못했어요 - 아래 이유를 봐 주세요", tone: "bad" })}>
                        <Stethoscope /> 연결 확인
                      </ActionButton>
                    )}
                    {why && <span className="w-full text-xs text-pretty text-muted-foreground">{why}{probeUnchecked(p) && " - 다음 칸으로 가도 돼요. 다시 보려면 잠시 뒤 「연결 확인」을 눌러 주세요."}</span>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <Hint>아직 모델이 없어요. 모델은 에이전트가 생각할 때 쓰는 AI 예요.</Hint>
          )}
          {owner && brain.state !== "done" && (
            <div className="space-y-2">
              {detect.loading ? (
                <Hint>이 PC 에서 Claude Code·Codex 를 찾는 중이에요…</Hint>
              ) : detect.error || detect.list === null ? (
                <Hint>이 PC 의 CLI 를 확인하지 못했어요 - 직접 골라 주세요.</Hint>
              ) : (
                <ul className="space-y-1.5">
                  {detect.list.map((d) => {
                    const v = detectView(d);
                    const label = DETECT_LABEL[d.kind];
                    const existing = brain.brains.filter((b) => b.kind === d.kind);
                    return (
                      <li key={d.kind} className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-medium">{label}</span>
                        {v === "ready" && <Tone tone="ok">찾음 · 로그인됨</Tone>}
                        {v === "login" && <Tone tone="warn">찾음 · 로그인 안 됨</Tone>}
                        {v === "unknown" && <Tone tone="muted">찾음 · 로그인 확인 불가</Tone>}
                        {v === "missing" && <Tone tone="muted">이 PC 에 없음</Tone>}
                        {existing.length > 0 && (connecting === d.kind ? <span className="text-xs text-muted-foreground">연결을 확인하는 중이에요…</span> : <span className="text-xs text-muted-foreground">기존 연결 {existing.map((b) => b.name).join(" · ")}의 연결 확인을 눌러 주세요. 고치려면 <a href="#/brains" className="underline">모델 화면</a>으로 가요.</span>)}
                        {existing.length === 0 && (v === "ready" || v === "unknown") && (
                          <ActionButton
                            size="sm"
                            confirmTitle={`${label} 로 연결할까요?`}
                            confirm={`이 PC 에 로그인된 ${label}${josa(label, "을", "를")} 모델로 만들어요. 권한은 고치기까지(작업공간 안)예요. ${SANDBOX_TEXT}`}
                            confirmLabel="연결"
                            disabled={taken === null}
                            title={taken === null ? LIST_UNREAD : undefined}
                            onAct={() => connect(d.kind)}
                            ok={(p) => (p?.status === "pass" ? "모델을 연결했어요" : p?.status === "warn" ? { text: probeUnchecked(p) ? "모델을 연결했어요. 확인 일부는 아직 못 했어요 - 이대로 다음 칸으로 가도 돼요" : "모델을 연결했어요. 주의할 점이 있어요 - 모델 줄의 이유를 봐 주세요", tone: "warn" } : { text: "모델을 만들었지만 연결 확인을 통과하지 못했어요", tone: "bad" })}
                            after={() => bumpChange()}
                          >
                            이걸로 연결
                          </ActionButton>
                        )}
                        {(v === "ready" || v === "unknown") && taken === null && <span className="w-full text-xs text-muted-foreground">{LIST_UNREAD}</span>}
                        {v === "login" && <span className="w-full text-xs text-muted-foreground">터미널에서 <code className="font-mono">{CLI_NAME[d.kind]}</code> 를 열어 로그인한 뒤 다시 찾아 주세요.</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={detect.rerun} disabled={detect.loading}>
                  <RefreshCw /> 다시 찾기
                </Button>
                <Button size="sm" variant="secondary" onClick={() => openCreate("brain", { preferAuth: "api-key" })}>
                  API 키로 연결
                </Button>
              </div>
              {detect.list !== null && detect.list.every((d) => !d.found) && <Hint>Claude Code 나 Codex 를 설치하고 로그인하면 여기에서 바로 연결할 수 있어요.</Hint>}
            </div>
          )}
        </Step>

        <Step n={2} icon={Wallet} title="예산" state={budgetState}>
          {budget.error ? (
            <Hint>예산을 확인하지 못했어요.</Hint>
          ) : budgetState === "done" ? (
            <Hint>
              {/* 정한 값을 보인다(ORB-363 J1 Minor) - 읽은 정책에서만, 모양이 다르면 그냥 "정해져 있어요" */}
              {budgetSummary(budget.data) ?? "정해져 있어요"} · 바꾸려면 <a href="#/budget" className="underline">예산 화면</a>
            </Hint>
          ) : !owner ? (
            <Hint>예산이 없으면 위임이 막혀요.</Hint>
          ) : deferred ? (
            <div className="flex flex-wrap items-center gap-2">
              <Hint>건너뛰었어요 - 예산이 없으면 위임이 막혀요.</Hint>
              <Button size="sm" variant="secondary" onClick={() => setDeferred(false)}>
                지금 정하기
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              {/* 칸 이름은 위, 모양이 틀리면 칸 바로 아래 오류(ORB-363 H4 Field 규칙) */}
              <Field label="하루(UTC 기준) 모델 실행 한도" htmlFor="setup-budget-limit" required help="한도에 닿으면 새 위임을 멈추고 알려요. 0 은 무제한이 아니라 0 이에요." error={budgetLimitInvalid(limit) ? BUDGET_LIMIT_HINT : null}>
                {/* 단위는 칸 바로 뒤에 - 예산에는 금액 한도도 있어 숫자만으로는 무엇을 세는지 모른다. 이름은 위 칸 이름 하나(다른 aria-label 을 또 주지 않는다) */}
                <span className="flex items-center gap-2"><Input type="number" min={0} step="1" value={limit} onChange={(e) => setLimit(e.target.value)} className="h-8 w-28" {...fieldAria("setup-budget-limit", { help: true, error: budgetLimitInvalid(limit), required: true })} /><span className="text-sm text-muted-foreground">회</span></span>
              </Field>
              <div className="flex flex-wrap gap-2">
                <ActionButton
                  size="sm"
                  disabled={limitWhy !== null || body === null}
                  title={body === null ? BUDGET_LIMIT_HINT : undefined}
                  onAct={() => post("/api/budgets", budgetBody(limit, false))}
                  ok="예산을 정했어요"
                  after={() => {
                    budget.reload();
                    bumpChange();
                  }}
                >
                  정하기
                </ActionButton>
                <ActionButton
                  size="sm"
                  variant="secondary"
                  confirmTitle="무제한으로 둘까요?"
                  confirm="모든 프로젝트의 위임이 예산으로는 막히지 않아요. 나중에 예산 화면에서 한도를 정할 수 있어요."
                  onAct={() => post("/api/budgets", budgetBody("", true))}
                  ok="무제한으로 뒀어요"
                  after={() => {
                    budget.reload();
                    bumpChange();
                  }}
                >
                  <InfinityIcon /> 무제한
                </ActionButton>
                <Button size="sm" variant="ghost" onClick={() => setDeferred(true)}>
                  나중에
                </Button>
              </div>
              {/* 칸이 비었을 때 「정하기」가 꺼진 이유 - 버튼 줄 사이가 아니라 줄 밖에, 실제 버튼 이름으로(ORB-294 S23) */}
              <Why why={limitWhy} />
            </div>
          )}
        </Step>

        {path === "sm" ? <li><OperatingSetup brains={brains} /></li> : <>
        <Step n={3} icon={FolderGit2} title="첫 프로젝트 · 저장소" state={repoState}>
          {repoState === "done" ? (
            <Hint>저장소를 붙였어요. 프로젝트 {developmentProject?.name}</Hint>
          ) : (
            <>
              {owner && (
                <Button size="sm" onClick={() => openCreate("repo", { stay: "1" })}>
                  <FolderGit2 /> 저장소 붙이기
                </Button>
              )}
              <Hint>이 PC 의 git 저장소를 붙이면 프로젝트가 같이 생겨요. 저장소에 검사 규칙(.orbit/policy.json)이 없으면 위임한 일의 후보 검사가 보류돼요.</Hint>
            </>
          )}
        </Step>

        {/* 이 카드는 에이전트가 0명일 때만 보이니 ④는 늘 할 일(ORB-247 A-33 - 넷 중 이것만 표지가 없었다) */}
        <Step n={4} icon={Bot} title="첫 에이전트" state="todo">
          {developmentProject && <Hint>처음 고른 프로젝트 {developmentProject.name}</Hint>}
          {owner && (
            // 만든 뒤 홈에 머문다(stay, ORB-363 J1 Major) - 이 카드 자리에 "첫 세팅이 끝났어요"와 다음 할 일이 바로 보인다
            <Button size="sm" disabled={!canCreateAgent} title={unreadModels ?? (!canCreateAgent ? NEED_BRAIN : undefined)} onClick={() => openCreate("agent", { projectId: projectId ?? "", stay: "1" })}>
              <Bot /> 에이전트 만들기
            </Button>
          )}
          <Hint>{unreadModels ?? (canCreateAgent ? "프로젝트의 담당으로 만들면 그 프로젝트의 이슈를 맡을 수 있어요. 만든 뒤 이슈를 만들고 위임해 보세요." : NEED_BRAIN)}</Hint>
        </Step>
        </>}
      </ol>
    </section>
  );
}

/** 담당(lead)을 저장한 뒤에도 홈에 이어지는 운영 시작 안내. 완료는 실제 소스 목록으로만 판단한다. */
export function OperatingSetup({ brains, collapsed = false }: { brains: BrainRead; collapsed?: boolean }) {
  const dir = useDir();
  const owner = useStore(sessionStore)?.person.role === "owner";
  const project = dir.projects.find(isOperatingProject);
  const sources = useApi<{ sources: { projectId: string; agentId: string }[]; skipped?: number }>(project ? `/api/observe/sources?projectId=${enc(project.id)}` : null);
  const lead = dir.agents.find((a) => a.projectId === project?.id && a.role === "lead" && a.status !== "retired");
  const ops = dir.agents.find((a) => a.projectId === project?.id && a.role === "ops" && a.reportsTo === lead?.id && a.status !== "retired");
  const brainWhy = modelReadText(brains) ?? (canMakeAgent(brains.data) ? null : NEED_BRAIN);
  const canCreate = owner && brainWhy === null;
  const pending = pendingDevelopmentProject(dir);
  const development = pending && (
    <Notice tone="info" action={owner && <Button size="sm" variant="outline" disabled={!canCreate} onClick={() => openCreate("agent", { projectId: pending.id, stay: "1" })}>개발 에이전트 만들기</Button>}>
      개발 길 ④ 첫 에이전트가 남았어요 - 프로젝트 <strong className="break-words">{pending.name}</strong>
      {owner && brainWhy && <p>{brainWhy}</p>}
    </Notice>
  );
  const card = ops && sources.data?.sources.some((s) => s.agentId === ops.id) ? null : (
    <section className="surface p-4 sm:p-5" aria-label="운영 시작 안내">
      <h2 className="mb-2 text-base font-semibold">운영 모니터링 시작하기</h2>
      {!!sources.data?.skipped && <Notice tone="warn">설정을 읽지 못한 소스 {sources.data.skipped}개는 목록에서 건너뛰었어요.</Notice>}
      <Hint>저장소 없이 시작해요. 모델 연결 → 운영 프로젝트 → 담당 에이전트 → 모니터링 에이전트 → 모니터링 소스 순서예요.</Hint>
      <Hint>모니터링 에이전트가 담당 에이전트 아래에 있어야 새 이슈를 배정받을 수 있어요. 예산도 위임 전에 정해 주세요.</Hint>
      {!owner && <Hint>{OWNER_ONLY}</Hint>}
      <ol className="mt-3 space-y-3">
        <Step n={3} icon={FolderGit2} title="운영 프로젝트" state={project ? "done" : "todo"}>
          {project ? <Hint>{project.name}</Hint> : owner && <Button size="sm" onClick={() => openCreate("project", { mode: "sm", stay: "1" })}>운영 프로젝트 만들기</Button>}
        </Step>
        <Step n={4} icon={Bot} title="담당 에이전트" state={lead ? "done" : "todo"}>
          {lead ? <Hint>{lead.name}</Hint> : owner && <Button size="sm" disabled={!project || !canCreate} onClick={() => openCreate("agent", { projectId: project!.id, role: "lead", mode: "form", stay: "1" })}>담당 에이전트 만들기</Button>}
          {!lead && <Why why={!project ? "먼저 운영 프로젝트를 만들어 주세요." : brainWhy} />}
        </Step>
        <Step n={5} icon={Bot} title="모니터링 에이전트" state={ops ? "done" : "todo"}>
          {ops ? <Hint>{ops.name}</Hint> : owner && <Button size="sm" disabled={!lead || !canCreate} onClick={() => openCreate("agent", { projectId: project!.id, role: "ops", mode: "form", stay: "1" })}>모니터링 에이전트 만들기</Button>}
          {!ops && <Why why={!lead ? "먼저 담당 에이전트를 만들어 주세요." : brainWhy} />}
        </Step>
        <Step n={6} icon={Stethoscope} title="모니터링 소스" state="todo">
          {ops ? <Button asChild size="sm"><a href="#/observe">모니터링 소스 추가</a></Button> : <Hint>모니터링 에이전트를 만든 뒤 서버를 연결해요.</Hint>}
        </Step>
      </ol>
    </section>
  );
  const next = collapsed && project && dir.countReady.agents
    ? !lead ? "④ 담당 에이전트" : !ops ? "⑤ 모니터링 에이전트" : sources.data && !sources.error && !sources.data.skipped ? "⑥ 모니터링 소스" : null
    : null;
  const operating = collapsed && card ? <details className="home-setup">
    <summary>
      <Stethoscope className="size-4 shrink-0" aria-hidden="true" />
      <span className="break-words">{project && next ? <>운영 길 {next} 단계가 남았어요 - 프로젝트 <strong>{project.name}</strong></> : "운영 모니터링 세팅을 이어서 할 수 있어요."}</span>
      <span className="home-setup-link">이어서 하기</span>
    </summary>
    {card}
  </details> : card;
  return development ? <div className="space-y-3">{development}{operating}</div> : operating;
}

/**
 * 첫 세팅의 끝(ORB-363 H3, J1 Major) - 첫 세팅 카드가 말없이 사라지던 자리에 "끝났어요"와 다음 할 일.
 * 홈이 setupDone(에이전트 있음 + 이슈 목록을 읽었는데 0건)일 때만 그린다 - 이슈가 생기면 사라진다. 서버·브라우저에 표시를 두지 않는다.
 * 준비된 것 한 줄은 지금 데이터로만: 모델·예산은 이 안내가 보일 때만 읽고, 못 읽은 것은 "확인 못 함"(됨이라고 하지 않는다).
 */
export function SetupDone({ brains }: { brains: BrainRead }) {
  const dir = useDir();
  const permit = usePermit();
  const budget = useApi<unknown>("/api/budget");
  const crew = dir.agents.filter((a) => a.status !== "retired");
  const lead = crew.find((a) => a.role === "lead") ?? crew[0];
  const project = dir.projects.find((p) => !p.archived && p.id === lead?.projectId) ?? dir.projects.find((p) => !p.archived);
  const brainNames = brains.error !== null ? "확인 못 함" : brains.data === undefined ? "확인하는 중" : pickableBrains(brains.data).map((b) => b.name).join(", ") || "없음";
  const budgetState = budgetStep(budget.data, budget.error !== null, dir.projects.length);
  const budgetText = budget.data === undefined && budget.error === null ? "확인하는 중" : budgetState === "done" ? (budgetSummary(budget.data) ?? "정해져 있어요") : budgetState === "todo" ? "아직 안 정함" : "확인 못 함";
  // 모델이 없거나 예산이 아직이면 '끝났어요'라고 하지 않고 남은 것과 그 화면으로 가는 길(리뷰 H-4). 안내를 언제 보일지(setupDone)는 그대로.
  const { title, left } = setupDoneTitle({
    models: brains.error !== null ? null : brains.data === undefined ? undefined : pickableBrains(brains.data).length,
    budget: budget.data === undefined && budget.error === null ? undefined : budgetState,
  });
  const developmentPending = dir.projects.some(isOperatingProject) && pendingDevelopmentProject(dir);
  const workWhy = permit.whyCreate("work");
  return (
    <Section variant="boxed" id="setup-done-title" title={developmentPending && left.length === 0 ? "첫 세팅에 남은 일이 있어요" : title} description={`모델 ${brainNames} · 예산 ${budgetText} · 프로젝트 ${project?.name ?? "-"} · 에이전트 ${crew.map((a) => a.name).join(", ") || "-"}`}>
      <div className="flex flex-wrap items-center gap-2">
        {left.includes("model") && (
          <Button asChild size="sm" variant="outline">
            <a href="#/brains">{BRAIN_LINK}</a>
          </Button>
        )}
        {left.includes("budget") && (
          <Button asChild size="sm" variant="outline">
            <a href="#/budget">예산 정하러 가기</a>
          </Button>
        )}
        {workWhy === null && (
          <Button size="sm" onClick={() => openCreate("work", project ? { projectId: project.id } : {})}>
            이슈 만들기
          </Button>
        )}
        {lead && (
          <Button asChild size="sm" variant="outline">
            <a href={`#/agents/${encodeURIComponent(lead.id)}`}>에이전트와 대화하기</a>
          </Button>
        )}
        <Button asChild size="sm" variant="outline">
          <a href="#/org">에이전트 보기</a>
        </Button>
      </div>
      <Why why={workWhy} className="mt-2" />
      <p className="mt-2 text-xs text-pretty text-muted-foreground">다음은 이슈예요 - 이슈를 만들어 에이전트에게 위임하면, 사람이 정할 일이 이 홈으로 와요.</p>
    </Section>
  );
}
