// JSON5 and .env keep the source spelling of keys and values separate from
// schema decisions. In particular an .env value is a string until the typed
// reader asks for a number or a boolean.
import { failSerde, JsonStringWriter, SerdeError, TokenReader } from "./serde-cursor.js";

export function json5Writer(): JsonStringWriter {
  return new JsonStringWriter(false);
}

// Convert a UTF-16 parser position only on the failure path.
function syntaxError(text: string, path: string, expected: string, pos: number): SerdeError {
  return new SerdeError(path, expected, new TextEncoder().encode(text.slice(0, pos)).length);
}

function lineBreak(ch: string): boolean {
  return ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";
}

class Json5Parser {
  private input: string;
  private pos = 0;
  private tokens = new TokenReader();

  constructor(input: string) { this.input = input; }

  private fail(expected: string): never {
    throw syntaxError(this.input, "$", expected, this.pos);
  }

  // Return the next non-trivia character without consuming it.
  private peek(): string {
    const s = this.input;
    while (this.pos < s.length) {
      const ch = s.charAt(this.pos);
      if (ch.trim() === "") {
        this.pos++;
      } else if (s.startsWith("//", this.pos)) {
        this.pos += 2;
        while (this.pos < s.length && !lineBreak(s.charAt(this.pos))) this.pos++;
      } else if (s.startsWith("/*", this.pos)) {
        const end = s.indexOf("*/", this.pos + 2);
        if (end === -1) this.fail("closing */");
        this.pos = end + 2;
      } else {
        return ch;
      }
    }
    return "";
  }

  private hexEscape(width: number): string {
    const hex = this.input.slice(this.pos, this.pos + width);
    if (hex.length !== width || !/^[a-fA-F0-9]+$/.test(hex)) this.fail("hexadecimal escape");
    this.pos += width;
    return String.fromCharCode(parseInt(hex, 16));
  }

  private quoted(quote: string): string {
    const s = this.input;
    this.pos++;
    let start = this.pos;
    let value = "";
    while (this.pos < s.length) {
      const c = s.charAt(this.pos++);
      if (c === quote) return value + s.slice(start, this.pos - 1);
      if (c === "\n" || c === "\r") this.fail("escaped line break");
      if (c !== "\\") continue;
      value += s.slice(start, this.pos - 1);
      if (this.pos === s.length) this.fail("string escape");
      const esc = s.charAt(this.pos++);
      if (lineBreak(esc)) {
        if (esc === "\r" && s.charAt(this.pos) === "\n") this.pos++;
      } else if (esc === "u") value += this.hexEscape(4);
      else if (esc === "x") value += this.hexEscape(2);
      else if (esc === "b") value += "\b";
      else if (esc === "f") value += "\f";
      else if (esc === "n") value += "\n";
      else if (esc === "r") value += "\r";
      else if (esc === "t") value += "\t";
      else if (esc === "v") value += "\v";
      else if (esc === "0" && !/[0-9]/.test(s.charAt(this.pos))) value += "\0";
      else if (/[0-9]/.test(esc)) this.fail("non-octal escape");
      else value += esc;
      start = this.pos;
    }
    return this.fail("closing quote");
  }

  private key(): string {
    const first = this.peek();
    if (first === "'" || first === '"') return this.quoted(first);
    const s = this.input;
    let start = this.pos;
    let key = "";
    while (this.pos < s.length) {
      const ch = s.charAt(this.pos);
      if (ch === ":" || ch === "/" || ch.trim() === "") break;
      if (ch === "\\") {
        key += s.slice(start, this.pos);
        if (s.charAt(this.pos + 1) !== "u") this.fail("Unicode escape");
        this.pos += 2;
        key += this.hexEscape(4);
        start = this.pos;
      } else this.pos++;
    }
    key += s.slice(start, this.pos);
    if (!/^[$_\p{ID_Start}][$_\u200C\u200D\p{ID_Continue}]*$/u.test(key)) this.fail("identifier");
    return key;
  }

  private scalar(): void {
    const start = this.pos;
    while (this.pos < this.input.length) {
      const ch = this.input.charAt(this.pos);
      if (ch === "," || ch === "}" || ch === "]" || ch === "/" || ch.trim() === "") break;
      this.pos++;
    }
    const word = this.input.slice(start, this.pos);
    if (word === "null") this.tokens.scalar(null);
    else if (word === "true" || word === "false") this.tokens.scalar(word === "true");
    else if (/^[+-]?0[xX][a-fA-F0-9]+$/.test(word)) this.tokens.scalar(parseInt(word, 16));
    else if (/^[+-]?(?:Infinity|NaN|(?:(?:0|[1-9][0-9]*)(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)$/.test(word)) {
      this.tokens.scalar(Number(word));
    } else this.fail("JSON5 value");
  }

  private value(depth: number): void {
    if (depth > 512) this.fail("shallower JSON5 value");
    const ch = this.peek();
    if (ch === "'" || ch === '"') {
      this.tokens.scalar(this.quoted(ch));
      return;
    }
    if (ch !== "[" && ch !== "{") {
      this.scalar();
      return;
    }
    this.pos++;
    const map = ch === "{";
    const close = map ? "}" : "]";
    if (map) this.tokens.beginMap();
    else this.tokens.beginArray();
    while (this.peek() !== close) {
      if (map) {
        this.tokens.scalar(this.key());
        if (this.peek() !== ":") this.fail(":");
        this.pos++;
      }
      this.value(depth + 1);
      if (this.peek() === close) break;
      if (this.input.charAt(this.pos) !== ",") this.fail("comma or " + close);
      this.pos++;
    }
    this.pos++;
    this.tokens.end();
  }

  parse(): TokenReader {
    this.value(0);
    if (this.peek() !== "") this.fail("end of input");
    return this.tokens;
  }
}

export function json5Reader(input: string): TokenReader {
  return new Json5Parser(input).parse();
}

export class DotenvReader extends TokenReader {
  override readBool(): boolean {
    const at = this.saveMark();
    const value = this.readString();
    if (value === "true" || value === "false") return value === "true";
    return failSerde("$", "true or false", at);
  }

  override readF64(): number {
    const at = this.saveMark();
    const value = this.readString();
    if (/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(value)) {
      const n = Number(value);
      if (Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n))) return n;
    }
    return failSerde("$", "safe decimal number", at);
  }
}

function horizontal(c: string): boolean {
  return c === " " || c === "\t";
}

export function dotenvReader(input: string): DotenvReader {
  const tokens = new DotenvReader();
  tokens.beginMap();
  let pos = 0;
  while (pos < input.length) {
    const c = input.charAt(pos);
    if (c === "#") {
      while (pos < input.length && !lineBreak(input.charAt(pos))) pos++;
      continue;
    }
    if (c.trim() === "") {
      pos++;
      continue;
    }
    if (input.startsWith("export", pos) && horizontal(input.charAt(pos + 6))) {
      pos += 6;
      while (horizontal(input.charAt(pos))) pos++;
    }
    const start = pos;
    while (pos < input.length && /[A-Za-z0-9_]/.test(input.charAt(pos))) pos++;
    const key = input.slice(start, pos);
    if (!/^[A-Za-z_]/.test(key)) throw syntaxError(input, "$", "environment variable name", start);
    while (horizontal(input.charAt(pos))) pos++;
    if (input.charAt(pos) !== "=") throw syntaxError(input, "$." + key, "=", pos);
    pos++;
    while (horizontal(input.charAt(pos))) pos++;
    const quote = input.charAt(pos);
    let value = "";
    if (quote === '"' || quote === "'") {
      pos++;
      let run = pos;
      while (pos < input.length && input.charAt(pos) !== quote) {
        if (input.charAt(pos) === "\\" && pos + 1 < input.length) {
          value += input.slice(run, pos);
          const esc = input.charAt(pos + 1);
          if (esc === quote || esc === "\\") value += esc;
          else if (quote === '"' && esc === "n") value += "\n";
          else if (quote === '"' && esc === "r") value += "\r";
          else if (quote === '"' && esc === "t") value += "\t";
          else value += "\\" + esc;
          pos += 2;
          run = pos;
        } else pos++;
      }
      if (pos === input.length) throw syntaxError(input, "$." + key, "closing quote", pos);
      value += input.slice(run, pos);
      pos++;
      while (horizontal(input.charAt(pos))) pos++;
      if (pos < input.length && input.charAt(pos) !== "#" && !lineBreak(input.charAt(pos))) {
        throw syntaxError(input, "$." + key, "end of line", pos);
      }
    } else {
      const begin = pos;
      while (pos < input.length && !lineBreak(input.charAt(pos)) && input.charAt(pos) !== "#") pos++;
      value = input.slice(begin, pos).trim();
    }
    tokens.scalar(key);
    tokens.scalar(value);
  }
  tokens.end();
  return tokens;
}
