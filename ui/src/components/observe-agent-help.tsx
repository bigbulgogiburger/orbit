export function ObserveAgentHelp() {
  return <details className="text-xs text-muted-foreground">
    <summary className="cursor-pointer">모니터링 에이전트가 멈추면 새 이슈는 누구에게 가나요?</summary>
    <p className="mt-1 text-pretty">
      이 소스의 모니터링 에이전트가 일할 수 없으면(멈춤·은퇴·멈춤 사유), 새 에러 이슈는 프로젝트 담당(lead) 바로 아래의 운영 에이전트에게 먼저 가고,
      없으면 바로 아래의 구현 에이전트에게 가요.
      둘 다 없거나 담당이 일할 수 없으면 맡은 에이전트 없이 만들어져 사람이 고르기를 기다려요. 이미 만든 이슈의 담당은 바뀌지 않아요.
      보고 대상은 <a href="#/org" className="underline">조직의 에이전트 설정</a>에서 바꿀 수 있어요.
    </p>
  </details>;
}
