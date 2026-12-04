// 화면 공통 부품 - id 칩·상대 시각·상태 뱃지·머리말·카드 칸·빈 화면·오류·skeleton·행동 버튼(확인 대화상자).
// 규칙: 서버에서 온 글은 React 텍스트로만 넣는다(HTML 로 해석하지 않는다).
import { Children, isValidElement, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Check, Copy, Loader2, Plus, Power, RotateCw } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Mascot, PersonAvatar } from "@/components/mascot";
import { useApi, useNow } from "@/hooks/use-api";
import { MOOD_TEXT, useDir } from "@/hooks/use-directory";
import { ApiError } from "@/lib/api";
import { absTime, ago } from "@/lib/format";
import { STATE, TONE_CLASS, TONE_SYMBOL, WORK, type StateMeta, type ToneName } from "@/lib/labels";
import { WorkIcon } from "@/components/status-icon";
import { SESSION_CHANGED_REASON } from "@/lib/session-change";
import { type Tone as ToastTone, type ToastAction, failToast, openCreate, sessionChangeStore, toast, useStore } from "@/lib/store";
import { NEED_PROJECT, type Need, type NeedAction, agentAction } from "@/lib/empty";
import { usePermit } from "@/hooks/use-permit";
import { errorView, type NextStep } from "@/lib/plain";
import { focusSection } from "@/lib/focus-section";
import { startCardTitleText } from "@/lib/card-text";
import { parseHash } from "@/lib/route";
import { confirmationChanged, freezeConfirmation, type FrozenConfirmation } from "@/lib/confirm";

/** 긴 id - 고정폭 칩, 말줄임, 마우스를 올리면 전체, 누르면 복사. */
export function IdChip({ id, className, max = "9rem" }: { id: string | null | undefined; className?: string; max?: string }) {
  const [copied, setCopied] = useState(false);
  if (!id) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      toast("복사하지 못했어요", "bad");
    }
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void copy();
          }}
          className={cn(
            "group/id inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-sm border border-border bg-card px-1.5 font-mono text-xs leading-none text-subtle-foreground transition-colors hover:bg-muted hover:text-foreground",
            className,
          )}
          aria-label={`${id} 복사`}
          title={id}
          data-copy-chip=""
        >
          <span className="min-w-0 truncate" style={{ maxWidth: max }}>
            {id}
          </span>
          {copied ? <Check className="size-3 text-ok" /> : <Copy className="size-3 opacity-30 transition-opacity group-hover/id:opacity-80" />}
        </button>
      </TooltipTrigger>
      <TooltipContent className="font-mono">{copied ? "복사했어요" : id}</TooltipContent>
    </Tooltip>
  );
}

/** 상대 시각("3분 전") - 마우스를 올리면 절대 시각. */
export function When({ iso, className, prefix, suffix }: { iso: string | null | undefined; className?: string; prefix?: string; suffix?: string }) {
  const now = useNow();
  const relative = ago(iso, Math.max(now, Date.now()));
  const timeClassName = cn("tnum whitespace-nowrap text-muted-foreground", className);
  if (!iso || relative === "") return <span className={timeClassName}>{prefix}모름</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={iso} title={absTime(iso)} className={timeClassName} tabIndex={0}>
          {prefix}
          {relative}
          {suffix}
        </time>
      </TooltipTrigger>
      <TooltipContent>{absTime(iso)}</TooltipContent>
    </Tooltip>
  );
}

/** 상태표 색 → 알림 색. 알림에는 muted·brand 가 없어 안내(info)로. */
export const toastTone = (t: ToneName | undefined): ToastTone => (t === "ok" || t === "bad" || t === "warn" ? t : "info");

export function Tone({ tone, children, className, title }: { tone: ToneName; children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap", TONE_CLASS[tone], className)}>
      {children}
    </span>
  );
}

/** 상태 뱃지 - 늘 기호 + 글자. */
export function StateBadge({ k, table = STATE, text, className }: { k: string; table?: Record<string, StateMeta>; text?: string; className?: string }) {
  // 표에 없는 키는 '?' 기호를 붙이지 않고 글자만(ORB-255 - '? 맡김'처럼 모름으로 읽혔다)
  const s = table[k] ?? { sym: "", text: k, tone: "muted" as const };
  return (
    <Tone tone={s.tone} className={className} title={s.text}>
      {table === WORK && k !== "cancelled" ? <WorkIcon status={k} className="size-3.5 text-current" /> : s.sym !== "" && <span aria-hidden="true">{s.sym}</span>}
      {text ?? s.text}
    </Tone>
  );
}

/**
 * 원래 코드(ORB-255) - 본문은 한국어 문장이고, 서버 코드는 문의할 때 쓰는 작은 보조 표지로만.
 * 풍선말(title)의 기본은 막힘·실패의 원인 코드 안내다. 원인 코드가 아닌 원값(역할 값 등)에 쓸 때는 title 로 맞는 말을 준다.
 */
export function CodeHint({ code, className, title = "원인 코드 - 문의할 때 알려 주세요" }: { code: string | null | undefined; className?: string; title?: string }) {
  if (!code) return null;
  return (
    <span title={title} className={cn("max-w-full shrink-0 font-mono text-xs text-subtle-foreground [overflow-wrap:anywhere]", className)}>
      {code}
    </span>
  );
}

/**
 * 머리 오른쪽 주 버튼 → 같은 화면 안의 양식(id 를 가진 Section)으로 옮겨 첫 칸에 초점(ORB-266).
 * 만들기 주 버튼은 늘 머리 오른쪽 하나 - 양식이 본문 오른쪽 칸에 있어도 버튼 자리는 같다.
 */
export function jumpToForm(id: string): void {
  const el = document.getElementById(id);
  const box = el?.closest("section") ?? el;
  if (!box) return;
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  box.querySelector<HTMLElement>("input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])")?.focus({ preventScroll: true });
}

export function PageHeader({
  crumbs,
  title,
  description,
  actions,
  icon,
  meta,
}: {
  crumbs?: { label: string; href?: string }[];
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    // 제목과 주 버튼을 나란히 두는 것은 넓은 화면(lg)부터 - 768 처럼 사이드바가 있는 중간 폭에서 거르기 상자들이 부제를 76px 로 누르던 것(ORB-295 S17)
    <header className="relative flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="flex min-w-0 items-start gap-4 lg:flex-1">
        {icon}
        <div className="min-w-0">
          {crumbs && crumbs.length > 0 && (
            <nav aria-label="위치" className="mb-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              {crumbs.map((c, i) => (
                <span key={`${c.label}-${i}`} className="inline-flex items-center gap-1">
                  {c.href ? (
                    <a href={c.href} className="inline-flex min-h-6 min-w-6 items-center rounded hover:text-foreground hover:underline">
                      {c.label}
                    </a>
                  ) : (
                    <span>{c.label}</span>
                  )}
                  <span aria-hidden="true" className="text-subtle-foreground">
                    /
                  </span>
                </span>
              ))}
            </nav>
          )}
          <h1 className="text-xl font-semibold tracking-[-0.01em] text-balance break-words">{title}</h1>
          {/* 머리 규칙(ORB-266, ui.md): 제목 → 한 줄 부제 → (있으면) 상태 칩 → 주 버튼은 오른쪽 하나 */}
          {description && <p className="mt-1.5 max-w-[72ch] text-sm text-pretty text-muted-foreground">{description}</p>}
          {meta && <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">{meta}</div>}
        </div>
      </div>
      {/* 머리 주 버튼은 크기 하나(ORB-295 J-36·Z-23) - 화면마다 size 를 따로 적어 36·32px 가 섞이던 것을 여기서 32px(sm)로 맞춘다 */}
      {/* 버튼 묶음은 폭 상한 안에서 접힌다 - 꺼진 이유 줄(p) 길이만큼 묶음이 넓어져 제목·부제를 5px 로 누르던 것(ORB-325 1, viewer 하트비트).
          바로 아래 이유 줄은 버튼들 아래 오른쪽 한 줄(#316 규칙, 일감 화면 「새 일감」 이유) */}
      {actions && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 lg:max-w-[min(36rem,60%)] *:data-[slot=button]:h-8 *:data-[slot=button]:gap-1 [&>p]:order-last [&>p]:basis-full [&>p]:text-right">{actions}</div>}
    </header>
  );
}

/**
 * 구역 - 기본(plain)은 테두리 없는 구역: 제목(h2) + 오른쪽 행동 + 내용. 내용이 목록이면 그 목록(ListGroup)이 상자 하나를 가진다.
 * 양식·설정 묶음처럼 상자가 뜻을 주는 곳만 variant="boxed"(테두리 상자, 안쪽 16px). 상자 안에 상자를 넣지 않는다.
 * className 에 surface 를 직접 준 호출은 boxed 로 본다.
 */
export function Section({
  title,
  description,
  action,
  children,
  className,
  bodyClassName,
  id,
  variant = "plain",
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
  variant?: "plain" | "boxed";
}) {
  const boxed = variant === "boxed" || /(^|\s)surface(\s|$)/.test(className ?? "");
  const head = Boolean(title || action);
  return (
    <section className={cn("min-w-0", boxed && "surface", className)} aria-labelledby={id}>
      {head && (
        <div className={cn("flex flex-wrap items-start justify-between gap-x-3 gap-y-2", boxed ? "px-4 pt-4 pb-3" : "pb-3")}>
          <div className="min-w-0 flex-[1_1_8rem] sm:basis-56">
            {title && (
              <h2 id={id} tabIndex={id ? -1 : undefined} className="text-base font-semibold tracking-[-0.01em]">
                {title}
              </h2>
            )}
            {description && <p className="mt-0.5 text-[13px] leading-[18px] text-pretty text-muted-foreground">{description}</p>}
          </div>
          {action && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}
      <div className={cn(boxed && "px-4 pb-4", boxed && !head && "pt-4", bodyClassName)}>{children}</div>
    </section>
  );
}

/** 빈 화면 - 새 화면에서는 다음에 할 일을 알려 주는 제목을 준다. 기본 제목은 기존 호출과 호환하기 위해 남긴다. */
export function EmptyState({ title = "지금은 할 일이 없어요", hint, action, compact, onClearFilters }: { title?: ReactNode; hint?: ReactNode; action?: ReactNode; compact?: boolean; onClearFilters?: () => void }) {
  if (onClearFilters) return (
    <EmptyState compact title="조건에 맞는 것이 없어요" action={<Button size="sm" variant="outline" onClick={onClearFilters}>거르기 풀기</Button>} />
  );
  if (compact) return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2 text-[13px] leading-[18px]">
      <span className="text-pretty">{title}</span>
      {hint && <span className="text-pretty text-muted-foreground">{hint}</span>}
      {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
      <Mascot seed="empty-sleeper" mood="sleeping" size={48} />
      <div className="text-sm font-medium">{title}</div>
      {hint && <p className="max-w-[72ch] text-[13px] leading-[18px] text-pretty text-muted-foreground">{hint}</p>}
      {action && <div className="mt-1 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

/** 먼저 할 일 버튼들(ORB-247) - 만들기 창을 열거나 그 화면으로 간다. before: 창을 닫는 등 누르기 직전에 할 일. */
/** plus - 만들기 버튼(create)에 「+」를 붙인다: 같은 화면의 다른 빈 칸 만들기 버튼(「+ 저장소 붙이기」·「+ 일감 만들기」)과 같은 모양(ORB-316 C-11). */
export function NeedButtons({ actions, before, size = "sm", plus = false }: { actions: readonly NeedAction[]; before?: () => void; size?: "sm" | "default"; plus?: boolean }) {
  return (
    <>
      {actions.map((a, i) =>
        a.href ? (
          <Button key={a.label} asChild size={size} variant={i === 0 ? "default" : "outline"}>
            <a href={a.href} onClick={() => before?.()}>{a.label}</a>
          </Button>
        ) : (
          <Button key={a.label} type="button" size={size} variant={i === 0 ? "default" : "outline"} onClick={() => { before?.(); if (a.create) openCreate(a.create, a.preset); if (a.focus) focusSection(a.focus); }}>
            {plus && a.create && <Plus />}
            {a.label}
          </Button>
        ),
      )}
    </>
  );
}

/**
 * 에이전트가 없을 때의 빈 상태(홈 담당 칸·조직도·프로젝트 상세 같은 말, ORB-247 B-30) - 고를 수 있는 두뇌가 없으면
 * 첫 세팅 ④처럼 에이전트 만들기 대신 두뇌 연결로 보낸다. 두뇌 목록을 못 읽었으면 에이전트 만들기(만들기 창이 다시 안내).
 */
export function AgentEmpty({ projectId, compact = true, hint, why = null }: { projectId?: string; compact?: boolean; hint?: string; why?: string | null }) {
  const brains = useApi<unknown>("/api/brains");
  const { action, hint: need } = agentAction(brains.error === null ? brains.data : undefined, projectId);
  // 만들 권한이 없으면(ORB-244) 버튼 대신 눈에 보이는 이유 한 줄 - 두뇌 연결 안내도 그 사람의 일이 아니다.
  return (
    <EmptyState
      compact={compact}
      title="아직 에이전트가 없어요"
      hint={(why === null ? need : null) ?? hint ?? "담당(lead) 에이전트를 만들면 프로젝트의 새 변경·이슈·기한을 대신 지켜봐요."}
      action={why === null ? <NeedButtons actions={[action]} plus /> : <Why why={why} />}
    />
  );
}

/**
 * 프로젝트가 하나도 없어 칸을 쓸 수 없을 때(ORB-294 Z-26 - SI/SM 고객사 탭 등) - 맨 글 한 줄 대신 먼저 할 일과 만들기 버튼.
 * 버튼은 그 사람이 할 수 있는 것만, 하나도 없으면 이유 한 줄(ORB-244).
 */
export function ProjectNeed() {
  const permit = usePermit();
  const actions = NEED_PROJECT.actions.filter((a) => a.create !== undefined && permit.whyCreate(a.create) === null);
  return (
    <div role="status" className="flex flex-col gap-2.5 text-sm">
      <p className="text-pretty text-muted-foreground">{NEED_PROJECT.text}</p>
      {actions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          <NeedButtons actions={actions} />
        </div>
      ) : (
        <Why why={permit.whyCreate("project")} />
      )}
    </div>
  );
}

/** 고를 것이 없어 칸 대신 보이는 "먼저 ○○ 가 필요해요 + 버튼"(ORB-247). */
export function NeedBox({ need, before }: { need: Need; before?: () => void }) {
  return (
    <div role="status" className="flex flex-col gap-2.5 rounded-lg bg-warn-soft px-3 py-3 text-[13px] leading-[18px]">
      <p className="text-pretty">{need.text}</p>
      <div className="flex flex-wrap gap-2">
        <NeedButtons actions={need.actions} before={before} />
      </div>
    </div>
  );
}

/** 읽기 오류 - 이유(코드 접두 뗀 글)·작은 코드 표지·막힘 코드의 다음 길, 없는 대상이면 목록으로 가는 버튼(back)(ORB-260). */
export function ErrorState({ error, onRetry, back }: { error: Error; onRetry?: () => void; back?: NextStep }) {
  const v = errorView(error);
  return (
    <div className="surface flex flex-col items-center gap-3 px-6 py-12 text-center">
      <Mascot seed="oops" mood="error" size={48} />
      <h2 className="text-sm font-medium">{v.title}</h2>
      <p className="max-w-md text-sm text-muted-foreground">{v.text}</p>
      <CodeHint code={v.code} />
      <div className="flex flex-wrap justify-center gap-2">
        {v.notFound && back && (
          <Button variant="outline" asChild>
            <a href={back.href}>{back.text}</a>
          </Button>
        )}
        {v.steps.map((x) => (
          <Button key={x.href} variant="outline" asChild>
            <a href={x.href}>{x.text}</a>
          </Button>
        ))}
        {onRetry && !(v.notFound && back) && (
          <Button variant="outline" onClick={onRetry}>
            <RotateCw /> 다시 읽기
          </Button>
        )}
      </div>
    </div>
  );
}

export function Shimmer({ className }: { className?: string }) {
  return <div className={cn("shimmer rounded-md", className)} aria-hidden="true" />;
}

export const STALE_TAB_HINT = "다른 탭에서 로그인이 바뀌어 이 탭은 새 내용을 읽어 넣지 않아요(다른 사람 권한으로 읽은 값을 보이지 않으려고) - 위 띠의 「새로 고침」을 눌러 주세요.";
/** 창 안 양식 뼈대 - 다른 탭에서 로그인이 바뀐 옛 탭이면 끝없는 뼈대 대신 이유 한 줄(ORB-329 22, 본문 PageSkeleton 과 같은 말). */
export function StaleOrLoading({ children }: { children: ReactNode }) {
  const changed = useStore(sessionChangeStore) !== null; // GUARD:orb329-dialog-stale
  if (changed) return <p role="status" className="py-2 text-sm text-pretty text-muted-foreground"><b className="font-medium text-foreground">새로 고침해야 보여요</b> - {STALE_TAB_HINT}</p>;
  return <>{children}</>;
}
export function PageSkeleton() {
  // 다른 탭에서 로그인이 바뀐 옛 탭은 새 결과를 넣지 않는다(use-api, #276) - 뼈대가 끝없는 로딩처럼 남지 않게 그 사실을 말한다(ORB-318 S035)
  const changed = useStore(sessionChangeStore) !== null;
  if (changed) return <EmptyState title="새로 고침해야 보여요" hint={STALE_TAB_HINT} />;
  return (
    <div className="space-y-6" aria-busy="true" aria-label="읽는 중">
      <div className="space-y-3">
        <Shimmer className="h-4 w-28" />
        <Shimmer className="h-8 w-64" />
        <Shimmer className="h-4 w-96 max-w-full" />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <Shimmer className="h-28" />
        <Shimmer className="h-28" />
        <Shimmer className="h-28" />
      </div>
      <Shimmer className="h-64" />
    </div>
  );
}

let actionSequence = 0, inputSeq = 0, anyInputSeq = 0, inputInstalled = false, restoring = false;

function installActionInput() {
  if (inputInstalled) return;
  inputInstalled = true;
  const count = (event: Event) => {
    if (restoring && event.type === "focusin") return;
    anyInputSeq++;
    if ((event.target as HTMLElement | null)?.closest?.('[role="alertdialog"]')?.getAttribute("data-state") === "open") return;
    inputSeq++;
  };
  for (const type of ["pointerdown", "keydown", "focusin"]) document.addEventListener(type, count, true);
}

/** 메뉴용 전체 입력 번호 - 열린 확인창 안 입력도 세고, 자체 복귀 focusin만 제외한다. */
export function currentInputSeq() {
  installActionInput();
  return anyInputSeq;
}

export function quietSince(seq: number) {
  return anyInputSeq === seq;
}

export function restoreFocus(el: HTMLElement) {
  restoring = true;
  try { el.focus({ preventScroll: true }); } finally { restoring = false; }
  return document.activeElement === el;
}

/** 누른 순간의 줄·카드와 입력 번호를 기억하고, 세 복원 경로에 같은 조건을 적용한다. */
function actionFocusReturn(button: HTMLButtonElement, action: number, startSeq: number) {
  const regions = "section, article, [role='region'], [role='dialog'], .surface, main";
  const parent = button.parentElement;
  const nearest = parent?.closest<HTMLElement>(regions);
  const scopes = [parent];
  for (let scope = nearest; scope; scope = scope.parentElement?.closest<HTMLElement>(regions)) {
    // 화면이 바뀌어 원래 구역이 사라지면 공용 main 의 다른 화면으로 초점을 옮기지 않는다.
    if (scope !== nearest && scope.matches("main")) break;
    if (scope !== parent) scopes.push(scope);
  }
  return (closing?: HTMLElement) => {
    const active = document.activeElement;
    if (action !== actionSequence || inputSeq !== startSeq || (active && active !== document.body && !closing?.contains(active))) return;
    const focus = (el: HTMLElement) => {
      if (!el.isConnected || el.matches(':disabled') || (el !== button && el.matches('[aria-disabled="true"]')) || el.closest('[inert], [hidden], [aria-hidden="true"]') || el.getClientRects().length === 0) return false;
      return restoreFocus(el);
    };
    if (focus(button)) return;
    for (const scope of scopes) {
      if (!scope?.isConnected) continue;
      // 복사 칩은 건너뛴다 - 초점을 받으면 풍선(전체 id)이 열려 옆 줄을 가렸다(r1 J4-2·J7-2). 칩만 남으면 아래 제목으로 간다.
      for (const candidate of scope.querySelectorAll<HTMLButtonElement>("button")) if (candidate.getAttribute("data-copy-chip") === null && focus(candidate)) return;
      if (scope.matches(regions)) {
        const heading = scope.querySelector<HTMLElement>("h1, h2, h3, [role='heading']") ?? scope;
        const tabIndex = heading.getAttribute("tabindex");
        const reset = () => tabIndex === null ? heading.removeAttribute("tabindex") : heading.setAttribute("tabindex", tabIndex);
        heading.setAttribute("tabindex", "-1");
        if (focus(heading)) { heading.addEventListener("blur", reset, { once: true }); return; }
        reset();
      }
    }
  };
}

/**
 * 누르는 동안 막고, 오류는 토스트로. confirm 이 있으면 먼저 확인 대화상자. 성공하면 after(결과).
 * freeze 가 있으면 확인창을 여는 순간의 값을 얼려 onAct 에 그 값만 넘긴다(열린 사이 화면이 갱신돼도).
 * changed(얼린 값)가 true 면 창 안에 "바뀌었어요"를 보이고 확인을 막는다.
 */
let whySeq = 0;
export function ActionButton<T, F = undefined>({
  onAct,
  freeze,
  changed,
  staleNote,
  children,
  confirm,
  confirmTitle,
  confirmLabel = "계속",
  ok,
  after,
  onError,
  variant,
  size,
  disabled,
  disabledReason,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  title,
  className,
  danger,
  blocked,
  busyLabel = "처리 중…",
  progressing,
  onBusyChange,
  toastOnly,
}: {
  onAct: (frozen: F) => Promise<T>;
  freeze?: () => F;
  changed?: (frozen: F) => boolean;
  /** 열린 사이 바뀌었을 때 창 안의 한 줄 - 무엇이 왜 바뀌었는지(병합 판정 등, ORB-317). 없으면 카드용 기본 문구. */
  staleNote?: ReactNode;
  children: ReactNode;
  confirm?: ReactNode;
  confirmTitle?: ReactNode;
  confirmLabel?: string;
  /** 끝난 뒤 알림. 글만 주면 성공(ok) 색 - 결과가 실패·보류면 {text, tone} 으로 색을 정한다(ORB-124). */
  ok?: string | ((r: T) => string | { text: string; tone: ToastTone; action?: ToastAction });
  after?: (r: T) => void;
  /** 호출처가 오류를 직접 표시했으면 true를 돌려줘요. */
  onError?: (error: unknown) => boolean;
  variant?: "default" | "outline" | "secondary" | "ghost" | "destructive" | "link";
  size?: "default" | "xs" | "sm" | "lg" | "icon" | "icon-sm";
  disabled?: boolean;
  /** 꺼졌을 때 버튼 바로 뒤에 보이는 이유 한 줄(ORB-265) - title(마우스 올림)만으로 두지 않는다. 켜져 있으면 그리지 않는다. */
  disabledReason?: string | null;
  "aria-label"?: string;
  "aria-describedby"?: string;
  title?: string;
  className?: string;
  danger?: boolean;
  /** 확인창이 "지금은 할 수 없어요" 를 말할 때 - 실행 버튼 없이 「닫기」만(ORB-251, J-33). 서버 거절을 일부러 부르지 않는다. */
  blocked?: boolean;
  busyLabel?: string;
  /** 다른 판정으로 이동해도 내부 요청은 끝까지 처리하고, 진행만 현재 판정에서 보여 준다. */
  progressing?: boolean;
  onBusyChange?: (busy: boolean) => void;
  /** 성공 결과와 HTTP 409 HOLD 사유는 토스트로 한 번만 알려요(#528). */
  toastOnly?: boolean;
}) {
  installActionInput();
  // 다른 탭에서 로그인이 바뀐 옛 탭(ORB-245)이면 어떤 실행 버튼도 - 이미 열린 확인창의 실행까지 - 끈다(화면 fail-closed, api 도 막는다).
  const sessionChanged = useStore(sessionChangeStore) !== null;
  const off = disabled === true || sessionChanged;
  const [busy, setBusy] = useState(false);
  const showProgress = progressing ?? busy;
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const [result, setResult] = useState<{ text: string; tone: ToastTone; steps?: NextStep[] } | null>(null);
  const [asking, setAsking] = useState(false);
  const [frozen, setFrozen] = useState<FrozenConfirmation<F> | null>(null);
  const whyRef = useRef<string | null>(null);
  if (whyRef.current === null) whyRef.current = `act-why-${++whySeq}`;
  const whyId = whyRef.current;
  const why = disabled === true && !sessionChanged ? disabledReason : null;
  const description = [ariaDescribedBy, why ? whyId : null, showProgress || result ? `${whyId}-result` : null].filter(Boolean).join(" ") || undefined;
  const returnFocus = useRef<ReturnType<typeof actionFocusReturn> | null>(null);
  // 같은 순간 두 번 누르기를 그 자리에서 막는다 - busy 는 다시 그린 뒤에야 버튼을 끈다(ORB-261).
  const running = useRef(false);
  useLayoutEffect(() => () => {
    const restore = returnFocus.current;
    returnFocus.current = null;
    if (restore) requestAnimationFrame(() => restore());
  }, []);
  const stale = confirmationChanged(frozen, changed);
  const run = async (v: F) => {
    if (running.current) return;
    running.current = true;
    const restore = returnFocus.current;
    setElapsed(0);
    setBusy(true);
    setResult(null);
    onBusyChange?.(true);
    try {
      const r = await onAct(v);
      if (ok) {
        const m = typeof ok === "function" ? ok(r) : ok;
        setResult(toastOnly ? null : typeof m === "string" ? { text: m, tone: "ok" } : m); // GUARD:orb528-once
        if (typeof m === "string") toast(m, "ok");
        else if (m.action) toast(m.text, m.tone, m.action);
        else toast(m.text, m.tone);
      }
      else if (!toastOnly) setResult({ text: "요청을 마쳤어요", tone: "info" }); // GUARD:orb537-toast-only 토스트만 쓰는 버튼은 기본 결과 줄도 쌓지 않는다(ORB-537-2)
      after?.(r);
    } catch (e) {
      if (onError?.(e)) return;
      failToast(e); // 버전 충돌(409)에만 「새로 읽기」 - HOLD·업무 거절은 사유 코드의 다음 길(ORB-292, 앞서 ORB-256 은 모든 409).
      if (toastOnly && e instanceof ApiError && e.status === 409 && e.code === "HOLD") return;
      const view = errorView(e instanceof Error ? e : new Error("요청을 마치지 못했어요 - 다시 시도해 주세요"));
      setResult({ text: view.text, tone: "bad", steps: view.steps });
    } finally {
      running.current = false;
      setBusy(false);
      onBusyChange?.(false);
      // after 의 화면 갱신이 반영된 다음 프레임에 복원한다(숫자 지연 없음).
      if (restore) requestAnimationFrame(() => restore());
    }
  };
  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        disabled={off}
        aria-disabled={busy || undefined}
        title={sessionChanged ? SESSION_CHANGED_REASON : title}
        aria-label={ariaLabel}
        aria-describedby={description}
        className={cn("aria-disabled:pointer-events-none aria-disabled:opacity-50", className)}
        aria-busy={showProgress || undefined}
        onClick={(e) => {
          if (busy || running.current || off) return;
          returnFocus.current = actionFocusReturn(e.currentTarget, ++actionSequence, inputSeq);
          const snapshot = freezeConfirmation(freeze);
          if (!confirm) return void run(snapshot.v);
          setFrozen(snapshot);
          setAsking(true);
        }}
      >
        {showProgress && <Loader2 className="animate-spin motion-reduce:animate-none" />}
        {showProgress ? busyLabel : children}
        {showProgress && elapsed >= 2 && <span aria-hidden="true" className="tnum inline-block w-[5ch] shrink-0 text-right">{elapsed}초</span>}
      </Button>
      <Why id={whyId} why={why} className="basis-full" />
      {(showProgress || result) && <p id={`${whyId}-result`} role={result?.tone === "bad" ? "alert" : "status"} className={cn("basis-full text-xs text-pretty", result?.tone === "bad" ? "text-destructive" : "text-muted-foreground")}>
        {showProgress ? busyLabel : result?.text}
        {!showProgress && result?.steps ? result.steps.map((step) => <a key={step.href} href={step.href} className="ml-2 underline">{step.text}</a>) : null}
      </p>}
      {confirm && (
        <AlertDialog
          open={asking}
          onOpenChange={(o) => {
            setAsking(o);
            if (!o) setFrozen(null);
          }}
        >
          <AlertDialogContent onCloseAutoFocus={(e) => {
            e.preventDefault();
            returnFocus.current?.(e.target as HTMLElement);
          }}>
            <AlertDialogHeader>
              <AlertDialogTitle>{confirmTitle ?? "확인해 주세요"}</AlertDialogTitle>
              <AlertDialogDescription className="text-pretty whitespace-pre-line">{confirm}</AlertDialogDescription>
            </AlertDialogHeader>
            {stale && (
              <Notice tone="warn" icon={<span aria-hidden="true">↻</span>}>
                {staleNote ?? <><b>카드가 바뀌었어요</b> - 닫고 새 내용을 확인해 주세요.</>}
              </Notice>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>{stale || blocked ? "닫기" : "취소"}</AlertDialogCancel>
              {!blocked && <AlertDialogAction
                variant={danger ? "destructive" : "default"}
                disabled={stale || frozen === null || off}
                onClick={(e) => {
                  if (stale || frozen === null || off) {
                    e.preventDefault();
                    return;
                  }
                  const v = frozen.v;
                  setAsking(false);
                  setFrozen(null);
                  void run(v);
                }}
              >
                {confirmLabel}
              </AlertDialogAction>}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

/**
 * 칸 안 주 버튼 자리 한 규칙(ORB-295 K-50) - 오른쪽 아래. ActionButton 이 버튼 뒤에 그리는 이유 줄(p)은 버튼 줄 아래 오른쪽 정렬 한 줄
 * (양식 SpecForm·승인 카드 적용 줄과 같은 모양). 주 버튼을 맨 오른쪽에 둔다. 버튼 사이에 이유 줄이 끼어도 그림에서는 버튼들 뒤로 간다.
 */
export function FormActions({ children, className }: { children: ReactNode; className?: string }) {
  // 이유 줄(p)은 order-last 로 모든 버튼 뒤 - 꺼진 버튼이 둘 이상이어도 버튼끼리는 한 줄에 남는다(Codex r1: 「멈추기」 이유가 「보내기」를 다음 줄로 밀었다)
  return <div className={cn("flex flex-wrap items-center justify-end gap-2 [&>p]:order-last [&>p]:basis-full [&>p]:text-right", className)}>{children}</div>;
}

/** "person:…"·"agent:…" 같은 행위자를 아바타 + 이름으로. */
export function Actor({ actor, size = 22, className, link = true }: { actor: string | null | undefined; size?: number; className?: string; link?: boolean }) {
  const dir = useDir();
  const a = dir.actor(actor);
  const agent = a.kind === "agent" ? dir.agentOf(a.id) : undefined;
  const body = (
    <>
      {a.kind === "person" ? (
        <PersonAvatar name={a.name} size={size} />
      ) : a.kind === "agent" ? (
        <Mascot look={agent?.look} seed={a.id ?? a.name} mood={agent ? dir.moodOf(agent) : "idle"} size={size + 4} />
      ) : (
        <Mascot seed="orbit" system size={size + 4} />
      )}
      <span className="truncate" title={a.name}>{a.name}</span>
    </>
  );
  const cls = cn("inline-flex min-w-0 items-center gap-1.5 align-middle", className);
  if (link && a.kind === "agent" && a.id)
    return (
      <a href={`#/agents/${encodeURIComponent(a.id)}`} className={cn(cls, "hover:underline")}>
        {body}
      </a>
    );
  return <span className={cls}>{body}</span>;
}

/** 에이전트 칩 - 마스코트 + 이름(링크). */
export function AgentChip({ id, size = 24, className, showMood, wrapName }: { id: string | null | undefined; size?: number; className?: string; showMood?: boolean; wrapName?: boolean }) {
  const dir = useDir();
  const a = dir.agentOf(id);
  if (!id) return <span className="text-muted-foreground">없음</span>;
  if (a === undefined) return <IdChip id={id} />;
  const mood = dir.moodOf(a);
  return (
    showMood ? (
      // 기분 글은 자리가 모자라면 이름 아래로 내려간다 - 좁은 칸에서 이름을 깎거나 기분 글을 두 줄로 쪼개지 않는다
      <a href={`#/agents/${encodeURIComponent(a.id)}`} className={cn("inline-flex max-w-full min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-medium hover:underline", className)}>
        <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
          <Mascot look={a.look} seed={a.id} mood={mood} size={size} />
          <span className="truncate" title={a.name}>{a.name}</span>
        </span>
        <span className="text-xs font-normal whitespace-nowrap text-muted-foreground">· {MOOD_TEXT[mood]}</span>
      </a>
    ) : (
      <a href={`#/agents/${encodeURIComponent(a.id)}`} className={cn("inline-flex min-w-0 items-center gap-1.5 font-medium hover:underline", wrapName && "max-w-full", className)}>
        <Mascot look={a.look} seed={a.id} mood={mood} size={size} />
        <span className={wrapName ? "[overflow-wrap:anywhere]" : "truncate"} title={a.name}>{a.name}</span>
      </a>
    )
  );
}

/** 이름-값 표(dl). */
export function KV({ rows, className }: { rows: ([ReactNode, ReactNode] | null | false)[]; className?: string }) {
  return (
    <dl className={cn("grid grid-cols-[minmax(5.5rem,auto)_1fr] gap-x-4 gap-y-2.5 text-sm", className)}>
      {rows.filter(Boolean).map((r, i) => {
        const [k, v] = r as [ReactNode, ReactNode];
        return (
          <div key={i} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-keep [overflow-wrap:anywhere]">{v}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/** 사람이 쓴 긴 글(줄바꿈 유지, HTML 아님). */
export function Prose({ text, className }: { text: string; className?: string }) {
  return <div className={cn("text-sm leading-relaxed whitespace-pre-wrap break-words", className)}>{text}</div>;
}

/** 꺼진 버튼 옆에 눈에 보이는 이유 한 줄(ORB-244) - title(마우스 올림)만으로 두지 않는다. 이유가 없으면 아무것도 그리지 않는다. */
export function Why({ why, className, id }: { why: string | null | undefined; className?: string; id?: string }) {
  if (!why) return null;
  return <p id={id} className={cn("text-xs text-pretty text-muted-foreground", className)}>{why}</p>;
}

/**
 * 긴 글을 세 줄까지만 보이고 끝은 말줄임 - 「전체 보기」로 펼친다(ORB-248, AI 지적). 짧으면 그대로.
 * 글자 수(LONG_TEXT_AT)는 그리기 전 짐작일 뿐 - 그린 뒤 실제로 세 줄을 넘어 잘렸을 때만 버튼을 둔다(넓은 화면에서 다 보이는데 붙던 것, ORB-317 S069).
 */
export const LONG_TEXT_AT = 160;
export function LongText({ text, className }: { text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(() => text.length > LONG_TEXT_AT);
  const body = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = body.current;
    if (el === null || open || text.length <= LONG_TEXT_AT) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1); // GUARD:orb317-clip-measured
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  const long = text.length > LONG_TEXT_AT && (open || clipped);
  return (
    <span className={cn("min-w-0 [overflow-wrap:anywhere]", className)}>
      <span ref={body} className={cn("block whitespace-pre-wrap", text.length > LONG_TEXT_AT && !open && "line-clamp-3")}>{text}</span>
      {long && (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="mt-0.5 inline-flex min-h-6 items-center text-xs font-medium text-primary underline-offset-2 hover:underline">
          {open ? "접기" : "전체 보기"}
        </button>
      )}
    </span>
  );
}

/** 이름표 + 값(커밋 칩 등)을 한 덩어리로 - 좁은 화면에서 이름표와 값이 다른 줄로 갈라지지 않게(ORB-248). */
export function Labeled({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex max-w-full min-w-0 items-center gap-1 whitespace-nowrap", className)}>
      {/* 이름표도 칸이 모자라면 말줄임(긴 가지 이름 - 'feature/…/validation 끝') - 줄바꿈은 여전히 안 한다 */}
      <span className="min-w-0 truncate" title={typeof label === "string" ? label : undefined}>{label}</span>
      {children}
    </span>
  );
}

type PowerActionProps<T, F> = Omit<Parameters<typeof ActionButton<T, F>>[0], "children" | "variant" | "size" | "danger">;

export function PowerActionButton<T, F = undefined>({
  enabled,
  labelPrefix,
  ...props
}: PowerActionProps<T, F> & { enabled: boolean; labelPrefix?: string }) {
  return (
    <ActionButton {...props} variant="outline" size="sm">
      <Power aria-hidden="true" />
      {labelPrefix && <span className="sr-only">{labelPrefix} </span>}
      {enabled ? "끄기" : "켜기"}
    </ActionButton>
  );
}

/** 좁은 화면에서 탭이 둥근 막대 밖으로 떨어지거나 잘리지 않게 - 막대 안에서 줄을 바꾼다(ORB-248). */
export const WRAP_TABS =
  "h-auto group-data-horizontal/tabs:h-auto max-w-full flex-wrap justify-start rounded-none [&>[data-slot=tabs-trigger]]:h-8 [&>[data-slot=tabs-trigger]]:flex-none";

/** 알림 띠 - 한 화면에 같은 말의 띠는 하나. 행동이 있으면 action 으로 오른쪽 버튼 하나. */
export function Notice({ tone = "info", children, icon, action }: { tone?: ToneName; children: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div role="status" className={cn("flex min-w-0 flex-wrap items-start gap-2.5 rounded-lg px-3 py-3 text-[13px] leading-[18px]", TONE_CLASS[tone])}>
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      {/* 색 띠 안의 글 링크는 띠의 글색 + 밑줄 - 브랜드색 링크는 다크 경고 띠 위에서 대비가 모자랐다. 버튼 모양 링크(data-slot)는 그대로 둔다 */}
      <div className="min-w-0 flex-[1_1_12rem] text-pretty [&_a:not([data-slot])]:font-medium [&_a:not([data-slot])]:text-current [&_a:not([data-slot])]:underline [&_a:not([data-slot])]:underline-offset-2">{children}</div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </div>
  );
}

// ── 목록 줄·지금 상태 줄·칸·숫자 (ORB-362) ─────────────────────────────────────
// 화면 틀 세 가지(목록·상세·양식)가 같이 쓰는 부품. 같은 크기 카드가 줄지은 화면은 목록 줄로, 상세 화면 머리 아래에는
// 지금 상태 줄을, 양식 칸은 이름·도움말·오류를 가진 Field 로, 숫자는 "읽는 중"과 "모름"을 0 과 다르게 그리는 Stat 으로.

/**
 * 목록 묶음 - 테두리 상자 하나 안에서 줄(ListRow)이 선으로 나뉜다.
 * 머리(title·count·action)는 준 것만 그린다. 줄이 없으면 empty 한 줄, empty 도 없으면 아무것도 그리지 않는다
 * (읽는 중에는 ListSkeleton 을 쓴다 - 읽는 중에 "없어요"를 보이지 않는다).
 * collapsed 면 머리만 그린다 - 접은 묶음이 통째로 사라지면 다시 펼 버튼도 없어진다. 펼치는 버튼은 action 으로 준다(aria-expanded 는 그 버튼에).
 */
export function ListGroup({
  title,
  count,
  action,
  children,
  empty,
  collapsed,
  bare,
  className,
  "aria-label": ariaLabel,
}: {
  title?: ReactNode;
  count?: number;
  action?: ReactNode;
  children?: ReactNode;
  empty?: ReactNode;
  collapsed?: boolean;
  /** 상자(구역·펼친 칸) 안에 넣는 목록 - 테두리·바탕 없이 줄 사이 선만. 상자 안에 상자를 만들지 않는다. */
  bare?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const rows = Children.toArray(children);
  if (rows.length === 0 && empty === undefined && collapsed !== true) return null;
  const head = title !== undefined || action !== undefined;
  return (
    <div className={cn(bare ? "min-w-0" : "surface min-w-0 overflow-hidden", className)}>
      {head && (
        <div className={cn("flex min-h-8 items-center justify-between gap-2 px-3 py-1", collapsed !== true && "border-b border-border")}>
          <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <span className="min-w-0 truncate" title={typeof title === "string" ? title : undefined}>{title}</span>
            {count !== undefined && <span className="tnum text-subtle-foreground">{count}</span>}
          </div>
          {action !== undefined && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
        </div>
      )}
      {collapsed === true ? null : rows.length > 0 ? (
        <ul role="list" aria-label={ariaLabel ?? (typeof title === "string" ? title : undefined)} data-list-rows="" className="divide-y divide-border">
          {rows.map((row, i) => (
            <li key={isValidElement(row) && row.key !== null ? row.key : i} className="min-w-0">
              {row}
            </li>
          ))}
        </ul>
      ) : (
        <div className="px-3 py-2.5 text-[13px] leading-[18px] text-pretty text-muted-foreground">{empty}</div>
      )}
    </div>
  );
}

/**
 * 목록 한 줄 - [앞 기호] [제목 · 덧붙임] [오른쪽: 표지 셋까지 · 시각] (+ 줄 끝 버튼 하나).
 * href 가 있으면 줄 전체가 링크 하나다. 링크 안에 버튼·링크를 또 넣지 않는다 - 줄 안 행동은 action 으로 주면 링크 바깥 형제로 그린다.
 * 덧붙임이 내려가면 제목 시작선에 맞춘다. 오른쪽 묶음과 행동 칸은 첫 줄 높이에 맞춘다. 좁아서 자리가 모자라면 오른쪽 묶음도 줄을 바꾼다.
 * 한 줄 줄은 제목이 먼저다(긴 제목은 덧붙임을 줄인다 - 덧붙임에 바닥 폭을 주면 홈 피드처럼 좁은 칸에서 제목이 더 잘린다). 덧붙임이 칩 여러 개이거나 꼭 보여야 하면 twoLine 으로 둔다.
 * 제목은 한 줄 말줄임(전체 글은 title). 가리면 안 되는 제목은 wrapTitle 로 줄바꿈한다.
 * wrapTitle 줄의 덧붙임은 제목 옆 자리가 14rem 보다 좁으면 제목 아래 줄로 내려가 넓게 쓴다(폭 0 으로 눌려 한 글자씩 잘리지 않게).
 * 한 줄짜리 줄은 제목과 덧붙임을 가운데로 맞춘다(덧붙임에 오브·ID 칩이 있어도 제목이 어긋나지 않게).
 */
export function ListRow({
  href,
  onClick,
  icon,
  title,
  titleText,
  meta,
  metaText,
  badges,
  time,
  action,
  twoLine = false,
  wrapTitle = false,
  tone,
  className,
}: {
  href?: string;
  onClick?: () => void;
  icon?: ReactNode;
  title: ReactNode;
  titleText?: string;
  meta?: ReactNode;
  metaText?: string;
  badges?: ReactNode;
  time?: ReactNode;
  action?: ReactNode;
  twoLine?: boolean;
  wrapTitle?: boolean;
  tone?: "bad" | "warn";
  className?: string;
}) {
  const full = titleText ?? (typeof title === "string" ? title : undefined);
  const fullMeta = metaText ?? (typeof meta === "string" ? meta : undefined);
  // 상세로 이어지는 피드의 요약은 넓은 폭에서도 제목을 먼저 보여 준다.
  const textMeta = isValidElement<{ title?: string }>(meta) && meta.type === "span" && typeof meta.props.title === "string";
  const fitMeta = !twoLine && !wrapTitle && typeof title === "string" && href !== undefined && textMeta;
  const wrapMeta = textMeta || (!twoLine && typeof meta === "string");
  const wrapText = wrapTitle || wrapMeta || fullMeta === undefined;
  const body = (
    <>
      {/* 앞 기호 + 글은 한 묶음 - 줄이 좁아 오른쪽 묶음이 내려가도 기호가 글과 떨어지지 않는다 */}
      <span className="flex min-w-0 flex-[1_1_12rem] items-start gap-x-2.5">
        {icon !== undefined && (
          <span className={cn("flex h-5 min-w-4 shrink-0 items-center justify-center", tone === "bad" && "text-bad", tone === "warn" && "text-warn")}>{icon}</span>
        )}
        <span data-list-row-text="" data-list-row-fit-meta={fitMeta ? "" : undefined} data-list-row-text-meta={textMeta ? "" : undefined} className={cn("flex min-w-0 flex-1 flex-col gap-x-2 gap-y-0.5", !twoLine && (wrapTitle ? "sm:flex-row sm:flex-wrap sm:items-baseline" : "sm:flex-row sm:items-center"), !wrapTitle && meta !== undefined && "sm:flex-wrap")}>
          <span className={cn("block min-w-0 max-w-full text-sm font-medium", wrapTitle ? "text-pretty [overflow-wrap:anywhere]" : "truncate")} title={wrapTitle ? undefined : full}>
            {title}
          </span>
          {meta !== undefined && (
            <span className={cn("block min-w-0 max-w-full text-[13px] leading-[18px] text-muted-foreground", wrapText ? "[overflow-wrap:anywhere]" : "truncate", !twoLine && (wrapMeta && !wrapTitle ? "sm:flex-[1_1_auto]" : "sm:flex-[1_1_14rem]"))} title={metaText ?? (wrapText ? undefined : fullMeta)}>{meta}</span>
          )}
        </span>
      </span>
      {(badges !== undefined || time !== undefined) && (
        <span data-list-row-end="" className="ml-auto flex min-h-5 max-w-full shrink-0 flex-wrap items-center justify-end gap-2 sm:max-w-[55%] sm:shrink">
          {badges}
          {time !== undefined ? <span data-list-row-time="" className="tnum min-w-[4.5rem] text-right text-xs whitespace-nowrap text-subtle-foreground">{time}</span> : <span data-list-row-time="" aria-hidden="true" />}
        </span>
      )}
    </>
  );
  const row = cn(
    "flex min-w-0 flex-[1_1_12rem] flex-wrap items-start gap-x-2.5 gap-y-1 px-3 sm:flex-nowrap",
    twoLine ? "min-h-14 py-2" : "min-h-10 py-2.5",
    (href !== undefined || onClick !== undefined) && "transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
  );
  return (
    <div data-list-row="" className={cn("flex min-w-0 flex-wrap items-start", className)}>
      {href !== undefined ? (
        <a href={href} onClick={onClick} className={row}>
          {body}
        </a>
      ) : onClick !== undefined ? (
        <button type="button" onClick={onClick} className={cn(row, "text-left")}>
          {body}
        </button>
      ) : (
        <div className={row}>{body}</div>
      )}
      <div data-list-row-action="" className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-y-1">{action}</div>
    </div>
  );
}

/** 목록 자리 표시 - 읽는 중에 줄 모양만 보인다(0 이나 "없어요"를 보이지 않는다). */
export function ListSkeleton({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("surface min-w-0 divide-y divide-border overflow-hidden", className)} aria-busy="true" aria-label="읽는 중">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-10 items-center gap-2.5 px-3">
          <Shimmer className="size-4 rounded-full" />
          <Shimmer className={cn("h-3.5 rounded-md", i % 3 === 0 ? "w-2/5" : i % 3 === 1 ? "w-3/5" : "w-1/2")} />
          <Shimmer className="ml-auto h-3 w-12 rounded-md" />
        </div>
      ))}
    </div>
  );
}

/**
 * 지금 상태 줄 - 상세 화면 머리 바로 아래 한 줄: [상태 표지] [지금 무슨 상태이고 왜인지 한 문장] [다음 할 일 버튼 하나].
 * 할 일이 없으면 action 없이 문장만. 모르면 "확인 못 함"을 말한다(모름을 '문제 없음'으로 쓰지 않는다).
 * 상태색은 표지에만 - 줄 바탕은 카드색이고, bad·warn 일 때만 그 옅은 바탕.
 */
export function StatusStrip({
  tone,
  label,
  icon,
  state,
  table = STATE,
  children,
  action,
  code,
  className,
}: ({
  tone: ToneName;
  label: ReactNode;
  state?: string;
} | {
  tone?: never;
  label?: never;
  state: string;
}) & {
  table?: Record<string, StateMeta>;
  icon?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  code?: string | null;
  className?: string;
}) {
  const keyed = state !== undefined && Object.hasOwn(table, state);
  const unknownKey = state !== undefined && !keyed; // 표에 없는 상태 키 - 함께 온 tone·label(예: 성공)을 그대로 쓰지 않는다(RV11)
  const stripTone = keyed ? table[state]!.tone : unknownKey ? "warn" : tone ?? "warn";
  const symbol = unknownKey ? TONE_SYMBOL.warn : typeof icon === "boolean" ? TONE_SYMBOL[stripTone] : icon || TONE_SYMBOL[stripTone];
  return (
    <div
      role="status"
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5",
        stripTone === "bad" ? "border-transparent bg-bad-soft" : stripTone === "warn" ? "border-transparent bg-warn-soft" : "border-border bg-card",
        className,
      )}
    >
      {keyed ? <StateBadge k={state} table={table} /> : (
        <Tone tone={stripTone}>
          <span aria-hidden="true">{symbol}</span>
          <span>{unknownKey ? "확인 못 함" : label ?? "확인 못 함"}</span>
        </Tone>
      )}
      {/* 코드 표지는 문장 끝에 붙인다 - 따로 떨어진 칸이면 좁은 폭(360)에서 혼자 한 줄로 떨어진다(ORB-536-4) */}
      <p className="min-w-0 flex-[1_1_16rem] text-sm text-pretty">{children}{code ? <>{" "}<CodeHint code={code} /></> : null}</p>
      {action !== undefined && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}

/**
 * 양식 칸 하나 - 이름은 칸 위, 도움말·오류는 칸 아래 한 줄. 이름은 label-for 로 칸에 묶는다(placeholder 는 이름이 아니다).
 * 필수 칸은 이름 옆에 "필수"라고 글로 적는다(별표만 쓰지 않는다). 오류는 칸 아래에서 바로 읽힌다(role="alert").
 * 칸 쪽에는 {...fieldAria(id, { help, error, required })} 를 펼쳐 도움말·오류를 화면 낭독기가 칸과 함께 읽게 한다.
 */
export function Field({
  label,
  htmlFor,
  required = false,
  help,
  error,
  children,
  className,
}: {
  label: ReactNode;
  htmlFor: string;
  required?: boolean;
  help?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const bad = error !== undefined && error !== null && error !== false && error !== "";
  const hint = help !== undefined && help !== null && help !== false && help !== "";
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="flex flex-wrap items-baseline gap-x-1.5 text-[13px] leading-[18px] font-medium">
        {label}
        {required && <span data-required-mark="" className="text-xs font-normal text-muted-foreground">필수</span>}
      </label>
      {children}
      {bad ? (
        <p id={`${htmlFor}-error`} role="alert" className="text-xs text-pretty text-bad">
          {error}
        </p>
      ) : hint ? (
        <p id={`${htmlFor}-help`} className="text-xs text-pretty text-muted-foreground">
          {help}
        </p>
      ) : null}
    </div>
  );
}


/** Field 안의 칸에 펼치는 속성 - id 와, 지금 보이는 도움말·오류 글을 칸에 잇는 aria 값. */
export function fieldAria(id: string, o: { help?: unknown; error?: unknown; required?: boolean } = {}): { id: string; "aria-describedby"?: string; "aria-invalid"?: true; "aria-required"?: true } {
  const has = (v: unknown) => v !== undefined && v !== null && v !== false && v !== "";
  return {
    id,
    ...(has(o.error) ? { "aria-describedby": `${id}-error`, "aria-invalid": true as const } : has(o.help) ? { "aria-describedby": `${id}-help` } : {}),
    ...(o.required ? { "aria-required": true as const } : {}),
  };
}

/**
 * 숫자 하나 - value 가 undefined 면 읽는 중(자리 표시), null 이면 모름("-"), 숫자·글이면 그 값.
 * 0 은 "읽었더니 0"일 때만 보인다. 읽는 중·모름을 0 으로 그리지 않는다.
 */
export function Stat({ label, value, hint, href, className }: { label: ReactNode; value: ReactNode | null | undefined; hint?: ReactNode; href?: string; className?: string }) {
  const body = (
    <>
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {value === undefined ? (
        <span aria-busy="true" className="flex h-7 items-center">
          <Shimmer className="h-5 w-10 rounded-md" />
          <span className="sr-only">읽는 중</span>
        </span>
      ) : value === null ? (
        <span className="text-xl leading-7 font-semibold text-muted-foreground" title="확인하지 못했어요">
          <span aria-hidden="true">-</span>
          <span className="sr-only">확인하지 못했어요</span>
        </span>
      ) : (
        <span className="tnum text-xl leading-7 font-semibold tracking-[-0.01em]">{value}</span>
      )}
      {hint !== undefined && <span className="min-w-0 truncate text-xs text-subtle-foreground" title={typeof hint === "string" ? hint : undefined}>{hint}</span>}
    </>
  );
  const box = cn("surface flex min-w-0 flex-col gap-0.5 px-3 py-2.5", className);
  return href !== undefined ? (
    <a href={href} className={cn(box, "transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none")}>
      {body}
    </a>
  ) : (
    <div className={box}>{body}</div>
  );
}

/**
 * 다음에 기다리는 일 - 한 일을 끝낸 화면(답을 적용한 카드, merge 한 변경)에서 다음 일로 바로 가는 한 줄.
 * 홈의 "나를 기다리는 것"과 같은 목록에서 사람이 답할 것(결정 대기 · 적용 대기) 가운데 지금 화면이 아닌 첫 항목을 고른다.
 * 아직 읽지 못했거나 더 없으면 아무것도 그리지 않는다(없는 일을 지어내지 않고, "없어요"라고도 하지 않는다).
 */
export function NextUp({ current, className }: { current?: string; className?: string }) {
  const attention = useDir().attention;
  if (attention === undefined) return null;
  const here = current ?? (typeof window === "undefined" ? "" : window.location.hash);
  // 승인 카드는 주소의 쿼리 · 끝 슬래시와 상관없이 같은 카드 id 면 지금 화면이다(ORB-537-3). 다른 길(merge 범위 등)은 쿼리가 곧 대상이라 글자 그대로 비교한다.
  const at = parseHash(here);
  const isHere = (href: string): boolean => {
    if (href === here) return true;
    const to = parseHash(href);
    return at.name === "approval" && to.name === "approval" && to.params.id === at.params.id;
  };
  const waiting = attention.items.filter((i) => (i.kind === "decide" || i.kind === "apply") && !isHere(i.href));
  const next = waiting[0];
  if (next === undefined) return null;
  return (
    <p className={cn("flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] leading-[18px] text-muted-foreground", className)}>
      <span className="shrink-0">다음에 기다리는 일</span>
      <a href={next.href} className="min-w-0 font-medium text-primary underline-offset-2 [overflow-wrap:anywhere] hover:underline">
        {startCardTitleText(next.title, next.titleIssue)}
      </a>
      {waiting.length > 1 && (
        <a href="#/" className="shrink-0 underline-offset-2 hover:underline">
          외 {waiting.length - 1}건 모두 보기
        </a>
      )}
    </p>
  );
}
