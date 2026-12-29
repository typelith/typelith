// Indentation-aware tagged template combinator for multi-language code generation (TS, Rust, Go).
// Pure erasable TypeScript: zero imperative `out.push(...)`, automatic multi-line array alignment and empty-line elision.

export type CodePart = string | number | bigint | boolean | null | undefined | readonly CodePart[];

const SENTINEL_EMPTY = "\0__WIRE_ELIDE_LINE__\0";

function isCodeArray(part: CodePart): part is readonly CodePart[] {
  return Array.isArray(part);
}

function flattenPart(part: CodePart): string[] {
  if (part === null || part === undefined || part === false) return [];
  if (isCodeArray(part)) {
    const out: string[] = [];
    for (const item of part) out.push(...flattenPart(item));
    return out;
  }
  const text = String(part);
  return text.length === 0 ? [] : text.replace(/\r\n/g, "\n").split("\n");
}

function dedent(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trim() === "") lines.shift();
  if (lines.length > 0 && lines[lines.length - 1]?.trim() === "") lines.pop();

  let minIndent = Infinity;
  for (const line of lines) {
    if (line.trim().length === 0 || line.includes(SENTINEL_EMPTY)) continue;
    let width = 0;
    while (width < line.length && (line[width] === " " || line[width] === "\t")) width++;
    if (width < minIndent) minIndent = width;
  }
  const strip = Number.isFinite(minIndent) ? minIndent : 0;

  const out: string[] = [];
  for (const line of lines) {
    if (line.trim() === SENTINEL_EMPTY) continue;
    const cleaned = line.replaceAll(SENTINEL_EMPTY, "");
    if (cleaned.trim().length === 0) {
      out.push("");
    } else {
      out.push(cleaned.slice(Math.min(strip, cleaned.length)));
    }
  }
  return out.join("\n");
}

/**
 * Renders a multi-line code template:
 * - Strips common leading indentation across the template block.
 * - Aligns multi-line strings and `string[]` arrays to the column indentation of their `${...}` site.
 * - Automatically elides lines where an empty array `[]` or `""` / `undefined` is the sole content on that line.
 */
export function code(strings: TemplateStringsArray, ...values: readonly CodePart[]): string {
  let acc = "";
  for (let i = 0; i < strings.length; i++) {
    acc += strings[i]!;
    if (i >= values.length) continue;

    const lineStart = acc.lastIndexOf("\n") + 1;
    const prefixOnLine = acc.slice(lineStart);
    const onlyIndentBefore = /^[ \t]*$/.test(prefixOnLine);
    const nextChunk = strings[i + 1] ?? "";
    const onlySpaceUntilNewline = /^[ \t]*(?:\r?\n|$)/.test(nextChunk);

    const lines = flattenPart(values[i]);
    if (lines.length === 0) {
      if (onlyIndentBefore && onlySpaceUntilNewline) {
        acc += SENTINEL_EMPTY;
      }
      continue;
    }

    const indentMatch = /^[ \t]*/.exec(prefixOnLine);
    const indent = indentMatch ? indentMatch[0]! : "";
    acc += lines[0]!;
    for (let j = 1; j < lines.length; j++) {
      const l = lines[j]!;
      acc += "\n" + (l.length > 0 ? indent + l : "");
    }
  }
  return dedent(acc);
}

/** Formats a generated source file with a guaranteed single trailing newline and no consecutive triple blank lines. */
export function finishFile(blocks: readonly CodePart[]): string {
  const rendered = flattenPart(blocks).join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
  return rendered + "\n";
}
