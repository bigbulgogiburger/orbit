// 로그인 전 화면(세션 없음 401)과 연결 실패 화면.
import type { ReactNode } from "react";
import { Lock, Terminal } from "lucide-react";
import { OrbitLogo } from "@/components/brand";
import { Mascot } from "@/components/mascot";

function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="relative flex min-h-svh items-center justify-center overflow-hidden px-4 py-10">
      <div className="aurora" aria-hidden="true" />
      <div className="relative z-[1] w-full max-w-md">{children}</div>
    </main>
  );
}

export function LoginScreen() {
  return (
    <Shell>
      <div className="surface page-in flex flex-col items-center gap-5 px-6 py-10 text-center sm:px-10">
        <div className="flex items-center gap-2">
          <OrbitLogo size={30} />
          <span className="text-xl font-extrabold tracking-tight">Orbit</span>
        </div>
        <div className="relative flex items-end gap-1">
          <Mascot seed="login-a" mood="waiting" size={64} />
          <Mascot seed="login-b" mood="idle" size={80} />
          <Mascot seed="login-c" mood="sleeping" size={56} />
        </div>
        <div>
          <h1 className="text-xl font-bold">에이전트들이 문 앞에서 기다려요</h1>
          <p className="mt-2 text-sm text-pretty text-muted-foreground">
            터미널에서 <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[13px] text-foreground">orbit open</code> 을 실행하면 여기로 들어와요. 한 번 쓰는 링크이고 10분 동안만 열려요.
          </p>
        </div>
        <div className="flex w-full items-center gap-2 rounded-2xl bg-[#1e1b33] px-4 py-3 text-left font-mono text-sm text-[#e9e6ff] dark:bg-black/40">
          <Terminal className="size-4 shrink-0 text-[#a99bff]" aria-hidden="true" />
          <span className="text-[#a99bff]">$</span>
          <span>npx orbit open</span>
        </div>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock className="size-3" aria-hidden="true" /> 이 화면은 내 PC(127.0.0.1)에서만 열려요
        </p>
      </div>
    </Shell>
  );
}

export function OfflineScreen({ message }: { message: string }) {
  return (
    <Shell>
      <div className="surface flex flex-col items-center gap-4 px-6 py-10 text-center">
        <Mascot seed="offline" mood="error" size={72} />
        <h1 className="text-lg font-bold">Orbit 에 연결하지 못했어요</h1>
        <p className="text-sm text-muted-foreground">{message}</p>
        <p className="text-xs text-muted-foreground">
          데몬이 떠 있는지 터미널에서 <code className="font-mono">orbit status</code> 로 확인해 보세요.
        </p>
      </div>
    </Shell>
  );
}
