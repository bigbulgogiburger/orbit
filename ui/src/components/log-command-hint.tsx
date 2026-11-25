// 모니터링 소스 추가 창의 로그 읽기 칸 아래 - 서버에서 실제로 돌 명령과 서비스 이름 찾는 법(#340).
import { logCommandSample, SERVICE_LIST_COMMAND } from "@/lib/observe";

export function LogCommandHint({ log, target, lines }: { log: string; target: string; lines: string }) {
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>서버에서 이렇게 돌아요</p>
      <p className="break-all font-mono">{logCommandSample(log, target, lines)}</p>
      {log === "journalctl" && (
        <>
          <p>이름을 모르면 서버에서 <span className="font-mono">{SERVICE_LIST_COMMAND}</span> 로 찾아요.</p>
          <p>소스 하나에 서비스 하나예요. 서비스가 여럿이면 소스를 여러 개 추가해 주세요.</p>
        </>
      )}
    </div>
  );
}
