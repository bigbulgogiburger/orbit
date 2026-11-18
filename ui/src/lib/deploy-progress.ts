import type { Deployment } from "./types.ts";

export const DEPLOY_STEPS = [
  { key: "apply", label: "카드 적용" }, { key: "tunnel", label: "터널" },
  { key: "queue", label: "Jenkins 대기열" }, { key: "build", label: "빌드 중" },
  { key: "app", label: "앱 확인" }, { key: "done", label: "끝" },
] as const;

/** 서버에 터널 진행 이벤트가 없으므로 reserved를 터널 진행으로 추측하지 않는다. */
export function deploymentProgress(d: Pick<Deployment, "status" | "appVerification">): {
  current: string | null; moving: boolean; note: string;
} {
  switch (d.status) {
    case "queued": return { current: "queue", moving: true, note: "Jenkins 대기열에서 기다리고 있어요" };
    case "running": return { current: "build", moving: true, note: "Jenkins에서 빌드 중이에요" };
    case "succeeded": return d.appVerification === "앱 자료의 커밋 일치"
      ? { current: "done", moving: false, note: "빌드와 앱 자료의 커밋을 확인했어요" }
      : { current: "app", moving: false, note: "빌드는 끝났어요. 앱 확인 결과는 아래에서 확인해 주세요" };
    case "reserved": return { current: null, moving: false, note: "요청을 준비하고 있어요. 터널·전송의 현재 단계는 아직 모름이에요" };
    case "unknown": return { current: null, moving: false, note: "현재 단계와 배포 결과는 모름이에요. 상태를 다시 확인해 주세요" };
    default: return { current: null, moving: false, note: "진행이 멈췄어요. 아래 상태와 다음 할 일을 확인해 주세요" };
  }
}
