import { cn } from "cn";
import { inlineParts, parseMarkdown, type MarkdownBlock } from "@/lib/markdown";

/** 굵게·인라인 코드만 해석한 글 — 모든 글자는 React 가 이스케이프한다(ORB-263·ORB-325 11). */
function inline(text: string) {
  const parts = inlineParts(text);
  if (parts.length === 1 && !parts[0]!.bold && !parts[0]!.code) return text; // 꾸밈이 없으면 글 그대로
  return parts.map((p, i) =>
    p.code ? <code key={i} className={cn("rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]", p.bold && "font-semibold")}>{p.text}</code> : p.bold ? <strong key={i} className="font-semibold">{p.text}</strong> : <span key={i}>{p.text}</span>,
  );
}

function Blocks({ blocks }: { blocks: MarkdownBlock[] }) {
  return blocks.map((b, i) => {
    if (b.kind === "frontmatter")
      return (
        <details key={i} className="rounded-xl bg-muted/50 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">머리말</summary>
          <pre className="mt-2 font-mono text-[12px] whitespace-pre-wrap break-words">{b.text}</pre>
        </details>
      );
    if (b.kind === "heading") {
      // 본문 머리글은 화면 제목(h1) 아래로 한 단 내린다 — 한 화면에 h1 이 둘이 되지 않게(ORB-263).
      const Heading = `h${Math.min(6, b.level + 1)}` as "h2";
      return <Heading key={i} className="mt-4 font-semibold first:mt-0">{inline(b.text)}</Heading>;
    }
    if (b.kind === "paragraph") return <p key={i} className="whitespace-pre-wrap">{inline(b.text)}</p>;
    const List = b.ordered ? "ol" : "ul";
    return <List key={i} start={b.ordered ? b.start : undefined} className={cn("space-y-1 pl-5", b.ordered ? "list-decimal" : "list-disc")}>
      {b.items.map((item, k) => <li key={k}>{inline(item.text)}<Blocks blocks={item.children} /></li>)}
    </List>;
  });
}

/** HTML 문자열을 넣지 않고, 모든 본문 글자는 React가 이스케이프한다. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={cn("space-y-3 text-sm leading-relaxed break-words", className)}><Blocks blocks={parseMarkdown(text)} /></div>;
}
