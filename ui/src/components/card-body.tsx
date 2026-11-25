import { Fragment } from "react";
import { IdChip, KV, Prose } from "@/components/common";
import { Markdown } from "@/components/markdown";
import { approvalBodyView, bodyHashParts, bodyRewritten, rewrittenTitle } from "@/lib/card-text";
import { localizeTimes } from "@/lib/format";
import type { Approval } from "@/lib/types";

function cardTimes(kind: string, text: string): string {
  if (kind === "skill-activate") {
    const preview = text.indexOf("── SKILL.md 미리보기 ──");
    if (preview !== -1) return localizeTimes(text.slice(0, preview)) + text.slice(preview);
  }
  // 위임 카드의 출처 뒤 자유 입력은 빈 줄 다음의 서버 안내와 구분한다.
  if (kind === "delegate-start" && text.startsWith("출처: ")) {
    const end = text.indexOf("\n\n");
    if (end !== -1) return text.slice(0, end) + localizeTimes(text.slice(end));
  }
  return localizeTimes(text);
}

/**
 * 표시 전용: 원문·payload·viewHash에는 쓰지 않는다. 알려진 값은 표로 꺼내고 나머지 본문은 Markdown으로 그린다.
 * 배포와 서버 명령의 자유 입력은 기호와 줄바꿈으로 보여 준다.
 */
export function CardBody({ a }: { a: Approval }) {
  const view = approvalBodyView(a.kind, a.body, a.payload);
  const rawTitle = rewrittenTitle(a.title);
  // 명령 틀 카드도 글자 그대로 그려요(리뷰 C2) - 인자의 역따옴표가 Markdown 코드 꾸밈으로 빠지면 사람이 승인하는 명령이 원문과 달라 보여요
  const literal = a.kind === "observe-action" || a.kind === "observe-template" || view.literal === true;
  const skill = a.kind === "skill-activate";
  const tech = (row: [string, string]) => skill && row[0] === "제안 해시";
  const previewAt = skill ? view.rest.indexOf("── SKILL.md 미리보기 ──") : -1;
  const summary = previewAt < 0 ? view.rest : view.rest.slice(0, previewAt).trimEnd();
  const hashText = (value: string) => bodyHashParts(value).map((part, i) => part.id
    ? <span key={i} title={part.text}><IdChip id={part.text} max="12ch" /></span>
    : <Fragment key={i}>{part.text}</Fragment>);
  const rows = (items: [string, string][]) => items.length > 0 && <KV rows={items.map(([key, value]) => [key, <span className="whitespace-pre-wrap break-words">{hashText(value)}</span>])} />;
  const technicalRows = rows(view.rows.filter(tech));
  const files = view.files && <div className="max-w-full space-y-2 overflow-x-auto">
    <p className="text-xs text-muted-foreground">확인값으로 파일 내용이 같은지 비교해요. SHA-256의 앞 12자만 보여요.</p>
    <table className="w-full text-left text-xs">
      <caption className="sr-only">파일 목록</caption>
      <thead><tr><th scope="col" className="min-w-24">경로</th><th scope="col" className="pr-2">크기</th><th scope="col" className="whitespace-nowrap pr-2">파일 내용 확인값</th><th scope="col" className="whitespace-nowrap">종류</th></tr></thead>
      <tbody>{view.files.map(([path, size, hash, role], i) =>
        <tr key={i} className="border-t border-border align-top [&>td]:py-1 [&>td]:pr-2">
          <td className="whitespace-pre-wrap break-words">{path}</td><td>{size}</td><td className="whitespace-nowrap font-mono">{hash}</td><td>{role}</td>
        </tr>)}</tbody>
    </table></div>;
  return <div className="max-w-[72ch] space-y-4 text-sm">
    {rows(view.rows.filter(row => !tech(row)))}
    {literal ? <Prose text={summary} /> : <Markdown text={cardTimes(a.kind, summary)} />}
    {(technicalRows || files || previewAt >= 0) && <details className="min-w-0 space-y-3 rounded-lg border p-3">
      <summary className="min-h-6 cursor-pointer text-sm font-medium">자세히</summary>
      {technicalRows}
      {files}
      {previewAt >= 0 && <Markdown text={view.rest.slice(previewAt)} />}
    </details>}
    {(rawTitle !== null || bodyRewritten(a.body, view)) && <details className="min-w-0 space-y-2 rounded-lg border p-3" data-testid="card-raw">
      <summary className="min-h-6 cursor-pointer text-sm font-medium">카드 원문 보기</summary>
      <p className="text-xs text-muted-foreground">위 글은 읽기 쉽게 바꿔 보인 것이에요. 카드의 확인값은 이 원문에 묶여 있어요.</p>
      {rawTitle !== null && <p className="break-words text-xs" data-testid="card-raw-title"><span className="text-muted-foreground">제목 원문: </span>{rawTitle}</p>}
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs">{a.body}</pre>
    </details>}
  </div>;
}
