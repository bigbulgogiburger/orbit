export function ObserveAgentHelp() {
  return <details className="text-xs text-muted-foreground">
    <summary className="cursor-pointer">모니터링 에이전트가 멈추면 새 이슈는 누구에게 가나요?</summary>
    <div className="mt-1 space-y-1 text-pretty">
      <p>모니터링 에이전트가 일할 수 없으면 프로젝트 담당 바로 아래에서 새 담당을 찾아요.</p>
      <ul className="list-disc ps-4">
        <li>일할 수 있는 운영 에이전트에게 먼저 맡겨요.</li>
        <li>없으면 일할 수 있는 구현 에이전트에게 맡겨요.</li>
        <li>프로젝트 담당이 일할 수 없거나 맡을 에이전트가 없으면 담당을 비워 둬요. 이슈에서 직접 골라 주세요.</li>
      </ul>
      <p>이미 만든 이슈의 담당은 그대로예요.</p>
      <p>보고 대상은 <a href="#/org" className="underline">조직의 에이전트 설정</a>에서 바꿀 수 있어요.</p>
    </div>
  </details>;
}
