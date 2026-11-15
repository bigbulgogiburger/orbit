// 로그인 전 화면(세션 없음 401) · 이미 쓴 로그인 링크 화면(ORB-258) · 연결 실패 화면.
import type { ReactNode } from "react";
import { Lock, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OrbitLogo } from "@/components/brand";
import { Mascot } from "@/components/mascot";
import { GLOBAL_NOTE, LOGIN_BODY, LOGIN_TITLE, OPEN_CMD, SESSION_ENDED_NOTE, SIGNED_IN_NOTE, USED_LINK_BODY, USED_LINK_TITLE } from "@/lib/login-text";

function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="relative flex min-h-svh items-center justify-center overflow-hidden px-4 py-10">
      <div className="aurora" aria-hidden="true" />
      <div className="relative z-[1] w-full max-w-md">{children}</div>
    </main>
  );
}

/** 터미널 명령 상자 — 화면의 명령 표기는 이것 하나(OPEN_CMD), 전역 설치는 아래 한 줄. */
function OpenCommand() {
  return (
    <div className="w-full space-y-1.5">
      <div className="flex w-full items-center gap-2 rounded-2xl bg-[#1e1b33] px-4 py-3 text-left font-mono text-sm text-[#e9e6ff] dark:bg-black/40">
        <Terminal className="size-4 shrink-0 text-[#a99bff]" aria-hidden="true" />
        <span className="text-[#a99bff]">$</span>
        <span>{OPEN_CMD}</span>
      </div>
      <p className="text-xs text-muted-foreground">{GLOBAL_NOTE}</p>
    </div>
  );
}

function LocalOnly() {
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Lock className="size-3" aria-hidden="true" /> 이 화면은 내 PC(127.0.0.1)에서만 열려요
    </p>
  );
}

export function LoginScreen({ ended = false }: { ended?: boolean }) {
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
          <h1 className="text-xl font-bold">{LOGIN_TITLE}</h1>
          <p className="mt-2 text-sm text-pretty text-muted-foreground">{LOGIN_BODY}</p>
        </div>
        {ended && (
          <p role="status" className="rounded-xl bg-warn-soft px-3.5 py-2.5 text-sm text-pretty">
            <span aria-hidden="true">▲</span> {SESSION_ENDED_NOTE}
          </p>
        )}
        <OpenCommand />
        <LocalOnly />
      </div>
    </Shell>
  );
}

/**
 * 이미 쓴(또는 틀린·지난) 로그인 링크 — 서버가 401 로 이 앱을 돌려주면 로그인 안내와 같은 모양으로(ORB-258).
 * 다시 로그인시키지는 않는다. 이 브라우저에 세션이 있으면 홈으로 가는 길만 하나 더.
 */
export function UsedLinkScreen({ signedIn }: { signedIn: boolean }) {
  return (
    <Shell>
      <div className="surface page-in flex flex-col items-center gap-5 px-6 py-10 text-center sm:px-10">
        <div className="flex items-center gap-2">
          <OrbitLogo size={30} />
          <span className="text-xl font-extrabold tracking-tight">Orbit</span>
        </div>
        <Mascot seed="login-used" mood="waiting" size={72} />
        <div>
          <h1 className="text-xl font-bold">{USED_LINK_TITLE}</h1>
          <p className="mt-2 text-sm text-pretty text-muted-foreground">{USED_LINK_BODY}</p>
        </div>
        <OpenCommand />
        {signedIn && (
          <div className="flex w-full flex-col items-center gap-2 rounded-2xl bg-muted/60 px-4 py-3">
            <p className="text-sm text-pretty">{SIGNED_IN_NOTE}</p>
            <Button asChild className="rounded-full">
              <a href="/">홈으로</a>
            </Button>
          </div>
        )}
        <LocalOnly />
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
