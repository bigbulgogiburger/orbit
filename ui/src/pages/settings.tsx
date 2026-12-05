// 사람·기록 - 결정은 사람이 한다. 전체 owner 는 어디서나, 그 밖에는 프로젝트 구성원(owner·approver)만 답할 수 있다.
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Actor, CodeHint, EmptyState, ErrorState, IdChip, ListGroup, ListRow, Notice, PageHeader, PageSkeleton, Section, Tone, When, Why } from "@/components/common";
import { PersonAvatar } from "@/components/mascot";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { enc, get } from "@/lib/api";
import { auditActionText, auditSubjectName } from "@/lib/audit-text";
import { PERSON_ROLE } from "@/lib/labels";
import { openCreate, sessionStore, useStore } from "@/lib/store";
import type { AuditEntry, Person } from "@/lib/types";
import { collapseWorkTitle } from "@/lib/work-title";

/** 감사 기록 대상 id → 화면 길(아는 모양만). */
function subjectHref(s: string): string | null {
  const e = encodeURIComponent(s);
  if (s.startsWith("apr-")) return `#/approvals/${e}`;
  if (s.startsWith("work-")) return `#/work/${e}`;
  if (s.startsWith("agt-")) return `#/agents/${e}`;
  if (s.startsWith("prj-")) return `#/projects/${e}`;
  if (s.startsWith("run-")) return "#/runs";
  return null;
}

/** 「열기」로 다른 화면에 갔다가 뒤로 오면 같은 자리로(ORB-269) - 해시 길 이동은 같은 페이지라 모듈 안 값으로 충분(새로 고침하면 맨 위). */
const AUDIT_PAGE = 20;
/** 서버에서 한 번에 읽는 줄 수(ORB-538) - 화면에는 AUDIT_PAGE 씩 펼치고, 읽은 줄을 다 펼치면 next 로 이어 읽는다. */
const AUDIT_FETCH = 80;
const auditKind = (action: string): string => auditActionText(action.split(".")[0]! + ".");
type AuditPage = { entries: AuditEntry[]; next: number | null; prefixes?: string[] };
/**
 * 종류 고르기(ORB-538) - 서버가 준 전체 감사의 동작 앞부분을 화면 이름으로 묶는다. 값은 그 이름에 든 앞부분들(쉼표) - 서버가 그것으로 거른다.
 * '기타 기록' 처럼 한 이름에 앞부분이 여럿이면 함께 보낸다.
 */
export function auditKinds(prefixes: readonly string[]): { label: string; value: string }[] {
  const by = new Map<string, string[]>();
  // 서버가 받는 모양(src/core/audit.ts AUDIT_PREFIX)만 - 아니면 고르는 순간 400 이 난다.
  for (const p of prefixes) if (/^[a-z][a-z0-9_-]{0,40}$/.test(p)) by.set(auditKind(p), [...(by.get(auditKind(p)) ?? []), p]);
  return [...by].map(([label, ps]) => ({ label, value: [...new Set(ps)].sort().join(",") })).sort((a, b) => a.label.localeCompare(b.label, "ko"));
}
/** 첫 쪽 주소 - 종류가 있으면 서버가 prefix 로 거른다. 다음 쪽은 이 주소에 &before=<next>. */
/**
 * 첫 쪽이 새 줄로 다시 읽혔을 때 이어 읽은 줄과 사이가 비었는가(Codex r1) - 이어 읽은 줄은 그때의 첫 쪽까지 담으므로, 그 가장 새 줄이
 * 새 첫 쪽의 가장 옛 줄보다 옛것이면(새 줄이 한 쪽보다 많이 쌓였다) 그 사이 줄을 아무도 읽지 않았다. 그러면 버리고 새 첫 쪽의 next 부터 다시 이어 읽는다.
 */
export function auditGap(first: readonly { id: number }[], firstNext: number | null, more: readonly { id: number }[]): boolean {
  if (firstNext === null || first.length === 0 || more.length === 0) return false;
  const oldestFirst = Math.min(...first.map((e) => e.id));
  return Math.max(...more.map((e) => e.id)) < oldestFirst;
}

/**
 * 이어 읽은 쪽이 돌아왔을 때 담을 것(base = 요청할 때의 첫 쪽 + 그때까지 이어 읽은 줄) - 응답을 기다리는 사이 첫 쪽이 다시 읽혀 사이가 비면
 * 버린다(null, 새 첫 쪽의 next 부터 다시 이어 읽는다, Codex d1). 첫 쪽이 바뀔 때의 검사만으로는 늦게 온 응답을 못 거른다.
 */
export function nextMore(first: { entries: readonly AuditEntry[]; next: number | null } | undefined, path: string, base: readonly AuditEntry[], page: AuditPage): { path: string; entries: AuditEntry[]; next: number | null } | null {
  const entries = [...base, ...page.entries];
  if (first !== undefined && auditGap(first.entries, first.next, entries)) return null;
  return { path, entries, next: page.next };
}

/** 이어 읽기 오류 중 지금 종류(path)의 것만(ORB-542) - 종류를 바꾼 뒤 늦게 실패한 앞 종류의 요청이 지금 종류를 멈추지 않게. */
export const moreErrorFor = (e: { path: string; message: string } | null, path: string): string | null => (e !== null && e.path === path ? e.message : null);

export const auditPath = (kind: string): string => `/api/audit?limit=${AUDIT_FETCH}${kind === "" ? "" : `&prefix=${enc(kind)}`}`;
let savedScroll: number | null = null;
let savedAuditView: { kind: string; limit: number } | null = null;
function rememberScroll(): void {
  savedScroll = Math.round(window.scrollY);
}
function takeScroll(): number | null {
  const y = savedScroll;
  savedScroll = null;
  savedAuditView = null;
  return y;
}

export function SettingsPage() {
  const session = useStore(sessionStore);
  const dir = useDir();
  const people = useApi<{ people: Person[] }>("/api/people");
  // 종류(서버 prefix 값)와 펼친 줄 수 - 「열기」 뒤 돌아오면 그대로(savedAuditView).
  const [kind, setKind] = useState(() => savedAuditView?.kind ?? "");
  const [auditLimit, setAuditLimit] = useState(() => savedAuditView?.limit ?? AUDIT_PAGE);
  const path = auditPath(kind);
  const audit = useApi<AuditPage>(path);
  // 첫 쪽 뒤로 이어 읽은 줄(ORB-538) - 그때의 첫 쪽도 함께 담아, 첫 쪽이 새 줄로 다시 읽혀도 사이가 비지 않는다.
  const [more, setMore] = useState<{ path: string; entries: AuditEntry[]; next: number | null } | null>(null);
  // 읽는 중도 그 요청의 종류 주소로 담는다 - 이전 종류의 요청이 끝나지 않아도 지금 종류의 이어 읽기가 막히지 않게(ORB-542 Codex d1).
  const [moreBusyPath, setMoreBusy] = useState<string | null>(null);
  const moreBusy = moreBusyPath === path;
  // 이어 읽기 오류는 그 요청의 종류 주소와 함께 담는다 - 지금 종류의 것만 보이고 이어 읽기를 멈춘다(ORB-542).
  const [moreFailure, setMoreError] = useState<{ path: string; message: string } | null>(null);
  const moreError = moreErrorFor(moreFailure, path);
  const [knownPrefixes, setKnownPrefixes] = useState<string[] | null>(null);
  const name = (e: AuditEntry): string | null => {
    const work = dir.work.find((w) => w.id === e.subject);
    return auditSubjectName(
      dir.agentOf(e.subject)?.name ?? dir.projectOf(e.subject)?.name ?? (work ? collapseWorkTitle(work.title) : people.data?.people.find((p) => p.id === e.subject)?.name),
      e.detail,
    );
  };
  const restored = useRef(false);
  // 이어 읽기 응답이 돌아올 때의 첫 쪽 - 요청을 보낸 뒤 첫 쪽이 다시 읽혔을 수 있다.
  const firstRef = useRef(audit.data);
  firstRef.current = audit.data;
  // 응답이 올 때의 종류 주소 - 종류를 바꾼 뒤 늦게 온 이전 종류의 응답이 지금 종류의 이어 읽은 줄을 덮지 않게(ORB-542 Codex d2).
  const pathRef = useRef(path);
  pathRef.current = path;
  // 이어 읽기 요청 순번 - 종류를 바꿨다 돌아와도(전체 → 작업 → 전체) 마지막 요청의 응답 · 오류만 담는다(ORB-542 Codex d3).
  const moreSeq = useRef(0);
  const firstEntries = audit.data?.entries ?? [];
  const extra = more !== null && more.path === path ? more : null;
  const firstIds = new Set(firstEntries.map((e) => e.id));
  const entries = extra === null ? firstEntries : [...firstEntries, ...extra.entries.filter((e) => !firstIds.has(e.id))].sort((a, b) => b.id - a.id);
  const next = extra !== null ? extra.next : (audit.data?.next ?? null);
  const wantMore = audit.data !== undefined && next !== null && entries.length < auditLimit && !moreBusy && moreError === null;
  useEffect(() => {
    if (audit.data?.prefixes) setKnownPrefixes(audit.data.prefixes);
    // 첫 쪽이 다시 읽혀 이어 읽은 줄과 사이가 비면 이어 읽은 것을 버린다 - 아래 이어 읽기가 새 첫 쪽의 next 부터 다시 채운다.
    if (audit.data !== undefined && more !== null && more.path === path && auditGap(audit.data.entries, audit.data.next, more.entries)) setMore(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 첫 쪽이 바뀔 때만 본다.
  }, [audit.data]);
  // 펼칠 줄이 읽은 줄보다 많으면 다음 쪽을 이어 읽는다(「더 보기」 · 돌아와서 펼친 수 되살리기).
  useEffect(() => {
    if (!wantMore || next === null || audit.data === undefined) return;
    const at = path;
    const base = extra?.entries ?? audit.data.entries;
    const seq = ++moreSeq.current;
    setMoreBusy(at);
    get<AuditPage>(`${at}&before=${next}`)
      .then((page) => {
        if (pathRef.current === at && moreSeq.current === seq) setMore(nextMore(firstRef.current, at, base, page));
      })
      .catch((e: unknown) => {
        if (moreSeq.current === seq) setMoreError({ path: at, message: e instanceof Error ? e.message : "감사 기록을 더 읽지 못했어요" });
      })
      .finally(() => {
        if (moreSeq.current === seq) setMoreBusy(null);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 읽기를 시작하는 값만 본다(base 는 그때의 쪽).
  }, [wantMore, next, path]);
  const loaded = people.data !== undefined && audit.data !== undefined;
  useEffect(() => {
    if (!loaded || restored.current) return;
    restored.current = true;
    const y = takeScroll();
    // 화면 바뀜의 "맨 위로"(app.tsx) 뒤에 오도록 한 프레임 미룬다.
    if (y !== null && Number.isFinite(y) && y > 0) requestAnimationFrame(() => window.scrollTo({ top: y }));
  }, [loaded]);
  const err = people.error ?? audit.error;
  if (err)
    return (
      <ErrorState
        error={err}
        onRetry={() => {
          people.reload();
          audit.reload();
        }}
      />
    );
  if (!people.data || !session) return <PageSkeleton />;
  const owner = session.person.role === "owner";
  // 종류 목록은 서버의 전체 접두 목록으로(첫 쪽 줄이 아니라). 옛 응답처럼 목록이 없으면 받은 줄의 앞부분으로.
  const kinds = auditKinds(audit.data?.prefixes ?? knownPrefixes ?? firstEntries.map((entry) => entry.action.split(".")[0]!));
  const kindOptions = kind === "" || kinds.some((k) => k.value === kind) ? kinds : [...kinds, { label: auditKind(kind.split(",")[0]!), value: kind }];
  // 종류를 고르면 도는 이어 읽기를 지난 것으로 친다 - 돌아와도 그 요청의 읽는 중 · 늦은 오류가 남지 않게(ORB-542 Codex d4).
  const pickKind = (value: string) => { moreSeq.current++; setKind(value); setAuditLimit(AUDIT_PAGE); setMoreError(null); setMoreBusy(null); };
  return (
    <div className="space-y-7">
      <PageHeader
        title="사람·기록"
        description="함께 쓰는 사람을 관리하고 누가 무엇을 했는지 봐요."
        actions={
          owner ? (
            <Button size="sm" onClick={() => openCreate("person")}>
              <UserPlus /> 사람 추가
            </Button>
          ) : undefined
        }
      />
      {dir.attention?.summary.estop === true && <Notice tone="bad" action={<Button size="sm" variant="outline" asChild><a href="#/heartbeat">상태 보기</a></Button>}>모두 멈춤 중이에요. 새 자동 실행과 배포를 시작하지 않아요.</Notice>}
      <details className="text-xs text-muted-foreground"><summary className="min-h-6 cursor-pointer">결정 권한 안내</summary><Why why="전체 owner 는 어디서나 답할 수 있어요. 프로젝트의 결정은 그 프로젝트의 owner·approver 도 답할 수 있어요. 승인 카드는 카드의 '답할 수 있는 사람'에 적힌 사람만 답해요." /></details>
      <div className="space-y-7">
        <Section title="사람">
          <ListGroup aria-label="사람">
            {people.data.people.map((p) => (
              <ListRow key={p.id} icon={<PersonAvatar name={p.name} size={20} />} title={p.name}
                meta={PERSON_ROLE[p.role] ?? "역할 확인 못 함"}
                badges={<>{p.id === session.person.id && <Tone tone="muted">나</Tone>}{PERSON_ROLE[p.role] === undefined && <CodeHint code={p.role} />}</>}
                time={<When iso={p.createdAt} className="text-xs" />} />
            ))}
          </ListGroup>
          {owner && <p className="mt-3 px-3 text-xs text-pretty text-muted-foreground">추가한 사람은 이 PC 터미널에서 'npx orbit open --as 이름' 으로 로그인 링크를 받아요.</p>}
        </Section>
        <Section title="감사 기록" description="새것부터 보여요. 종류를 고르면 그 종류만 처음부터 끝까지 찾아요." action={kindOptions.length > 0 && (
          <NativeSelect aria-label="감사 기록 종류" value={kind} onChange={(event) => pickKind(event.target.value)}>
            <NativeSelectOption value="">모든 종류</NativeSelectOption>
            {kindOptions.map((k) => <NativeSelectOption key={k.value} value={k.value}>{k.label}</NativeSelectOption>)}
          </NativeSelect>
        )}>
          {audit.data === undefined ? (
            <p role="status" className="px-3 text-sm text-muted-foreground">감사 기록을 읽는 중이에요…</p>
          ) : entries.length === 0 && kind === "" ? (
            <EmptyState compact title="아직 감사 기록이 없어요" hint="사람과 에이전트가 한 일이 여기에 남아요." />
          ) : entries.length === 0 ? (
            <EmptyState onClearFilters={() => pickKind("")} compact />
          ) : (
            <ListGroup aria-label="감사 기록" className="[--list-row-action-width:2.75rem]">
              {entries.slice(0, auditLimit).map((e) => {
                const subject = name(e);
                const action = auditActionText(e.action);
                const href = subjectHref(e.subject);
                return <ListRow key={e.id} title={<span className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                  <Actor actor={e.actor} size={20} className="max-w-full text-sm font-medium" />
                  <span className="text-sm [overflow-wrap:anywhere]">{action}</span>
                  {subject && <span className="block min-w-0 max-w-full truncate text-sm font-medium" title={subject}>{subject}</span>}
                  </span>} titleText={[dir.actor(e.actor).name, action, subject].filter(Boolean).join(" · ")}
                    meta={subject ? undefined : <IdChip id={e.subject} max="8rem" />} badges={<CodeHint code={e.action} />}
                    time={<When iso={e.at} className="text-xs" />} action={href ? (
                      <a
                        onClick={() => { savedAuditView = { kind, limit: auditLimit }; rememberScroll(); }}
                        href={href}
                        className="inline-flex size-7 items-center justify-center rounded-md text-primary hover:bg-secondary"
                        aria-label={`${subject ?? action} 열기`}
                        title="열기"
                      >
                        <ArrowUpRight className="size-3.5" aria-hidden="true" />
                      </a>
                    ) : undefined} />
              })}
            </ListGroup>
          )}
          {moreError !== null && <p role="alert" className="px-3 pt-2 text-sm text-warn">{moreError}</p>}
          {audit.data !== undefined && (entries.length > auditLimit || next !== null) && (
            <div className="flex justify-center pt-2">
              <Button size="sm" variant="outline" disabled={moreBusy} onClick={() => { setMoreError(null); setAuditLimit(auditLimit + AUDIT_PAGE); }}>{moreBusy ? "읽는 중이에요…" : "더 보기"}</Button>
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}
