import { useId } from "react";
import { Plus } from "lucide-react";
import { serverChoices } from "@/lib/server-wizard";
import { enc } from "@/lib/api";
import type { Source } from "@/pages/observe";

export function ServerPick({ sources, projectId, selected, onSelect }: {
  sources: readonly Source[]; projectId: string; selected: string; onSelect: (id: string) => void;
}) {
  const group = useId();
  const choices = serverChoices(sources, projectId);
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-2 text-sm font-medium">서버 고르기</legend>
      {choices.map(({ source, why }, index) => {
        const reason = group + "-" + index;
        const target = source.connection.target;
        const user = target?.user ? `${target.user}@` : "";
        const port = target?.port ? ` · ${target.port}` : "";
        const address = target?.alias ?? (target?.host && `${user}${target.host}${port}`);
        return <label key={source.id}
          className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-lg border bg-card p-3 has-checked:border-primary has-checked:ring-1 has-checked:ring-inset has-checked:ring-primary sm:grid-cols-[1rem_minmax(0,1fr)_auto]">
          <input type="radio" name={group} disabled={why !== null} checked={selected === source.id}
            aria-describedby={why ? reason : undefined} onChange={() => onSelect(source.id)} className="accent-primary" />
          <span className="min-w-0 text-sm font-medium break-words">{source.name}
            {address && <span className="block font-mono text-xs font-normal text-muted-foreground break-all">{address}</span>}
          </span>
          {why ? <span id={reason} className="col-start-2 text-xs text-muted-foreground sm:col-start-3">{why}</span>
            : <span className="col-start-2 text-xs text-ok sm:col-start-3">✓ 확인한 서버</span>}
        </label>;
      })}
      <a href={`#/observe/new?step=1${projectId ? "&project=" + enc(projectId) : ""}`}
        className="flex min-w-0 items-center gap-3 rounded-lg border bg-card p-3 text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
        <Plus aria-hidden className="size-4 shrink-0" />
        <span>{choices.length ? "새 서버 붙이기" : "모니터링에서 서버 먼저 붙이기"}
          <span className="block text-xs text-muted-foreground">주소와 로그인 정보를 다시 쓰지 않아도 돼요.</span>
        </span>
      </a>
    </fieldset>
  );
}
