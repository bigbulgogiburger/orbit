// 머리글·문단·목록·머리말(---)·굵게(**)·인라인 코드(`)만 읽는다. 링크·HTML 등은 계속 글자다.
export type MarkdownBlock =
  | { kind: "frontmatter"; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: { text: string; children: MarkdownBlock[] }[] };

type InlinePart = { text: string; bold: boolean; code?: true };
const CODE_SPAN = /`([^`\n]+)`/g;
const BOLD_SPAN = /\*\*(?=\S)(.+?)(?<=\S)\*\*/g;

/** 글에서 인라인 코드(`글`)를 떼어 나눈다 - 짝 없는 백틱은 글자 그대로. */
function codeParts(text: string, bold: boolean): InlinePart[] {
  const out: InlinePart[] = [];
  let last = 0;
  for (const m of text.matchAll(CODE_SPAN)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), bold });
    out.push({ text: m[1]!, bold, code: true });
    last = m.index + m[0].length;
  }
  if (last < text.length || out.length === 0) out.push({ text: text.slice(last), bold });
  return out;
}

/**
 * 한 줄 안의 꾸밈을 나눈다 - 굵게(**글**, ORB-263)와 인라인 코드(`글`, ORB-325 11). 짝이 맞는 것만, 나머지 별표·백틱은 글자 그대로.
 * 굵게 범위는 코드 칸을 가린 글에서 찾는다 - 코드 안 별표는 굵게가 아니고, 굵게 안의 코드(**필수 `name` 값**)는 굵은 코드다(Codex r1).
 */
export function inlineParts(text: string): InlinePart[] {
  const masked = text.replace(CODE_SPAN, (m) => "x".repeat(m.length));
  const out: InlinePart[] = [];
  let last = 0;
  for (const m of masked.matchAll(BOLD_SPAN)) {
    if (m.index > last) out.push(...codeParts(text.slice(last, m.index), false));
    out.push(...codeParts(text.slice(m.index + 2, m.index + m[0].length - 2), true));
    last = m.index + m[0].length;
  }
  if (last < text.length || out.length === 0) out.push(...codeParts(text.slice(last), false));
  return out;
}

/**
 * 머리말 여는 줄 - `---` 또는 `---json` 처럼 붙은 이름. 닫는 `---` 가 있고, 안의 첫 의미 있는 줄(서버 yamlHead 처럼
 * 빈 줄·`#` 주석은 건너뜀)이 '키: 값' 이나 `{` 로 시작할 때만 머리말.
 */
const FRONT_OPEN = /^---([a-z]+)?[ \t]*$/;
function frontmatterAt(lines: string[], i: number): number | null {
  const open = FRONT_OPEN.exec(lines[i]!);
  if (open === null) return null;
  let j = i + 1;
  while (j < lines.length && !/^---[ \t]*$/.test(lines[j]!) && (lines[j]!.trim() === "" || /^#/.test(lines[j]!))) j++;
  const first = lines[j] ?? "";
  if (open[1] === undefined && !/^[A-Za-z][A-Za-z0-9_-]*:/.test(first) && !first.trimStart().startsWith("{")) return null;
  for (let k = i + 1; k < lines.length; k++) if (/^---[ \t]*$/.test(lines[k]!)) return k;
  return null;
}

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
    const close = frontmatterAt(lines, i);
    if (close !== null) { out.push({ kind: "frontmatter", text: lines.slice(i + 1, close).join("\n") }); i = close + 1; continue; }
    const heading = /^(#{1,6})[ \t]+(.+)$/.exec(line);
    const item = itemOf(line);
    if (heading) { out.push({ kind: "heading", level: heading[1]!.length, text: heading[2]! }); i++; }
    else if (item) out.push(list(item[1]!.length));
    else {
      const paragraph = [line];
      i++;
      // 머리말(---)은 빈 줄 없이 바로 이어져도 문단에 붙이지 않는다(스킬 카드의 'SKILL.md 미리보기' 줄 다음, ORB-263).
      while (i < lines.length && lines[i]!.trim() !== "" && !/^(#{1,6})[ \t]+/.test(lines[i]!) && !itemOf(lines[i]!) && frontmatterAt(lines, i) === null) paragraph.push(lines[i++]!);
      out.push({ kind: "paragraph", text: paragraph.join("\n") });
    }
  }
  return out;
}
