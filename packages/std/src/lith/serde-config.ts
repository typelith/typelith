// TOML 1.0 and the YAML 1.2 configuration subset. A table may be opened
// implicitly by [a.b] and completed much later by [a]. Keep those fragments
// together until we can publish one contiguous token range for each map.
import { base64, failSerde, SerdeError, TokenReader, type SerdeWriter } from "./serde-cursor.js";

type Scalar = string | number | bigint | boolean | null;

class Table {
  fields = new Map<string, unknown>();
  // implicit (header parent), dotted, explicit, inline (sealed)
  state = "implicit";
}

class Tables {
  items: Table[] = [];
}

function publish(reader: TokenReader, value: unknown, depth: number): void {
  if (depth > 256) throw new SerdeError("$", "shallower configuration", 0);
  if (value instanceof Table) {
    reader.beginMap();
    for (const [key, item] of value.fields) {
      reader.scalar(key);
      publish(reader, item, depth + 1);
    }
    reader.end();
  } else if (value instanceof Tables) {
    publish(reader, value.items, depth);
  } else if (Array.isArray(value)) {
    reader.beginArray();
    for (const item of value) publish(reader, item, depth + 1);
    reader.end();
  } else {
    reader.scalar(value as Scalar);
  }
}

function integer(s: string, toml: boolean, offset: number): number | bigint {
  const v = BigInt(s);
  if (toml && BigInt.asIntN(64, v) !== v) throw new SerdeError("$", "signed 64-bit integer", offset);
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : v;
}

// Calendar and clock lexemes are strings on the wire, so a Temporal field
// can decide which ISO representation to construct without a timezone guess.
function datetime(s: string): boolean {
  const date = /^\d{4}-\d\d-\d\d/.test(s);
  let clock = s;
  if (date) {
    const year = Number(s.slice(0, 4)), month = Number(s.slice(5, 7)), day = Number(s.slice(8, 10));
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1]!) return false;
    if (s.length === 10) return true;
    if (!/[Tt ]/.test(s.charAt(10))) return false;
    clock = s.slice(11).replace(/([Zz]|[+-]([01]\d|2[0-3]):[0-5]\d)$/, "");
  }
  return /^([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?$/.test(clock);
}

function tomlScalar(s: string, at: number): Scalar {
  if (s === "true" || s === "false") return s === "true";
  if (/^[+-]?inf$/.test(s)) return s.charAt(0) === "-" ? -Infinity : Infinity;
  if (/^[+-]?nan$/.test(s)) return NaN;
  if (/^([+-]?(0|[1-9](_?\d)*)|0x[\da-fA-F](_?[\da-fA-F])*|0o[0-7](_?[0-7])*|0b[01](_?[01])*)$/.test(s)) {
    return integer(s.replaceAll("_", ""), true, at);
  }
  if (/^[+-]?(0|[1-9](_?\d)*)(\.\d(_?\d)*)?([Ee][+-]?\d(_?\d)*)?$/.test(s)) {
    return Number(s.replaceAll("_", ""));
  }
  if (datetime(s)) return s;
  throw new SerdeError("$", "TOML scalar", at);
}

function yamlScalar(s: string, at: number): Scalar {
  if (s === "" || s === "~" || s === "null" || s === "Null" || s === "NULL") return null;
  if (s === "true" || s === "True" || s === "TRUE") return true;
  if (s === "false" || s === "False" || s === "FALSE") return false;
  if (/^[+-]?\.(inf|Inf|INF)$/.test(s)) return s.charAt(0) === "-" ? -Infinity : Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
  if (/^([+-]?\d+|0o[0-7]+|0x[\da-fA-F]+)$/.test(s)) return integer(s, false, at);
  if (/^[+-]?(\d+\.?\d*|\.\d+)([Ee][+-]?\d+)?$/.test(s)) return Number(s);
  if (/^[&*!%@'"\x60|>]/.test(s)) throw new SerdeError("$", "YAML core scalar", at);
  return s;
}

class Text {
  source: string;
  pos = 0;
  constructor(input: string) {
    this.source = input;
  }

  peek(): string { return this.source.charAt(this.pos); }
  take(ch: string): boolean {
    if (this.peek() !== ch) return false;
    this.pos++;
    return true;
  }
  require(ch: string): void {
    if (!this.take(ch)) throw new SerdeError("$", ch, this.pos);
  }
  spaces(): void {
    while (this.peek() === " " || this.peek() === "\t") this.pos++;
  }
  skip(lines: boolean): void {
    do {
      this.spaces();
      if (this.take("#")) {
        while (this.peek() !== "" && this.peek() !== "\n") {
          if (/[\x00-\x08\x0a-\x1f\x7f]/.test(this.peek())) throw new SerdeError("$", "comment", this.pos);
          this.pos++;
        }
      }
    } while (lines && this.take("\n"));
  }

  // "---" or "..." followed by a blank or the end: what ends a YAML document at column 0.
  marker(at: number): boolean {
    return /^(---|\.\.\.)([ \t\n]|$)/.test(this.source.slice(at, at + 4));
  }

  // YAML 1.2.2 §6.5: a line break inside a flow scalar folds to one space, or to
  // one line feed for each empty line. The line that goes on is indented past the
  // parent node; otherwise nothing is consumed.
  fold(parent: number): string | undefined {
    const at = this.pos;
    let breaks = 0, line = at;
    while (this.take("\n")) {
      breaks++;
      line = this.pos;
      this.spaces();
    }
    let indent = 0;
    while (this.source.charAt(line + indent) === " ") indent++;
    if (this.pos === this.source.length || indent <= parent || this.marker(line)) {
      this.pos = at;
      return undefined;
    }
    return breaks === 1 ? " " : "\n".repeat(breaks - 1);
  }

  // `parent` is given for a YAML scalar that may go over several lines.
  quoted(multiline: boolean, yaml: boolean, parent?: number): string {
    const q = this.peek();
    this.pos++;
    const triple = multiline && this.source.slice(this.pos, this.pos + 2) === q + q;
    if (triple) {
      this.pos += 2;
      this.take("\n");
    }
    let s = "";
    // What a fold keeps: white space written before a line break is not content.
    let solid = 0;
    while (this.pos < this.source.length) {
      const ch = this.peek();
      this.pos++;
      if (ch === q) {
        if (yaml && q === "'" && this.take(q)) { s += q; solid = s.length; continue; }
        if (!triple) return s;
        if (this.source.slice(this.pos, this.pos + 2) === q + q) {
          this.pos += 2;
          if (this.take(q)) s += q;
          if (this.take(q)) s += q;
          return s;
        }
      }
      if (ch === "\\" && q === '"') {
        if (yaml && this.peek() === "\n") {
          // YAML 1.2.2 §7.3.1 s-double-escaped: the escaped break is dropped, empty lines
          // that follow each fold to one line feed, and the next line's indentation is not content.
          this.pos++;
          this.spaces();
          while (this.peek() === "\n") {
            s += "\n";
            this.pos++;
            this.spaces();
          }
          solid = s.length;
          continue;
        }
        if (triple && /[ \t\n]/.test(this.peek())) {
          this.spaces();
          this.require("\n");
          while (/[ \t\n]/.test(this.peek())) this.pos++;
          continue;
        }
        const esc = this.peek();
        this.pos++;
        const letters = yaml ? 'btnfr"\\0ave /N_LP' : 'btnfr"\\';
        const idx = letters.indexOf(esc);
        if (idx >= 0 && esc !== "") {
          s += '\b\t\n\f\r"\\\0\x07\v\x1b /\x85\xa0\u2028\u2029'.charAt(idx);
        } else {
          const len = esc === "u" ? 4 : esc === "U" ? 8 : yaml && esc === "x" ? 2 : 0;
          const hex = this.source.slice(this.pos, this.pos + len);
          if (hex.length !== len || !/^[\da-fA-F]+$/.test(hex)) throw new SerdeError("$", "escape", this.pos);
          const cp = parseInt(hex, 16);
          if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) throw new SerdeError("$", "Unicode scalar", this.pos);
          s += String.fromCodePoint(cp);
          this.pos += len;
        }
        solid = s.length;
      } else if (ch === "\n" && parent !== undefined) {
        this.pos--;
        const folded = this.fold(parent);
        if (folded === undefined) throw new SerdeError("$", "indented continuation line", this.pos);
        s = s.slice(0, solid) + folded;
        solid = s.length;
      } else {
        if (/[\x00-\x08\x0a-\x1f\x7f]/.test(ch) && !(triple && ch === "\n")) {
          throw new SerdeError("$", "printable character", this.pos - 1);
        }
        s += ch;
        if (ch !== " " && ch !== "\t") solid = s.length;
      }
    }
    throw new SerdeError("$", "closing quote", this.pos);
  }
}

class Toml extends Text {
  key(): string {
    this.spaces();
    if (this.peek() === "'" || this.peek() === '"') return this.quoted(false, false);
    const at = this.pos;
    while (/[A-Za-z0-9_-]/.test(this.peek())) this.pos++;
    if (at === this.pos) throw new SerdeError("$", "TOML key", at);
    return this.source.slice(at, this.pos);
  }

  // A header descends through the most recent array-of-tables element.
  // A dotted assignment may only extend the current table or other dotted paths.
  path(parent: Table, header: boolean, array: boolean, depth: number): Table {
    let table = parent;
    for (;;) {
      const key = this.key();
      this.spaces();
      const old = table.fields.get(key);
      if (this.take(".")) {
        if (old === undefined) {
          const next = new Table();
          table.fields.set(key, next);
          table = next;
        } else if (old instanceof Table && old.state !== "inline" && (header || old.state !== "explicit")) {
          table = old;
        } else if (header && old instanceof Tables) {
          table = old.items[old.items.length - 1]!;
        } else throw new SerdeError("$", "open table " + key, this.pos);
        if (!header) table.state = "dotted";
        continue;
      }
      if (array) {
        if (old !== undefined && !(old instanceof Tables)) throw new SerdeError("$", "array of tables", this.pos);
        const list = old instanceof Tables ? old : new Tables();
        const next = new Table();
        next.state = "explicit";
        list.items.push(next);
        table.fields.set(key, list);
        return next;
      }
      if (header && (old === undefined || (old instanceof Table && old.state === "implicit"))) {
        const next = old instanceof Table ? old : new Table();
        next.state = "explicit";
        table.fields.set(key, next);
        return next;
      }
      if (old !== undefined) throw new SerdeError("$", "unique key " + key, this.pos);
      this.require("=");
      this.spaces();
      table.fields.set(key, this.value(depth));
      return table;
    }
  }

  value(depth: number): unknown {
    if (depth > 256) throw new SerdeError("$", "shallower TOML", this.pos);
    if (this.peek() === "'" || this.peek() === '"') return this.quoted(true, false);
    if (this.take("[")) {
      const items: unknown[] = [];
      this.skip(true);
      while (!this.take("]")) {
        items.push(this.value(depth + 1));
        this.skip(true);
        if (this.take("]")) break;
        this.require(",");
        this.skip(true);
      }
      return items;
    }
    if (this.take("{")) {
      const inline = new Table();
      inline.state = "inline";
      this.spaces();
      if (!this.take("}")) {
        do {
          this.path(inline, false, false, depth + 1);
          this.spaces();
        } while (this.take(","));
        this.require("}");
      }
      return inline;
    }
    const at = this.pos;
    while (this.peek() !== "" && !/[\n,#\]}]/.test(this.peek())) this.pos++;
    let end = this.pos;
    while (end > at && /[ \t]/.test(this.source.charAt(end - 1))) end--;
    return tomlScalar(this.source.slice(at, end), at);
  }

  document(): Table {
    const root = new Table();
    let current = root;
    this.skip(true);
    while (this.pos < this.source.length) {
      if (this.take("[")) {
        const array = this.take("[");
        current = this.path(root, true, array, 0);
        this.require("]");
        if (array) this.require("]");
      } else {
        this.path(current, false, false, 0);
      }
      this.skip(false);
      if (this.pos < this.source.length) this.require("\n");
      this.skip(true);
    }
    return root;
  }
}

function normalizeLines(input: string): string {
  return input.replace(/^\ufeff/, "").replaceAll("\r\n", "\n");
}

export function tomlReader(input: string): TokenReader {
  const reader = new TokenReader();
  const text = normalizeLines(input);
  const cr = text.indexOf("\r");
  if (cr >= 0) throw new SerdeError("$", "TOML LF or CRLF", cr);
  publish(reader, new Toml(text).document(), 0);
  return reader;
}

// YAML 1.2 core schema, one document, string keys. Block maps and sequences,
// flow collections, literal and folded text; plain and quoted scalars fold over
// lines (a key of a block map has one line). No tags, anchors, aliases,
// directives or explicit "?" keys.
class Yaml extends Text {
  reader = new TokenReader();
  // Indentation of the node that holds the scalar being read; -1 for the root.
  parent = -1;

  lineIndent(): number {
    const start = this.source.lastIndexOf("\n", this.pos - 1) + 1;
    if (this.source.slice(start, this.pos).includes("\t")) throw new SerdeError("$", "spaces for indentation", start);
    return this.pos - start;
  }
  nextLine(): void {
    this.skip(false);
    if (this.pos < this.source.length) this.require("\n");
    this.skip(true);
  }
  sequence(): boolean {
    return this.peek() === "-" && (this.pos + 1 === this.source.length || /\s/.test(this.source.charAt(this.pos + 1)));
  }
  key(flow: boolean): string | undefined {
    const start = this.pos;
    let key: string;
    if (this.peek() === "'" || this.peek() === '"') {
      key = this.quoted(false, true, this.parent);
      // In a block mapping a key has one line; a longer scalar here is a value.
      if (!flow && this.source.slice(start, this.pos).includes("\n")) {
        if (this.peek() === ":") throw new SerdeError("$", "one-line key", start);
        this.pos = start;
        return undefined;
      }
      this.spaces();
    } else {
      if (this.peek() === "{" || this.peek() === "[") return undefined;
      key = "";
      let from = start;
      for (;;) {
        while (this.peek() !== "" && this.peek() !== "\n") {
          const ch = this.peek();
          if (ch === "#" && (start === this.pos || /\s/.test(this.source.charAt(this.pos - 1)))) break;
          if (flow && /[,\]}]/.test(ch)) break;
          if (ch === ":" && (flow || this.pos + 1 === this.source.length || /\s/.test(this.source.charAt(this.pos + 1)))) break;
          this.pos++;
        }
        key += this.source.slice(from, this.pos).trimEnd();
        if (!flow || key === "" || this.peek() !== "\n") break;
        const end = this.pos;
        const folded = this.fold(this.parent);
        if (folded === undefined || /[:#,\[\]{}]/.test(this.peek())) {
          this.pos = end;
          break;
        }
        key += folded;
        from = this.pos;
      }
      if (/^([&*!%@]|[?-](\s|$))/.test(key)) throw new SerdeError("$", "plain key", start);
    }
    if (this.take(":")) return key;
    this.pos = start;
    return undefined;
  }

  inline(flow: boolean, depth: number): void {
    if (depth > 256) throw new SerdeError("$", "shallower YAML", this.pos);
    if (this.peek() === "'" || this.peek() === '"') {
      this.reader.scalar(this.quoted(false, true, this.parent));
      return;
    }
    if (this.peek() === "{" || this.peek() === "[") {
      const map = this.take("{");
      if (!map) this.require("[");
      const end = map ? "}" : "]";
      const keys = new Set<string>();
      if (map) this.reader.beginMap();
      else this.reader.beginArray();
      this.skip(true);
      while (!this.take(end)) {
        if (map) {
          const key = this.key(true);
          if (key === undefined || keys.has(key)) throw new SerdeError("$", "unique YAML key", this.pos);
          this.skip(true);
          keys.add(key);
          this.reader.scalar(key);
        } else {
          if (this.peek() === ",") throw new SerdeError("$", "array element", this.pos);
        }
        this.inline(true, depth + 1);
        this.skip(true);
        if (this.take(end)) break;
        this.require(",");
        this.skip(true);
      }
      this.reader.end();
      return;
    }
    const at = this.pos;
    let s = this.plainLine(flow);
    // A block list cannot open here, and "? " is an explicit key, which this subset does not read.
    if (/^[?-](\s|$)/.test(s)) throw new SerdeError("$", "plain scalar", at);
    while (s !== "" && this.peek() === "\n") {
      const end = this.pos;
      const folded = this.fold(this.parent);
      const next = folded === undefined ? "" : this.plainLine(flow);
      if (next === "") {
        this.pos = end;
        break;
      }
      s += folded + next;
    }
    this.reader.scalar(yamlScalar(s, at));
  }

  // The part of a plain scalar on this line, up to a comment or a flow indicator.
  plainLine(flow: boolean): string {
    const at = this.pos;
    while (this.peek() !== "" && this.peek() !== "\n") {
      if (flow && /[,\]}]/.test(this.peek())) break;
      if (this.peek() === "#" && (at === this.pos || /\s/.test(this.source.charAt(this.pos - 1)))) break;
      if (this.peek() === ":" && /^\s?$/.test(this.source.charAt(this.pos + 1))) throw new SerdeError("$", "plain scalar", this.pos);
      this.pos++;
    }
    return this.source.slice(at, this.pos).trimEnd();
  }

  text(parent: number): string {
    const fold = this.take(">");
    if (!fold) this.require("|");
    let chomp = "", indent = -1;
    for (let i = 0; i < 2; i++) {
      const ch = this.peek();
      if (chomp === "" && (ch === "-" || ch === "+")) chomp = ch;
      else if (indent === -1 && /[1-9]/.test(ch)) indent = Math.max(parent, 0) + Number(ch);
      else break;
      this.pos++;
    }
    this.skip(false);
    if (this.pos < this.source.length) this.require("\n");
    let s = "", pending = "", more = false, blank = 0;
    while (this.pos < this.source.length) {
      const start = this.pos;
      while (this.take(" ")) { /* indentation */ }
      const spaces = this.pos - start;
      // A line of spaces is an empty line unless it reaches past the indentation.
      const bare = this.peek() === "\n" || this.peek() === "";
      if (bare && (indent < 0 || spaces <= indent)) {
        if (indent < 0) blank = Math.max(blank, spaces);
        this.take("\n");
        pending += "\n";
        continue;
      }
      if (spaces <= parent || (indent >= 0 && spaces < indent) || (spaces === 0 && this.marker(start))) {
        this.pos = start;
        break;
      }
      if (indent === -1) {
        if (spaces < blank) throw new SerdeError("$", "indented block text", start);
        indent = spaces;
      }
      const lineStart = start + indent;
      while (this.peek() !== "" && this.peek() !== "\n") this.pos++;
      const deeper = /^[ \t]/.test(this.source.charAt(lineStart));
      if (fold && s !== "" && !more && !deeper && pending !== "") {
        pending = pending.length === 1 ? " " : pending.slice(1);
      }
      s += pending + this.source.slice(lineStart, this.pos);
      more = deeper;
      pending = this.take("\n") || bare ? "\n" : "";
    }
    this.skip(true);
    if (chomp === "+") return s + pending;
    if (chomp === "-" || s === "") return s;
    return s + pending.slice(0, 1);
  }

  child(parent: number, list: boolean, depth: number): void {
    this.parent = parent;
    this.spaces();
    if (this.peek() === "" || this.peek() === "#" || this.peek() === "\n") {
      this.nextLine();
      if (this.pos === this.source.length || this.lineIndent() < parent ||
          (this.lineIndent() === parent && (list || !this.sequence()))) {
        this.reader.scalar(null);
        return;
      }
      return this.block(this.lineIndent(), depth + 1, parent);
    }
    if (this.peek() === "|" || this.peek() === ">") {
      this.reader.scalar(this.text(parent));
      return;
    }
    if (list) return this.block(this.lineIndent(), depth + 1, parent);
    this.inline(false, depth + 1);
    this.nextLine();
  }

  block(indent: number, depth: number, parent: number): void {
    if (depth > 256) throw new SerdeError("$", "shallower YAML", this.pos);
    const list = this.sequence();
    const keys = new Set<string>();
    if (list) this.reader.beginArray();
    while (this.pos < this.source.length && this.lineIndent() === indent) {
      if (list) {
        if (!this.sequence()) break;
        this.pos++;
        this.child(indent, true, depth);
      } else {
        this.parent = parent;
        const key = this.key(false);
        if (key === undefined) {
          if (keys.size !== 0) break;
          // Not a mapping: the node is this scalar, indented against its parent.
          return this.child(parent, false, depth);
        }
        if (keys.has(key)) throw new SerdeError("$", "unique YAML key", this.pos);
        if (keys.size === 0) this.reader.beginMap();
        keys.add(key);
        this.reader.scalar(key);
        this.child(indent, false, depth);
      }
    }
    this.reader.end();
  }

  document(): TokenReader {
    this.skip(true);
    if (this.source.slice(this.pos, this.pos + 3) === "---" && (this.pos + 3 === this.source.length || /\s/.test(this.source.charAt(this.pos + 3)))) {
      this.pos += 3;
      this.skip(true);
    }
    // A document end marker with no content before it is an empty document (null), not the text "...".
    const ended = this.source.slice(this.pos, this.pos + 3) === "..." &&
      (this.pos + 3 === this.source.length || /\s/.test(this.source.charAt(this.pos + 3)));
    if (this.peek() === "" || ended) this.reader.scalar(null);
    else this.block(this.lineIndent(), 0, -1);
    if (this.source.slice(this.pos, this.pos + 3) === "...") {
      this.pos += 3;
      this.nextLine();
    }
    if (this.pos !== this.source.length) throw new SerdeError("$", "consistent YAML indentation", this.pos);
    return this.reader;
  }
}

export function yamlReader(input: string): TokenReader {
  const doc = new Yaml(normalizeLines(input).replaceAll("\r", "\n"));
  return doc.document();
}

function quote(s: string): string {
  // JSON basic-string escapes are valid in TOML apart from surrogate escapes.
  // DEL must be escaped in TOML even though JSON permits it literally.
  for (let i = 0; i < s.length; i++) {
    const cp = s.codePointAt(i)!;
    if (cp >= 0xd800 && cp <= 0xdfff) throw new SerdeError("$", "Unicode scalar", i);
    if (cp > 0xffff) i++;
  }
  return JSON.stringify(s).replaceAll("\x7f", "\\u007f");
}

// Inline tables preserve nested arrays and mixed scalar/table arrays without
// buffering or sorting fields. At the document root, one assignment per line.
export class TomlWriter implements SerdeWriter<string> {
  private output = "";
  private stack: string[] = [];
  private first = true;

  private prefix(): void {
    if (this.stack.length === 0) failSerde("$", "TOML table root", 0);
    if (this.stack[this.stack.length - 1] === "[") {
      if (!this.first) this.output += ", ";
      this.first = false;
    }
  }
  writeNull(): void { failSerde("$", "non-null TOML value", this.output.length); }
  writeBool(v: boolean): void { this.prefix(); this.output += v ? "true" : "false"; }
  writeFloat(v: number, _bits: 32 | 64): void {
    this.prefix();
    if (Number.isNaN(v)) this.output += "nan";
    else if (!Number.isFinite(v)) this.output += v < 0 ? "-inf" : "inf";
    else if (v === 0 && 1 / v < 0) this.output += "-0.0";
    else {
      const repr = String(v);
      this.output += repr;
      if (Number.isInteger(v) && !Number.isSafeInteger(v) && !repr.includes("e")) this.output += ".0";
    }
  }
  writeInteger(v: number, bits: 8 | 16 | 32, signed: boolean): void;
  writeInteger(v: bigint, bits?: 64, signed?: boolean): void;
  writeInteger(v: number | bigint): void {
    this.prefix();
    if (typeof v === "bigint" && BigInt.asIntN(64, v) !== v) failSerde("$", "signed 64-bit integer", this.output.length);
    this.output += v.toString();
  }
  writeString(v: string): void { this.prefix(); this.output += quote(v); }
  writeBytes(v: Uint8Array): void { this.writeString(base64(v)); }
  beginArray(size: number): void {
    this.prefix();
    this.output += "[";
    this.stack.push("[");
    this.first = true;
  }
  endArray(): void { this.stack.pop(); this.output += "]"; this.first = false; }
  beginMap(size: number): void {
    if (this.stack.length > 0) { this.prefix(); this.output += "{"; }
    this.stack.push("{");
    this.first = true;
  }
  writeKey(key: string): void {
    if (!this.first) this.output += this.stack.length === 1 ? "\n" : ", ";
    this.first = false;
    this.output += (/^[a-zA-Z0-9_-]+$/.test(key) ? key : quote(key)) + " = ";
  }
  endMap(): void {
    this.stack.pop();
    if (this.stack.length > 0) this.output += "}";
    this.first = false;
  }
  finish(): string { return this.output; }
}

export function tomlWriter(): TomlWriter { return new TomlWriter(); }
