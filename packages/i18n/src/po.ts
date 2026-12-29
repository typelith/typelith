// gettext .po parser in pure Typelith static-subset TS.
// Zero node:* imports, zero TS enum, zero constructor parameter properties.

export class PoError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(message);
    this.line = line;
  }
}

export interface PoEntry {
  context: string | undefined;
  id: string;
  str: string;
  fuzzy: boolean;
  comments: string[];
  extracted: string[];
  references: string[];
  flags: string[];
  line: number;
}

export interface ParsedPo {
  readonly header: string | undefined;
  /** The comments and flags of the header entry. */
  readonly headerNotes?: Pick<PoEntry, "comments" | "extracted" | "references" | "flags"> | undefined;
  readonly entries: readonly PoEntry[];
  readonly obsolete: readonly PoEntry[];
}

const ESCAPE_MAP = new Map<string, string>([
  ["n", "\n"],
  ["t", "\t"],
  ["r", "\r"],
  ['"', '"'],
  ["\\", "\\"],
  ["a", "\x07"],
  ["b", "\b"],
  ["f", "\f"],
  ["v", "\v"],
]);

function unquote(s: string, line: number): string {
  if (!/^".*"$/.test(s)) throw new PoError("expected a quoted string", line);
  let out = "";
  for (let i = 1; i < s.length - 1; i++) {
    const c = s[i]!;
    if (c !== "\\") {
      if (c === '"') throw new PoError('unescaped "', line);
      out += c;
      continue;
    }
    const n = s[++i];
    const mapped = n !== undefined ? ESCAPE_MAP.get(n) : undefined;
    if (mapped !== undefined) out += mapped;
    else throw new PoError(`unknown escape \\${String(n)}`, line);
  }
  return out;
}

interface MutableEntry {
  context: string | undefined;
  id: string | undefined;
  str: string | undefined;
  fuzzy: boolean;
  comments: string[];
  extracted: string[];
  references: string[];
  flags: string[];
  line: number;
}

function freshEntry(): MutableEntry {
  return {
    context: undefined,
    id: undefined,
    str: undefined,
    fuzzy: false,
    comments: [],
    extracted: [],
    references: [],
    flags: [],
    line: 0,
  };
}

const KEY_LINE_RE = /^(msgctxt|msgid|msgstr)\s+(".*")$/;

/** Parse gettext .po text into header, entries, and obsolete entries. */
export function parsePo(text: string, obsoleteBlock: boolean = false): ParsedPo {
  const entries: PoEntry[] = [];
  let header: string | undefined;
  let headerNotes: ParsedPo["headerNotes"];
  let cur: MutableEntry | undefined;
  let field: "context" | "id" | "str" | undefined;
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const obsoleteLines: string[] = [];

  const finish = (): void => {
    if (cur === undefined) return;
    if (cur.id === undefined) {
      if (cur.str !== undefined || cur.context !== undefined) throw new PoError("entry without msgid", cur.line);
    } else if (cur.str === undefined) {
      throw new PoError("msgid without msgstr", cur.line);
    } else if (cur.id === "" && cur.context === undefined) {
      header = cur.str;
      headerNotes = { comments: cur.comments, extracted: cur.extracted, references: cur.references, flags: cur.flags };
    } else {
      entries.push({
        context: cur.context,
        id: cur.id,
        str: cur.str,
        fuzzy: cur.fuzzy,
        comments: cur.comments,
        extracted: cur.extracted,
        references: cur.references,
        flags: cur.flags,
        line: cur.line,
      });
    }
    cur = undefined;
    field = undefined;
  };

  for (let k = 0; k < lines.length; k++) {
    const line = lines[k]!.trim();
    const no = k + 1;
    if (line === "") {
      finish();
      continue;
    }
    // Reject before separating obsolete entries so diagnostics retain the original line.
    const plural = /^(?:#~\s*)?(msgid_plural|msgstr\[\d+\])\s+/.exec(line);
    if (plural !== null) throw new PoError(`unsupported ${plural[1]}: use ICU plural syntax in msgstr`, no);
    if (line.startsWith("#~") && !obsoleteBlock) {
      const prev = k > 0 ? lines[k - 1]!.trim() : "";
      if (obsoleteLines.length > 0 && !prev.startsWith("#~")) obsoleteLines.push("");
      if (cur !== undefined && cur.id === undefined && cur.context === undefined) {
        for (const c of cur.comments) obsoleteLines.push(`# ${c}`);
        if (cur.flags.length > 0) obsoleteLines.push(`#, ${cur.flags.join(", ")}`);
        cur = undefined;
      }
      obsoleteLines.push(line.slice(2).trimStart());
      continue;
    }
    if (line.startsWith("#")) {
      if (cur !== undefined && cur.id !== undefined) finish();
      if (cur === undefined) cur = freshEntry();
      if (line.startsWith("#,")) {
        for (const rawFlag of line.slice(2).split(",")) {
          const f = rawFlag.trim();
          if (f === "") continue;
          cur.flags.push(f);
          if (f === "fuzzy") cur.fuzzy = true;
        }
      } else if (line.startsWith("#:")) {
        for (const r of line.slice(2).trim().split(/\s+/)) {
          if (r !== "") cur.references.push(r);
        }
      } else if (line.startsWith("#.")) {
        cur.extracted.push(line.slice(2).trim());
      } else if (line.startsWith("#|")) {
        // previous msgid ignored
      } else {
        cur.comments.push(line.slice(1).trim());
      }
      continue;
    }
    const m = KEY_LINE_RE.exec(line);
    if (m !== null) {
      const key = m[1]!;
      const value = m[2]!;
      if ((key === "msgctxt" || key === "msgid") && cur !== undefined && cur.id !== undefined) finish();
      if (cur === undefined) cur = freshEntry();
      const v = unquote(value, no);
      if (key === "msgctxt") {
        cur.context = v;
        field = "context";
      } else if (key === "msgid") {
        cur.id = v;
        cur.line = no;
        field = "id";
      } else {
        if (cur.id === undefined) throw new PoError("msgstr without msgid", no);
        cur.str = v;
        field = "str";
      }
      continue;
    }
    if (line.startsWith('"')) {
      if (cur === undefined) throw new PoError("continuation line outside an entry", no);
      const v = unquote(line, no);
      if (field === "context") cur.context = (cur.context ?? "") + v;
      else if (field === "id") cur.id = (cur.id ?? "") + v;
      else if (field === "str") cur.str = (cur.str ?? "") + v;
      continue;
    }
    throw new PoError(`cannot read this line: ${line.length > 40 ? line.slice(0, 40) + "…" : line}`, no);
  }
  finish();
  const obsolete = obsoleteLines.length > 0 ? parsePo(obsoleteLines.join("\n"), true).entries : [];
  return { header, headerNotes, entries, obsolete };
}

/** `{dir}` of a catalog pattern: the source file's directory below the part before it. `rel` is the file from the project
 *  root; undefined when it is not under that part. */
export function catalogPattern(pattern: string, rel: string): string | undefined {
  const at = pattern.indexOf("{dir}");
  if (at < 0) return pattern;
  const prefix = pattern.slice(0, at), dir = rel.slice(0, Math.max(0, rel.lastIndexOf("/")));
  if (prefix !== "" && !(dir + "/").startsWith(prefix)) return undefined;
  const sub = dir.slice(prefix.length).replace(/^\//, "");
  return (prefix + sub + "/" + pattern.slice(at + 5).replace(/^\//, "")).replace(/\/+/g, "/").replace(/^\//, "");
}

/** Key for a .po entry by (context, msgid). */
export function entryKey(context: string | undefined, id: string): string {
  return (context ?? "") + "\u0004" + id;
}

/** Build a Map from entryKey(context, id) -> PoEntry for O(1) lookup. */
export function indexPo(parsed: ParsedPo): Map<string, PoEntry> {
  const out = new Map<string, PoEntry>();
  for (let i = 0; i < parsed.entries.length; i++) {
    const e = parsed.entries[i]!;
    out.set(entryKey(e.context, e.id), e);
  }
  return out;
}

/** Retain only the latest version of each catalog. Compare full content to avoid hash collisions. */
export class PoIndexCache {
  private readonly files = new Map<string, { text: string; entries: ReadonlyMap<string, PoEntry> }>();

  read(path: string, text: string): ReadonlyMap<string, PoEntry> {
    const hit = this.files.get(path);
    if (hit !== undefined && hit.text === text) return hit.entries;
    const entries = indexPo(parsePo(text));
    this.files.set(path, { text, entries });
    return entries;
  }
}

interface PoMessage {
  readonly id: string;
  readonly context?: string | undefined;
  readonly str?: string;
  readonly comments?: readonly string[];
  readonly extracted?: readonly string[];
  readonly references?: readonly string[];
  readonly flags?: readonly string[];
}

/** PO spelling of a string: with newlines (other than only at the end) it is written as "" plus one continuation line per line. */
function quote(key: string, value: string, multi = false): string[] {
  const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  const parts = value.split(/(?<=\n)/);
  if (!multi && (parts.length <= 1 || (parts.length === 2 && parts[1] === ''))) return [`${key} "${esc(value)}"`];
  return [`${key} ""`, ...parts.filter((x) => x !== '').map((x) => `"${esc(x)}"`)];
}

/**
 * Writes a .po: header (the msgstr of msgid ""), entries ({ context, id, str, comments, extracted, references, flags }, in the given order),
 * obsolete (same shape, written as #~).
 */
export function writePo({ header, headerNotes, entries, obsolete = [] }: {
  header?: string | undefined;
  /** The comments and flags above the header entry (a licence, a translator's note). */
  headerNotes?: ParsedPo["headerNotes"];
  entries: readonly PoMessage[];
  obsolete?: readonly PoMessage[];
}): string {
  const out: string[] = [];
  const notes = (e: Omit<PoMessage, 'id'>): string[] => {
    const lines: string[] = [];
    for (const c of e.comments ?? []) lines.push(c === '' ? '#' : `# ${c}`);
    for (const c of e.extracted ?? []) for (const l of c.split(/\r\n|\r|\n/)) lines.push(l === '' ? '#.' : `#. ${l}`);
    for (const r of e.references ?? []) lines.push(`#: ${r}`);
    if (e.flags?.length) lines.push(`#, ${e.flags.join(', ')}`);
    return lines;
  };
  if (header !== undefined) out.push(...notes(headerNotes ?? {}), ...quote('msgid', ''), ...quote('msgstr', header, true), '');
  const entry = (e: PoMessage, prefix: string): void => {
    const lines = notes(e);
    const body: string[] = [];
    if (e.context !== undefined) body.push(...quote('msgctxt', e.context));
    body.push(...quote('msgid', e.id), ...quote('msgstr', e.str ?? ''));
    out.push(...lines, ...body.map((l) => prefix + l), '');
  };
  for (const e of entries) entry(e, '');
  for (const e of obsolete) entry({ ...e, references: [], extracted: [] }, '#~ ');
  return out.join('\n');
}
