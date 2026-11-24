const BANNED: [string, RegExp][] = [["장소(→ 실행 환경)", /(?<![저보])장소/], ["비상 정지(→ 모두 멈춤)", /비상 정지/], ["권장(→ 추천)", /권장/], ["문장 안 머지(→ merge, '머지 게이트'만 그대로)", /머지(?! 게이트)/], ["긴 줄표(—)", /—/]];
export function bannedHits(rel: string, text: string, extra: readonly [string, RegExp][] = []): string[] {
  const hits: string[] = [];
  const rules = [...BANNED, ...extra];
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(\/\/|\/\*|\*|\{\/\*)/.test(line) || /const (ESTOP_WAIT|RUN_SANDBOX_NOTES) = /.test(line) || /RegExp\(|for \(const sep of/.test(line)) return;
    const body = line.replace(/ \/\/ .*$/, "");
    if (/^\s*[가-힣]/.test(body)) { // 따옴표 없는 JSX 글 줄(예: approvals.tsx 의 접수 안내) - 줄 전체가 화면 글
      for (const [name, re] of rules) if (re.test(body)) hits.push(`${rel}:${i + 1} ${name} ${body.trim().slice(0, 60)}`);
      return;
    }
    for (const m of body.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|`(?:[^`\\]|\\.)*`|>[^<>{}]+</g)) {
      const key = m[1] !== undefined && body.slice(0, m.index).trim() === ""; // 표의 열쇠("옛 글": 새 글) - 줄 맨 앞일 때만(삼항식 ? "a" : "b" 의 앞 글은 화면 글)
      const stored = /(===|!==)\s*$/.test(body.slice(0, m.index)); // 저장된 옛 서버 글과 맞춰 보는 비교(바꾸면 옛 기록을 못 알아본다)
      if (key || stored) continue;
      for (const [name, re] of rules) if (re.test(m[0])) hits.push(`${rel}:${i + 1} ${name} ${m[0].slice(0, 60)}`);
    }
  });
  return hits;
}
