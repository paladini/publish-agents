/**
 * Pure Markdown preparation for Medium: normalize DEV.to Markdown, split it in
 * small blocks/chunks that autosave can follow, and compute what the saved
 * editor DOM must contain afterwards. No browser access here.
 */
import { marked } from 'marked';
import { normTitle } from './text.js';

export type MdBlock = {
  text: string;
  isCode: boolean;
  isHeading: boolean;
  isHr: boolean;
  isImage: boolean;
};

export type ExpectedContent = {
  blockCount: number;
  headingCount: number;
  headingTexts: string[];
  codeCount: number;
  codeTexts: string[];
  listItems: number;
  hasQuote: boolean;
  links: number;
  images: number;
  words: number;
};

export type PreparedContent = {
  md: string;
  blocks: MdBlock[];
  chunks: MdBlock[][];
  expected: ExpectedContent;
  issues: string[];
};

type Fence = { char: string; len: number };

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const HR = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const HEADING = /^#{1,6}\s/;
const QUOTE = /^\s*>\s?/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}[:\-|\s]*$/;

function openFence(line: string): Fence | null {
  const match = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
  if (!match) return null;
  const marker = match[1]!;
  // Per CommonMark, "```inline```" on one line is not a fence opener.
  if (marker[0] === '`' && match[2]!.includes('`')) return null;
  return { char: marker[0]!, len: marker.length };
}

function closesFence(line: string, fence: Fence): boolean {
  const trimmed = line.trim();
  return trimmed.length >= fence.len && [...trimmed].every((ch) => ch === fence.char);
}

function fenceCode(code: string, lang = ''): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${code}\n${fence}`;
}

export function stripFrontMatter(md: string): string {
  return md.replace(/^---\s*\n[\s\S]*?\n---\s*\n/, '');
}

export function stripLeadingTitle(md: string, title: string): string {
  const lines = md.split('\n');
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first < 0) return md;
  const match = lines[first]!.match(/^#\s+(.+?)\s*#*\s*$/);
  if (!match || normTitle(match[1]) !== normTitle(title)) return md;
  lines.splice(first, 1);
  return lines.join('\n');
}

function splitTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|')) row = row.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]!;
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode && row[i - 1] !== '\\') {
      cells.push(current.trim());
      current = '';
    } else current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** Medium has no table block: turn each row into one readable bullet. */
export function tableToBullets(tableLines: string[]): string[] {
  const rows = tableLines
    .filter((line) => !TABLE_SEPARATOR.test(line))
    .map(splitTableRow)
    .filter((row) => row.some((cell) => cell !== ''));
  const [header, ...body] = rows;
  if (!header) return [];
  if (!body.length) return [`- ${header.filter(Boolean).join(' — ')}`];
  const out: string[] = [];
  for (const row of body) {
    const first = row[0] ?? '';
    const pairs: string[] = [];
    for (let j = 1; j < Math.max(header.length, row.length); j++) {
      const value = (row[j] ?? '').trim();
      if (value) pairs.push(`**${(header[j] || `Column ${j + 1}`).trim()}:** ${value}`);
    }
    if (first && pairs.length) out.push(`- **${first}** — ${pairs.join('; ')}`);
    else if (first) out.push(`- ${first}`);
    else if (pairs.length) out.push(`- ${pairs.join('; ')}`);
  }
  return out;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** DEV.to liquid embeds become ordinary links. */
function liquidToLinks(line: string): string {
  return line
    .replace(
      /\{%\s*github\s+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)[^%]*%\}/g,
      '**GitHub repository:** [$1](https://github.com/$1)',
    )
    .replace(/\{%\s*[a-z_]+\s+(https?:\/\/[^\s%]+)[^%]*%\}/g, '**Embedded link:** [$1]($1)');
}

export function preprocessMarkdown(raw: string, title: string): string {
  let md = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  md = md.replace(/\\(?=`)/g, '');
  md = stripLeadingTitle(stripFrontMatter(md), title);
  md = md.replace(/\{%-?\s*(?:end)?raw\s*-?%\}/g, '');
  // Raw <pre><code> must become a fence first: a blank line inside it would end
  // the HTML block and turn shell comments into headings.
  md = md.replace(
    /<pre(?:\s[^>]*)?>\s*<code([^>]*)>([\s\S]*?)<\/code>\s*<\/pre>/gi,
    (_match, attrs: string, code: string) => {
      const lang = attrs.match(/language-([A-Za-z0-9_+-]+)/i)?.[1] ?? '';
      const body = decodeEntities(code).replace(/^\n+/, '').replace(/\n+$/, '');
      return `\n${fenceCode(body, lang)}\n`;
    },
  );

  const lines = md.split('\n');
  const out: string[] = [];
  let fence: Fence | null = null;
  let inList = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      out.push(line);
      continue;
    }
    fence = openFence(line);
    if (fence) {
      out.push(line);
      continue;
    }
    const afterBlank = !out.length || !out[out.length - 1]!.trim();
    if (LIST_ITEM.test(line)) inList = true;
    else if (line.trim() && !/^\s/.test(line)) inList = false;

    // Indented code -> fence, so it is counted and verified like any other code.
    if (afterBlank && !inList && /^(?: {4}|\t)\s*\S/.test(line)) {
      const code: string[] = [];
      let j = i;
      while (j < lines.length && (!lines[j]!.trim() || /^(?: {4}|\t)/.test(lines[j]!))) {
        code.push(lines[j]!.replace(/^(?: {4}|\t)/, ''));
        j++;
      }
      while (code.length && !code[code.length - 1]!.trim()) code.pop();
      out.push(fenceCode(code.join('\n')), '');
      i = j - 1;
      continue;
    }
    // Medium's title is the only H1.
    if (/^#\s+\S/.test(line)) {
      out.push(line.replace(/^#\s+/, '## '));
      continue;
    }
    const next = lines[i + 1] ?? '';
    if (line.includes('|') && next.includes('|') && TABLE_SEPARATOR.test(next)) {
      const table = [line, next];
      let j = i + 2;
      while (j < lines.length && lines[j]!.trim() && lines[j]!.includes('|')) table.push(lines[j++]!);
      if (!afterBlank) out.push('');
      out.push(...tableToBullets(table), '');
      i = j - 1;
      continue;
    }
    // Setext headings -> ATX.
    if (
      afterBlank &&
      line.trim() &&
      /^ {0,3}(=+|-{2,})\s*$/.test(next) &&
      ![LIST_ITEM, HEADING, QUOTE, HR].some((pattern) => pattern.test(line))
    ) {
      out.push(`## ${line.trim()}`, '');
      i++;
      continue;
    }
    out.push(liquidToLinks(line));
  }
  return `${collapseBlankLines(out.join('\n')).trim()}\n`;
}

/** Collapse runs of blank lines, but never inside fenced code. */
function collapseBlankLines(md: string): string {
  const out: string[] = [];
  let fence: Fence | null = null;
  for (const line of md.split('\n')) {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
    } else {
      if (!line.trim() && out.length && !out[out.length - 1]!.trim()) continue;
      fence = openFence(line);
    }
    out.push(line);
  }
  return out.join('\n');
}

export function parseMdBlocks(md: string): MdBlock[] {
  const lines = md.split('\n');
  const blocks: MdBlock[] = [];
  const isBlockStart = (line: string) =>
    openFence(line) !== null ||
    HEADING.test(line) ||
    LIST_ITEM.test(line) ||
    QUOTE.test(line) ||
    /^\s*\|/.test(line) ||
    HR.test(line) ||
    /^\s*!\[[^\]]*\]\(/.test(line);

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const start = i;
    const fence = openFence(line);
    i++;
    if (fence) {
      while (i < lines.length && !closesFence(lines[i]!, fence)) i++;
      if (i < lines.length) i++;
    } else if (HEADING.test(line) || HR.test(line)) {
      // single-line block
    } else if (/^\s*\|/.test(line)) {
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) i++;
    } else if (QUOTE.test(line)) {
      while (i < lines.length && QUOTE.test(lines[i]!)) i++;
    } else if (LIST_ITEM.test(line)) {
      while (i < lines.length && !openFence(lines[i]!) && (LIST_ITEM.test(lines[i]!) || /^\s{2,}\S/.test(lines[i]!))) i++;
    } else if (!/^\s*!\[[^\]]*\]\([^)]*\)/.test(line)) {
      while (i < lines.length && lines[i]!.trim() !== '' && !isBlockStart(lines[i]!)) i++;
    }
    const text = lines.slice(start, i).join('\n').trimEnd();
    blocks.push({
      text,
      isCode: fence !== null,
      isHeading: HEADING.test(text),
      isHr: HR.test(text),
      isImage: /^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(text),
    });
  }
  return blocks;
}

export function buildChunks(blocks: MdBlock[], maxChars = 1700): MdBlock[][] {
  const chunks: MdBlock[][] = [];
  let current: MdBlock[] = [];
  let length = 0;
  for (const block of blocks) {
    const last = current[current.length - 1];
    const flush =
      last !== undefined &&
      (length + block.text.length > maxChars ||
        (length >= 900 && !last.isCode && (block.isHeading || length + block.text.length > 1300)));
    if (flush) {
      chunks.push(current);
      current = [];
      length = 0;
    }
    current.push(block);
    length += block.text.length + 2;
  }
  if (current.length) chunks.push(current);

  // A chunk must not end inside a code block (or an <hr>): Enter would keep the
  // caret in the <pre> and the next chunk would be inserted as literal code.
  for (let i = 0; i < chunks.length - 1; i++) {
    const chunk = chunks[i]!;
    while (chunk.length && (chunk[chunk.length - 1]!.isCode || chunk[chunk.length - 1]!.isHr)) {
      chunks[i + 1]!.unshift(chunk.pop()!);
    }
  }
  return chunks.filter((chunk) => chunk.length > 0);
}

/** Heading text as Medium renders it: without emphasis, code or link markup. */
function plainHeading(block: MdBlock): string {
  return decodeEntities(
    block.text
      .replace(/^#{1,6}\s+/, '')
      .replace(/\s+#+\s*$/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`/g, '')
      .replace(/\*\*\*|\*\*|\*|~~/g, '')
      .replace(/(^|\s)__([^_]+)__(?=\s|$)/g, '$1$2')
      .replace(/(^|\s)_([^_]+)_(?=\s|$)/g, '$1$2')
      .replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1'),
  )
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function codeBlockSource(block: MdBlock): string {
  const lines = block.text.split('\n');
  const fence = openFence(lines[0]!);
  const closed = lines.length > 1 && fence !== null && closesFence(lines[lines.length - 1]!, fence);
  return lines
    .slice(1, closed ? -1 : undefined)
    .join('\n')
    .replace(/\u200b/g, '')
    .trim();
}

export function countWords(text: string): number {
  return text.replace(/[\u200b\u00a0]/g, ' ').split(/\s+/).filter(Boolean).length;
}

export function renderHtml(md: string): string {
  return marked.parse(md, { gfm: true, breaks: false, async: false }) as string;
}

export function expectedFromMarkdown(md: string): ExpectedContent {
  const blocks = parseMdBlocks(md);
  const headingTexts = blocks.filter((b) => b.isHeading).map(plainHeading);
  const codeTexts = blocks.filter((b) => b.isCode).map(codeBlockSource);
  const prose = blocks.filter((b) => !b.isCode).map((b) => b.text).join('\n\n');
  const proseLines = prose.split('\n');
  const image = /!\[[^\]]*\]\([^)]*\)/g;
  const link = /\[[^\]]+\]\(https?:\/\/[^)]+\)/g;
  return {
    blockCount: blocks.length,
    headingCount: headingTexts.length,
    headingTexts,
    codeCount: codeTexts.length,
    codeTexts,
    listItems: proseLines.filter((l) => LIST_ITEM.test(l)).length,
    hasQuote: proseLines.some((l) => QUOTE.test(l)),
    links: (prose.replace(image, '').match(link) ?? []).length,
    images: (prose.match(image) ?? []).length,
    words: countWords(renderHtml(md).replace(/<[^>]+>/g, ' ')),
  };
}

export function prepareContent(title: string, markdown: string): PreparedContent {
  const md = preprocessMarkdown(markdown, title);
  const blocks = parseMdBlocks(md);
  const issues: string[] = [];
  if (!title.trim()) issues.push('article title is empty');
  if (!blocks.length) issues.push('article body is empty after preprocessing');
  const prose = blocks.filter((b) => !b.isCode).map((b) => b.text.replace(/`[^`]*`/g, ''));
  if (prose.some((text) => /<pre(?:\s[^>]*)?>\s*<code/i.test(text))) {
    issues.push('raw HTML <pre><code> block left outside fenced code');
  }
  const liquid = prose.map((text) => text.match(/\{%[^%\n]*%\}/)?.[0]).find(Boolean);
  if (liquid) issues.push(`unsupported DEV.to liquid tag would be published as literal text: ${liquid}`);
  return { md, blocks, chunks: buildChunks(blocks), expected: expectedFromMarkdown(md), issues };
}
