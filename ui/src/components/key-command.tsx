import { useState } from "react";
import { Button } from "@/components/ui/button";

/** 키 파일 권한 거절(#466) - 이 PC 에서 칠 명령과 복사. */
export function KeyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState("");
  return <div className="basis-full space-y-1" data-testid="key-permission-command">
    <p className="rounded-md border bg-muted px-2 py-1.5 font-mono text-xs [overflow-wrap:anywhere]">{command}</p>
    <div className="flex items-center gap-2">
      <Button type="button" size="sm" variant="outline" onClick={() => {
        void navigator.clipboard?.writeText(command).then(() => setCopied("복사했어요"), () => setCopied("복사하지 못했어요 - 직접 골라 복사해 주세요"));
      }}>명령 복사</Button>
      {copied && <span role="status" className="text-xs text-muted-foreground">{copied}</span>}
    </div>
  </div>;
}
