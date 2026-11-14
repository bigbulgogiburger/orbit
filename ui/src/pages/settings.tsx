// 사람·기록 — 결정은 사람이 한다. 전체 owner 는 어디서나, 그 밖에는 프로젝트 구성원(owner·approver)만 답할 수 있다.
import { useEffect, useRef } from "react";
import { ArrowUpRight, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Actor, EmptyState, ErrorState, IdChip, PageHeader, PageSkeleton, Section, Tone, When } from "@/components/common";
import { PersonAvatar } from "@/components/mascot";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { auditActionText, auditSubjectName } from "@/lib/audit-text";
import { PERSON_ROLE } from "@/lib/labels";
import { openCreate, sessionStore, useStore } from "@/lib/store";
import type { AuditEntry, Person } from "@/lib/types";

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

/** 「열기」로 다른 화면에 갔다가 뒤로 오면 같은 자리로(ORB-269) — 해시 길 이동은 같은 페이지라 모듈 안 값으로 충분(새로 고침하면 맨 위). */
let savedScroll: number | null = null;
function rememberScroll(): void {
  savedScroll = Math.round(window.scrollY);
}
function takeScroll(): number | null {
  const y = savedScroll;
  savedScroll = null;
  return y;
}

export function SettingsPage() {
  const session = useStore(sessionStore);
  const dir = useDir();
  const people = useApi<{ people: Person[] }>("/api/people");
  const audit = useApi<{ entries: AuditEntry[] }>("/api/audit?limit=80");
  const name = (e: AuditEntry): string | null =>
    auditSubjectName(
      dir.agentOf(e.subject)?.name ?? dir.projectOf(e.subject)?.name ?? dir.work.find((w) => w.id === e.subject)?.title ?? people.data?.people.find((p) => p.id === e.subject)?.name,
      e.detail,
    );
  const restored = useRef(false);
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
  if (!people.data || !audit.data || !session) return <PageSkeleton />;
  const owner = session.person.role === "owner";
  return (
    <div className="space-y-6">
      <PageHeader
        title="사람·기록"
        description="결정은 사람이 해요. 전체 owner 는 어디서나, 그 밖에는 프로젝트 구성원(owner·approver)만 답할 수 있어요."
        actions={
          owner ? (
            <Button size="sm" className="rounded-full" onClick={() => openCreate("person")}>
              <UserPlus /> 사람 더하기
            </Button>
          ) : undefined
        }
      />
      <div className="grid items-start gap-6 lg:grid-cols-[380px_minmax(0,1fr)]">
        <Section title="사람" bodyClassName="px-2 pb-3">
          <ul className="space-y-1">
            {people.data.people.map((p) => (
              <li key={p.id} className="flex items-center gap-3 rounded-xl px-3 py-2">
                <PersonAvatar name={p.name} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <b className="truncate text-sm" title={p.name}>{p.name}</b>
                    {p.id === session.person.id && <Tone tone="brand">나</Tone>}
                  </div>
                  <p className="truncate text-xs text-muted-foreground" title={PERSON_ROLE[p.role] ?? p.role}>{PERSON_ROLE[p.role] ?? p.role}</p>
                </div>
                <When iso={p.createdAt} className="text-xs" />
              </li>
            ))}
          </ul>
          {owner && <p className="mt-3 px-3 text-xs text-pretty text-muted-foreground">더한 사람은 이 PC 터미널에서 'npx orbit open --as 이름' 으로 로그인 링크를 받아요.</p>}
        </Section>
        <Section title="감사 기록" description="최근 80건" bodyClassName="px-2 pb-2">
          {audit.data.entries.length === 0 ? (
            <EmptyState compact title="없어요" />
          ) : (
            <ul className="divide-y divide-border/50">
              {audit.data.entries.map((e) => (
                <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
                  <Actor actor={e.actor} size={20} className="text-sm font-medium" />
                  <div className="col-span-2 row-start-2 flex min-w-0 flex-wrap items-center gap-2 sm:col-span-1 sm:row-start-1 sm:col-start-2">
                    <span className="text-sm">{auditActionText(e.action)}</span>
                    {name(e) && <span className="min-w-0 truncate text-sm font-medium" title={name(e)!}>{name(e)}</span>}
                    <IdChip id={e.subject} max="11rem" />
                    <code className="font-mono text-[11px] text-muted-foreground" title="동작 코드 — 문의할 때 알려 주세요">{e.action}</code>
                    {subjectHref(e.subject) && (
                      <a
                        onClick={rememberScroll}
                        href={subjectHref(e.subject)!}
                        className="inline-flex size-6 items-center justify-center rounded-full text-primary hover:bg-secondary"
                        aria-label={`${e.subject} 열기`}
                        title="열기"
                      >
                        <ArrowUpRight className="size-3.5" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                  <When iso={e.at} className="text-xs sm:col-start-3" />
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}
