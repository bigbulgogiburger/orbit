// 검사가 막히거나 실패했을 때 다음 길(ORB-253) - 정책 없음 안내(예시·복사)와 실패한 테스트 이름·로그.
// 글과 판단은 lib/check-help.ts(순수 함수, 시험이 직접 부름). Orbit 은 저장소에 파일을 쓰지 않는다 - 사람이 만들고 커밋한다.
import { useState } from "react";
import { FileWarning } from "lucide-react";
import { ErrorState, Notice } from "@/components/common";
import { Button } from "@/components/ui/button";
import { useApi } from "@/hooks/use-api";
import { enc } from "@/lib/api";
import { CONTRACT_CHECK_EXAMPLE, CONTRACT_CHECK_STEPS, NO_POLICY_STEPS, NO_POLICY_TITLE, POLICY_EXAMPLE, failuresHead } from "@/lib/check-help";

export function NoPolicyHelp() {
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className="space-y-2 rounded-lg bg-warn-soft p-4 text-left text-sm" data-testid="no-policy-help">
      <p className="flex items-center gap-2 font-semibold">
        <FileWarning className="size-4 text-warn" aria-hidden="true" /> {NO_POLICY_TITLE}
      </p>
      <ol className="list-decimal space-y-1 pl-5 text-pretty">
        {NO_POLICY_STEPS.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <div className="flex items-center gap-2">
        <p className="font-medium">가장 작은 예시</p>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            navigator.clipboard?.writeText(POLICY_EXAMPLE).then(
              () => setCopied("복사했어요"),
              () => setCopied("복사하지 못했어요 - 직접 골라 복사해 주세요"),
            );
          }}
        >
          복사
        </Button>
        {copied && (
          <span role="status" className="text-xs text-muted-foreground">
            {copied}
          </span>
        )}
      </div>
      <pre tabIndex={0} aria-label="검사 정책 예시" className="overflow-x-auto rounded-md bg-background/70 p-3 font-mono text-xs">{POLICY_EXAMPLE}</pre>
      <ContractCheckHelp />
    </div>
  );
}

export function ContractCheckHelp() {
  const [copied, setCopied] = useState<string | null>(null);
  async function copyExample() {
    try {
      await navigator.clipboard.writeText(CONTRACT_CHECK_EXAMPLE);
      setCopied("복사했어요");
    } catch {
      setCopied("복사하지 못했어요 - 직접 골라 복사해 주세요");
    }
  }
  return (
    <details className="min-w-0 space-y-2 text-sm">
      <summary className="min-h-6 cursor-pointer font-medium">계약 검사 예시</summary>
      <ol className="list-decimal space-y-1 pl-5 text-pretty">
        {CONTRACT_CHECK_STEPS.map((line) => <li key={line}>{line}</li>)}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="xs" variant="outline" onClick={copyExample}>계약 검사 예시 복사</Button>
        {copied && <span role="status" className="text-xs text-muted-foreground">{copied}</span>}
      </div>
      <pre tabIndex={0} aria-label="계약 검사 명령 예시" className="whitespace-pre-wrap rounded-md bg-muted/60 p-3 font-mono text-xs [overflow-wrap:anywhere]">{CONTRACT_CHECK_EXAMPLE}</pre>
    </details>
  );
}

type CheckLog = { receiptId: string; result: string; failures: string[]; failureTotal: number; log: string; truncated: boolean };

/** 실패한 검사 영수증의 실패 테스트 이름과 로그(가려진 것). base = 저장소 API 주소. */
export function CheckFailures({ base, receiptId }: { base: string; receiptId: string }) {
  const q = useApi<CheckLog>(`${base}/checks/${enc(receiptId)}`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <div className="shimmer h-10 rounded-xl" aria-hidden="true" />;
  const d = q.data;
  return (
    <div className="space-y-2 rounded-lg p-4 text-sm ring-1 ring-border" data-testid="check-failures">
      <p className="font-semibold">{failuresHead(d.failures.length, d.failureTotal)}</p>
      {d.failures.length > 0 && (
        <ul className="space-y-1">
          {d.failures.map((n) => (
            <li key={n} className="flex gap-2 break-words">
              <span aria-hidden="true" className="text-bad">
                ✕
              </span>
              <span className="min-w-0 font-mono text-xs">{n}</span>
            </li>
          ))}
        </ul>
      )}
      {d.log === "" ? (
        <Notice tone="muted">이 검사의 로그 파일이 없어요.</Notice>
      ) : (
        <details>
          <summary className="min-h-6 cursor-pointer text-xs font-medium">로그 보기{d.truncated ? " (끝부분만)" : ""}</summary>
          <pre className="mt-2 max-h-80 overflow-auto rounded-xl bg-muted/60 p-3 font-mono text-xs whitespace-pre-wrap break-words">{d.log}</pre>
        </details>
      )}
    </div>
  );
}
