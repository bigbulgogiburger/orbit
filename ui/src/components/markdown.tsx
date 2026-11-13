import { cn } from "cn";
import { parseMarkdown, type MarkdownBlock } from "@/lib/markdown";

function Blocks({ blocks }: { blocks: MarkdownBlock[] }) {
  return blocks.map((b, i) => {
    if (b.kind === "heading") {
      const Heading = `h${b.level}` as "h1";
      return <Heading key={i} className="mt-4 font-semibold first:mt-0">{b.text}</Heading>;
    }
    if (b.kind === "paragraph") return <p key={i} className="whitespace-pre-wrap">{b.text}</p>;
    const List = b.ordered ? "ol" : "ul";
    return <List key={i} start={b.ordered ? b.start : undefined} className={cn("space-y-1 pl-5", b.ordered ? "list-decimal" : "list-disc")}>
      {b.items.map((item, k) => <li key={k}>{item.text}<Blocks blocks={item.children} /></li>)}
    </List>;
  });
}

/** HTML 문자열을 넣지 않고, 모든 본문 글자는 React가 이스케이프한다. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={cn("space-y-3 text-sm leading-relaxed break-words", className)}><Blocks blocks={parseMarkdown(text)} /></div>;
}
