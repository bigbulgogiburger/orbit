// 머리글·문단·목록만 읽는다. 링크·HTML 등은 계속 글자다.
export type MarkdownBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: { text: string; children: MarkdownBlock[] }[] };

const itemOf = (line: string) => /^( *)([-+*]|[0-9]{1,9}\.)[ \t]+(.*)$/.exec(line);

export function parseMarkdown(text: string): MarkdownBlock[] {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  let i = 0;
  const list = (indent: number): MarkdownBlock => {
    const first = itemOf(lines[i]!)!;
    const ordered = /^[0-9]/.test(first[2]!);
    const block: Extract<MarkdownBlock, { kind: "list" }> = { kind: "list", ordered, start: ordered ? Number.parseInt(first[2]!, 10) : 1, items: [] };
    while (i < lines.length) {
      const m = itemOf(lines[i]!);
      if (!m || m[1]!.length < indent) break;
      if (m[1]!.length > indent) {
        block.items.at(-1)!.children.push(list(m[1]!.length));
      } else {
        if (/^[0-9]/.test(m[2]!) !== ordered) break;
        block.items.push({ text: m[3]!, children: [] });
        i++;
      }
    }
    return block;
  };
  const out: MarkdownBlock[] = [];
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") { i++; continue; }
    const heading = /^(#{1,6})[ \t]+(.+)$/.exec(line);
    const item = itemOf(line);
    if (heading) { out.push({ kind: "heading", level: heading[1]!.length, text: heading[2]! }); i++; }
    else if (item) out.push(list(item[1]!.length));
    else {
      const paragraph = [line];
      i++;
      while (i < lines.length && lines[i]!.trim() !== "" && !/^(#{1,6})[ \t]+/.test(lines[i]!) && !itemOf(lines[i]!)) paragraph.push(lines[i++]!);
      out.push({ kind: "paragraph", text: paragraph.join("\n") });
    }
  }
  return out;
}
