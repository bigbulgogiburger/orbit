// 출처별 근거(ORB-5) — 범위 하나를 두고 누가 무엇을 말했는지: 호스트 보고 · 이 PC 직접 검사 · AI 제안 · 사람 결정.
// 읽기만 하는 판이다 — 승인 효력은 적용된 결정 카드 답만이고, 호스트 "성공"·AI "지적 없음"은 승인이 아니다.
// 바깥 글(PR 제목·검사 이름)은 자료라서 글자로만 그린다.
import { Bot, ExternalLink, FlaskConical, Globe, ShieldAlert, ShieldQuestion, UserCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Section, StateBadge, Tone, When } from "@/components/common";
import { ANSWER } from "@/lib/labels";
import { short } from "@/lib/format";
import type { ToneName } from "@/lib/labels";

export type HostChangeLink = {
  id: string;
  display: string;
  url: string | null;
  title: string;
  state: "open" | "closed" | "merged" | "unknown";
  status: "ok" | "unavailable" | "failed";
  message: string;
  fetchedAt: string;
  current: boolean;
  headNow: string | null;
};
export type Provenance = {
  available: boolean;
  reason?: string;
  head?: string;
  base?: string;
  tree?: string;
  host: { changes: HostChangeLink[]; evidence: { changeId: string; display: string; name: string; tool: string; result: "passed" | "failed" | "not-run" | "unknown"; resultText: string; at: string; unproven: string[] }[] };
  external: HostChangeLink | null;
  self: { state: string; label: string; receiptId: string | null; reasons: string[]; counts: string | null } | null;
  ai: { state: string; label: string; reviewId: string | null; total: number; requiredOpen: number; reason: string | null } | null;
  human: { applied: { version: number; answer: string | null; answeredBy: string | null } | null; pendingAnswers: number; latestState: string | null } | null;
  cardReason: string | null;
  unproven: string[];
  missing: string[];
};

/** 이 범위가 사람이 받은 바깥 변경의 코드인가 — 서버가 검사 문과 같은 규칙으로 고른 것(화면은 다시 판정하지 않는다). 검사 때 서버가 또 본다. */
export const externalOf = (p: Provenance | undefined): HostChangeLink | null => p?.external ?? null;

export const CHANGE_STATE: Record<HostChangeLink["state"], { text: string; tone: ToneName }> = {
  open: { text: "열림", tone: "info" },
  closed: { text: "닫힘", tone: "muted" },
  merged: { text: "머지됨", tone: "ok" },
  unknown: { text: "상태 모름", tone: "muted" },
};
const RESULT: Record<string, { sym: string; tone: ToneName }> = { passed: { sym: "✓", tone: "ok" }, failed: { sym: "✕", tone: "bad" }, "not-run": { sym: "-", tone: "muted" }, unknown: { sym: "?", tone: "warn" } };
export const isWebUrl = (u: string | null): u is string => typeof u === "string" && /^https?:\/\//i.test(u);

function Column({ icon, title, note, children }: { icon: ReactNode; title: string; note: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-2xl p-4 ring-1 ring-border">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {icon} <span className="font-medium text-foreground">{title}</span>
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">{children}</div>
      <p className="text-[11px] text-pretty text-muted-foreground">{note}</p>
    </div>
  );
}

export function ProvenancePanel({ p }: { p: Provenance | undefined }) {
  if (p === undefined) return null;
  if (!p.available)
    return (
      <Section title="출처별 근거" description="누가 무엇을 말했는지 나눠 봐요">
        <p className="text-sm text-pretty text-muted-foreground">{p.reason ?? "범위를 읽지 못했어요"}</p>
      </Section>
    );
  return (
    <Section title="출처별 근거" description="누가 무엇을 말했는지 나눠 봐요 - 읽기만 하는 판이에요. 효력은 적용된 결정 카드 답뿐이에요." id="provenance">
      <div className="space-y-4">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <Column icon={<Globe className="size-3.5" aria-hidden="true" />} title="호스트 보고" note="GitHub·GitLab 이 알려 준 것 - Orbit 이 확인하지 못해 혼자서는 통과가 아니에요.">
            {p.host.changes.length === 0 ? (
              <span className="text-sm text-muted-foreground">없음</span>
            ) : (
              <>
                {p.host.changes.map((c) => (
                  <div key={c.id} className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
                    <code className="max-w-full truncate rounded bg-secondary px-1.5 py-0.5 font-mono text-[12px]" title={c.display}>{c.display}</code>
                    <Tone tone={CHANGE_STATE[c.state].tone}>{CHANGE_STATE[c.state].text}</Tone>
                    {!c.current && <Tone tone="warn">옛 head</Tone>}
                    {c.status !== "ok" && <Tone tone="bad">못 읽음</Tone>}
                    {isWebUrl(c.url) && (
                      <a href={c.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-0.5 text-xs text-primary hover:underline">
                        <ExternalLink className="size-3" aria-hidden="true" /> 보기
                      </a>
                    )}
                    <span className="w-full min-w-0 truncate text-xs text-muted-foreground" title={c.title}>
                      {c.title}
                    </span>
                  </div>
                ))}
                {p.host.evidence.length === 0 ? (
                  <span className="text-xs text-muted-foreground">호스트 검사 보고 없음</span>
                ) : (
                  <ul className="space-y-1" aria-label="호스트 검사 보고">
                    {p.host.evidence.map((e) => (
                      <li key={`${e.changeId}-${e.tool}-${e.name}`} className="flex min-w-0 items-center gap-1.5 text-xs">
                        <Tone tone={RESULT[e.result]?.tone ?? "muted"} title={`${e.tool} · ${e.resultText}`}>
                          <span aria-hidden="true">{RESULT[e.result]?.sym ?? "?"}</span> {e.resultText}
                        </Tone>
                        <span className="min-w-0 truncate" title={e.name}>
                          {e.name}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </Column>
          <Column icon={<FlaskConical className="size-3.5" aria-hidden="true" />} title="이 PC 직접 검사" note="Orbit 이 이 tree 를 직접 돌린 검사 기록 - 계약 판정을 거친 것만 통과예요.">
            {p.self === null ? <span className="text-sm text-muted-foreground">볼 수 없음</span> : <StateBadge k={p.self.state} />}
            {p.self?.counts && <p className="tnum text-xs">{p.self.counts}</p>}
            {p.self && p.self.reasons.length > 0 && <p className="text-xs text-pretty text-muted-foreground">{p.self.reasons.join(", ")}</p>}
          </Column>
          <Column icon={<Bot className="size-3.5" aria-hidden="true" />} title="AI 제안" note={p.ai?.state === "NO_FINDINGS" ? "로컬 AI 리뷰 - 저장소·토큰 없이 diff 만 읽어요. '지적 없음'도 승인이 아니에요." : "로컬 AI 리뷰 - 저장소·토큰 없이 diff 만 읽어요."}>
            {p.ai === null ? <span className="text-sm text-muted-foreground">볼 수 없음</span> : <StateBadge k={p.ai.state} />}
            {p.ai && p.ai.total > 0 && (
              <p className="tnum text-xs">
                지적 {p.ai.total}개 (필수 {p.ai.requiredOpen}개 열림)
              </p>
            )}
            {p.ai?.reason && <p className="text-xs text-pretty text-muted-foreground">{p.ai.reason}</p>}
          </Column>
          <Column icon={<UserCheck className="size-3.5" aria-hidden="true" />} title="사람 결정" note="결정 카드의 적용된 답만 효력이 있어요(접수만으로는 아니에요).">
            {p.human === null ? (
              <span className="text-sm text-muted-foreground">볼 수 없음</span>
            ) : p.human.applied === null ? (
              <Tone tone="warn">
                <span aria-hidden="true">-</span> 적용된 결정 없음
              </Tone>
            ) : (
              <Tone tone={p.human.applied.answer === "approve" ? "ok" : p.human.applied.answer === "reject" ? "bad" : "muted"}>
                <span aria-hidden="true">✓</span> v{p.human.applied.version} {ANSWER[p.human.applied.answer ?? ""] ?? p.human.applied.answer} 적용됨
              </Tone>
            )}
            {p.human?.applied?.answeredBy && <p className="text-xs text-muted-foreground">답한 사람: {p.human.applied.answeredBy}</p>}
            {p.human !== null && p.human.pendingAnswers > 0 && <p className="text-xs text-warn">적용 전 답 {p.human.pendingAnswers}개(효력 없음)</p>}
          </Column>
        </div>

        {p.unproven.length > 0 && (
          <div>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <ShieldQuestion className="size-4 text-warn" aria-hidden="true" /> 미입증 주장
            </h3>
            <ul className="space-y-1.5">
              {p.unproven.map((x) => (
                <li key={x} className="flex gap-2 rounded-xl bg-warn-soft px-3 py-2 text-sm text-pretty">
                  <span aria-hidden="true" className="text-warn">
                    ?
                  </span>
                  <span className="min-w-0 break-words">{x}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <ShieldAlert className="size-4 text-warn" aria-hidden="true" /> 빠졌을 수 있는 것
          </h3>
          {p.missing.length === 0 ? (
            <p className="text-sm text-muted-foreground">알려진 것 없음</p>
          ) : (
            <ul className="space-y-1.5">
              {p.missing.map((x) => (
                <li key={x} className="flex gap-2 rounded-xl bg-muted/60 px-3 py-2 text-sm text-pretty">
                  <span aria-hidden="true" className="text-muted-foreground">
                    ◇
                  </span>
                  <span className="min-w-0 break-words">{x}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {p.head && (
          <p className="text-xs text-muted-foreground">
            head <span className="font-mono">{short(p.head, 12)}</span>
            {p.base && (
              <>
                {" "}
                · base <span className="font-mono">{short(p.base, 12)}</span>
              </>
            )}
            {p.host.changes[0] && <When iso={p.host.changes[0].fetchedAt} prefix=" · 호스트 읽은 때 " className="text-xs" />}
          </p>
        )}
      </div>
    </Section>
  );
}

/** 바깥 head 검사 확인 창의 글 — 사람이 그 코드를 이 PC 에서 돌려도 된다고 정하는 자리(확인 창 설명 칸 안이라 글 요소만 쓴다). */
export function externalConfirmText(c: HostChangeLink, head: string | undefined): ReactNode {
  return (
    <>
      <span className="block rounded-xl bg-bad-soft px-3 py-2 font-semibold text-bad">
        바깥 변경 {c.display} 의 코드예요 - 다른 사람이 쓴 코드를 내 PC 권한으로 실행해요.
      </span>
      <span className="mt-2 block text-pretty">
        제목: <span className="break-words">{c.title}</span>
        <br />
        믿고 돌릴 head: <code className="font-mono text-xs">{head === undefined ? "(모름)" : head.slice(0, 12)}</code> - 이 커밋만 믿어요. 그사이 branch 가 움직이면 다시 물어요.
        <br />
        내용을 직접 읽어 보고 믿을 수 있을 때만 실행하세요. 이 확인은 감사 기록(누가·어느 head)에 남아요. 자동 검사(하트비트)는 바깥 코드를 돌리지 않아요.
      </span>
    </>
  );
}
