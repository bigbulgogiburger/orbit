// 바깥 변경(PR·MR, ORB-5) - 트래커 줄 안에서 사람이 고른 PR·MR 을 받아 이 PC 의 git 범위에 묶고, 호스트 보고를 읽기만 해서 보인다.
// 받기·다시 읽기는 알림·검사·리뷰·카드를 시작하지 않고 git 으로 받아 오지도 않는다 - head 가 이 PC 에 없으면 칠 명령을 글자로만 보인다.
// PR 제목·검사 이름은 자료라서 글자로만 그린다. 그 저장소의 것만 받는다(다른 저장소 주소는 서버가 거절).
import { useState } from "react";
import { ArrowRight, GitPullRequestArrow, RefreshCw, Trash2 } from "lucide-react";
import { ActionButton, ErrorState, IdChip, ListGroup, ListSkeleton, Notice, Tone, When, Why } from "@/components/common";
import { CHANGE_STATE, isWebUrl } from "@/components/provenance";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useApi } from "@/hooks/use-api";
import { usePermit } from "@/hooks/use-permit";
import { del, enc, post } from "@/lib/api";
import { rangeUrl } from "@/lib/decision";
import { short } from "@/lib/format";

type Evidence = { result: "passed" | "failed" | "not-run" | "unknown"; scope: string[]; adapter?: { host: string; tool: string } | null };
export type HostChange = {
  id: string;
  projectId: string;
  trackerId: string;
  kind: "github" | "gitlab";
  number: number;
  display: string;
  url: string | null;
  title: string;
  author: string | null;
  state: "open" | "closed" | "merged" | "unknown";
  crossRepo: boolean | null;
  head: string | null;
  baseRef: string | null;
  bound: { repoRoot: string; repoName: string; base: string; headTree: string; baseFrom: "host" | "local" } | null;
  unbound: string | null;
  fetchHint: string | null;
  evidence: Evidence[];
  notes: string[];
  headMoved: boolean;
  status: "ok" | "unavailable" | "failed";
  message: string;
  fetchedAt: string;
};

const RESULT_TEXT: Record<string, string> = { passed: "성공", failed: "실패", "not-run": "안 돎", unknown: "모름" };

function counts(xs: Evidence[]): string {
  if (xs.length === 0) return "호스트 검사 보고 없음";
  const n = (r: string) => xs.filter((x) => x.result === r).length;
  return ["passed", "failed", "unknown", "not-run"]
    .filter((r) => n(r) > 0)
    .map((r) => `${RESULT_TEXT[r]} ${n(r)}`)
    .join(" · ");
}

function ChangeRow({ c, why, onChange }: { c: HostChange; why: string | null; onChange: () => void }) {
  const st = CHANGE_STATE[c.state];
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-3 py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <code className="max-w-full truncate rounded bg-secondary px-1.5 py-0.5 font-mono text-xs" title={c.display}>{c.display}</code>
        <Tone tone={st.tone}>{st.text}</Tone>
        {c.crossRepo === true && <Tone tone="warn">다른 저장소(fork)</Tone>}
        {c.headMoved && <Tone tone="warn">head 바뀜</Tone>}
        {c.status !== "ok" && <Tone tone="bad">못 읽음</Tone>}
        <span className="min-w-0 flex-1 truncate text-sm" title={c.title}>
          {c.title}
        </span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>{counts(c.evidence)}</span>
        {c.head && (
          <span>
            head <span className="font-mono">{short(c.head, 12)}</span>
          </span>
        )}
        <When iso={c.fetchedAt} prefix="읽은 때 " className="text-xs" />
        {isWebUrl(c.url) && (
          <a href={c.url} target="_blank" rel="noreferrer noopener" className="text-primary hover:underline">
            호스트에서 보기
          </a>
        )}
      </div>
      {c.status !== "ok" && <p className="text-xs break-words text-pretty text-bad">{c.message}</p>}
      {c.bound === null ? (
        <p className="text-xs break-words text-pretty text-warn">
          이 PC 에 안 묶임 - {c.unbound ?? "모름"}
          {c.fetchHint && (
            <>
              {" "}
              직접 받으려면(Orbit 은 받아 오지 않아요): <code className="rounded bg-secondary px-1 font-mono text-xs text-foreground">{c.fetchHint}</code>
            </>
          )}
        </p>
      ) : (
        <>
          <a
            href={rangeUrl(`#/projects/${enc(c.projectId)}/repos/${enc(c.bound.repoRoot)}`, { head: c.head ?? undefined, base: c.bound.base })}
            className="inline-flex w-fit items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            {c.bound.repoName} 범위 {short(c.bound.base, 7)}..{short(c.head ?? "", 7)} 의 출처별 근거 <ArrowRight className="size-3" aria-hidden="true" />
          </a>
          {c.bound.baseFrom === "local" && (
            <p className="text-xs break-words text-pretty text-warn">base 는 호스트가 알려 주지 않아 이 PC 의 branch 로 구했어요 - 그 branch 가 오래됐으면 호스트의 범위와 달라요</p>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <IdChip id={c.id} />
        <span className="ml-auto flex gap-1.5">
          <ActionButton size="xs" variant="ghost" className="rounded-md" disabled={why !== null} onAct={() => post<HostChange>(`/api/host-changes/${enc(c.id)}/refresh`, {})} ok={(r) => (r.status === "ok" ? "다시 읽었어요" : { text: `못 읽었어요: ${r.message}`, tone: "warn" })} after={onChange}>
            <RefreshCw /> 다시 읽기
          </ActionButton>
          <ActionButton
            size="xs"
            variant="ghost"
            className="rounded-md text-bad hover:text-bad"
            disabled={why !== null}
            onAct={() => del(`/api/host-changes/${enc(c.id)}`)}
            confirmTitle="이 바깥 변경을 지울까요?"
            confirm={`${c.display} 의 기록을 이 PC 에서 지워요(호스트는 그대로). 지우면 Orbit 은 그 head 를 바깥 코드로 알아보지 못해요.`}
            confirmLabel="지우기"
            danger
            ok="지웠어요"
            after={onChange}
          >
            <Trash2 /> 지우기
          </ActionButton>
        </span>
      </div>
    </div>
  );
}

/** 트래커 하나의 바깥 변경 - 받기 칸 + 받은 목록. */
export function HostChanges({ trackerId, kind, projectId, onChange }: { trackerId: string; kind: "github" | "gitlab"; projectId: string; onChange: () => void }) {
  const q = useApi<{ changes: HostChange[] }>(`/api/trackers/${enc(trackerId)}/changes`);
  // 받기·다시 읽기·지우기는 서버가 그 프로젝트의 결정 권한(mustApprove)으로 거절한다 - 화면도 같은 판정으로 미리 끄고 이유를 상자 안에 한 줄(ORB-318 J-28, #307)
  const why = usePermit().why("decide", projectId);
  const [ref, setRef] = useState("");
  const what = kind === "github" ? "PR" : "MR";
  const reload = () => {
    q.reload();
    onChange();
  };
  const xs = q.data?.changes ?? [];
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-muted/40 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 text-xs font-medium">
          <GitPullRequestArrow className="size-3.5" aria-hidden="true" /> 바깥 변경({what})
        </span>
        <span className="text-xs text-muted-foreground">{xs.length > 0 ? `${xs.length}개` : q.error ? "확인 못 함" : q.data ? "아직 없음" : "읽는 중"}</span>
        <form
          className="ml-auto flex min-w-0 flex-1 basis-60 items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
          }}
        >
          <label htmlFor={`hc-ref-${trackerId}`} className="sr-only">
            {what} 번호나 주소
          </label>
          <Input id={`hc-ref-${trackerId}`} value={ref} disabled={why !== null} onChange={(e) => setRef(e.target.value)} placeholder={kind === "github" ? "번호(#7) 또는 PR 주소" : "번호(!3) 또는 MR 주소"} className="h-8 font-mono text-xs placeholder:font-sans" />
          <ActionButton
            size="sm"
            variant="secondary"
            className="shrink-0 rounded-md"
            disabled={why !== null || ref.trim() === ""}
            disabledReason={why !== null ? null : `${what} 번호나 주소를 넣어 주세요`}
            freeze={() => ref.trim()}
            onAct={(r: string) => post<HostChange>(`/api/trackers/${enc(trackerId)}/changes`, { ref: r })}
            ok={(r) => (r.bound !== null ? `받았어요 - ${r.display} 를 이 PC 범위에 묶었어요` : `받았어요 - ${r.display}(이 PC 에는 아직 안 묶임)`)}
            after={() => {
              setRef("");
              reload();
            }}
          >
            받기
          </ActionButton>
        </form>
      </div>
      <Why why={why} className="text-right" />
      <p className="text-xs text-pretty text-muted-foreground">
        이 트래커 저장소의 {what} 만 받아요. 호스트에 읽기만 묻고 알림·검사·리뷰는 시작하지 않아요. 호스트 검사 보고는 근거일 뿐 승인이 아니에요.
      </p>
      {q.error ? q.data ? (
        <Notice tone="warn" action={<Button size="sm" variant="outline" onClick={q.reload}>다시 읽기</Button>}>
          바깥 변경을 다시 읽지 못했어요.
        </Notice>
      ) : <ErrorState error={q.error} onRetry={q.reload} /> : !q.data && <ListSkeleton rows={3} />}
      {xs.length > 0 && (
        <ListGroup>
          {xs.map((c) => (
            <ChangeRow key={c.id} c={c} why={why} onChange={reload} />
          ))}
        </ListGroup>
      )}
    </div>
  );
}
