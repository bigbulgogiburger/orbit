// 사람·기록 - 결정은 사람이 한다. 전체 owner 는 어디서나, 그 밖에는 프로젝트 구성원(owner·approver)만 답할 수 있다.
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Actor, CodeHint, EmptyState, ErrorState, IdChip, ListGroup, ListRow, Notice, PageHeader, PageSkeleton, Section, Tone, When, Why } from "@/components/common";
import { PersonAvatar } from "@/components/mascot";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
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
const auditKind = (action: string): string => auditActionText(action.split(".")[0]! + ".");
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
  const audit = useApi<{ entries: AuditEntry[] }>("/api/audit?limit=80");
  const name = (e: AuditEntry): string | null => {
    const work = dir.work.find((w) => w.id === e.subject);
    return auditSubjectName(
      dir.agentOf(e.subject)?.name ?? dir.projectOf(e.subject)?.name ?? (work ? collapseWorkTitle(work.title) : people.data?.people.find((p) => p.id === e.subject)?.name),
      e.detail,
    );
  };
  const [kind, setKind] = useState(() => savedAuditView?.kind ?? "");
  const [auditLimit, setAuditLimit] = useState(() => savedAuditView?.limit ?? AUDIT_PAGE);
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
  const kinds = [...new Set(audit.data.entries.map((entry) => auditKind(entry.action)))].sort((a, b) => a.localeCompare(b, "ko"));
  const entries = kind === "" ? audit.data.entries : audit.data.entries.filter((entry) => auditKind(entry.action) === kind);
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
        <Section title="감사 기록" description="최근 80건" action={audit.data.entries.length > 0 && (
          <NativeSelect aria-label="감사 기록 종류" value={kind} onChange={(event) => { setKind(event.target.value); setAuditLimit(AUDIT_PAGE); }}>
            <NativeSelectOption value="">모든 종류</NativeSelectOption>
            {[...new Set([...kinds, ...(kind === "" ? [] : [kind])])].map((label) => <NativeSelectOption key={label} value={label}>{label}</NativeSelectOption>)}
          </NativeSelect>
        )}>
          {audit.data.entries.length === 0 ? (
            <EmptyState compact title="아직 감사 기록이 없어요" hint="사람과 에이전트가 한 일이 여기에 남아요." />
          ) : entries.length === 0 ? (
            <EmptyState onClearFilters={() => { setKind(""); setAuditLimit(AUDIT_PAGE); }} compact />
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
          {entries.length > auditLimit && (
            <div className="flex justify-center pt-2">
              <Button size="sm" variant="outline" onClick={() => setAuditLimit(auditLimit + AUDIT_PAGE)}>더 보기</Button>
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}
