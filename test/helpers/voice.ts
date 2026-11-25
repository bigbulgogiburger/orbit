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
    for (const m of body.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|`(?:[^`\\]|\\.)*`/g)) {
      const key = m[1] !== undefined && body.slice(0, m.index).trim() === ""; // 표의 열쇠("옛 글": 새 글) - 줄 맨 앞일 때만(삼항식 ? "a" : "b" 의 앞 글은 화면 글)
      const stored = /(===|!==)\s*$/.test(body.slice(0, m.index)); // 저장된 옛 서버 글과 맞춰 보는 비교(바꾸면 옛 기록을 못 알아본다)
      if (key || stored) continue;
      for (const [name, re] of rules) if (re.test(m[0])) hits.push(`${rel}:${i + 1} ${name} ${m[0].slice(0, 60)}`);
    }
    // JSX 글 조각(ORB-436): 태그나 {식} 뒤(> · })에서 다음 태그나 {식} 앞(< · { · 줄 끝)까지. 「<p>대상 {name} 장소</p>」의 '장소'처럼
    // {식} 곁에 붙은 글도 화면 글이다. 따옴표 글은 위에서 봤으니 같은 길이의 빈칸으로 지운 뒤 찾고, 한글이나 긴 줄표가 든 조각만 본다(「} else {」 같은 코드 조각은 글이 아니다).
    // 정규식 리터럴(옛 글을 알아보는 무늬)도 지운다 - ( , = : 같은 자리 뒤의 /…/ 이고, 「/>」(스스로 닫는 태그)는 아니다. 「=>」의 > 는 태그 끝이 아니다.
    // 닫는 /(와 플래그) 바로 뒤가 . , ) ; ] 이거나 줄 끝일 때만 정규식이다 - 「경로: /var 장소</p>」의 /var … </ 는 글이다(리뷰 C 낮음).
    const blank = (q: string) => " ".repeat(q.length);
    const bare = body.replace(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, blank)
      .replace(/(?<=[(,=:[!&|?{;]\s*)\/(?![/*>\s])(?:[^/\\\n[]|\\.|\[(?:[^\]\\]|\\.)*\])+\/[a-z]*(?=[.,);\]]|$)/g, blank);
    for (const m of bare.matchAll(/(?<=(?<!=)>|\})[^<>{}]*[가-힣—][^<>{}]*(?=[<{]|$)/g)) {
      for (const [name, re] of rules) if (re.test(m[0])) hits.push(`${rel}:${i + 1} ${name} ${m[0].trim().slice(0, 60)}`);
    }
  });
  return hits;
}
