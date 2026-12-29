// A small SQLite tokenizer for the generator and the migrations (migration-check.ts): enough to find
// `:name` parameters, statement boundaries, result-column lists and the contexts parameter types are inferred from. Offsets are into the text given.
import type { Dialect } from "../core/values.js";

/**
 * word: a bare identifier or keyword (`value` lower-cased); qident: a quoted identifier (`value` unquoted);
 * param: `:name` (`value` = name); badparam: `?`, `?1`, `$x`, `@x`; op: punctuation (`value` = text).
 */
export type TokenKind = "word" | "qident" | "string" | "blob" | "number" | "param" | "badparam" | "op";

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly value: string;
  start: number;
  end: number;
}

const isIdentStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c > 127;
const isIdentPart = (c: number): boolean => isIdentStart(c) || (c >= 48 && c <= 57) || c === 36;
const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isAsciiIdentStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isHexOrUnderscore = (c: number): boolean => isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102) || c === 95;

const OPS3: readonly string[] = ["->>"];
const OPS2: readonly string[] = ["::", "||", "<=", ">=", "<>", "!=", "==", "<<", ">>", "->"];

const DOLLAR_QUOTE = /^\$(?:[a-zA-Z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/;

/** Thrown for an unterminated string, quoted identifier or comment. */
export class LexError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(message);
    this.name = "LexError";
    this.offset = offset;
  }
}

/** Offsets of a -- comment and the number of SQL tokens before it. */
export interface LineComment { start: number; end: number; token: number }

/**
 * Tokens of `text` (comments and whitespace dropped). Strings, quoted names and comments end where rewriteNamed (../sql.ts)
 * ends them in the same dialect.
 */
export function tokenize(text: string, dialect: Dialect = "sqlite", lineComments?: LineComment[]): Token[] {
  const pg = dialect === "pg", mysql = dialect === "mysql";
  const out: Token[] = [];
  let i = 0;
  const n = text.length;
  const quoted = (close: string, kind: TokenKind, escape = false): void => {
    const start = i;
    let j = i + 1;
    let value = "";
    for (;;) {
      if (j >= n) throw new LexError(kind === "string" ? "unterminated string literal" : "unterminated quoted identifier", start);
      const c = text.charAt(j);
      if (escape && c === "\\" && j + 1 < n) {
        value += text.charAt(j + 1);
        j += 2;
        continue;
      }
      if (c === close) {
        if (close !== "]" && text.charAt(j + 1) === close) {
          value += close;
          j += 2;
          continue;
        }
        j++;
        break;
      }
      value += c;
      j++;
    }
    out.push({ kind, text: text.slice(start, j), value, start, end: j });
    i = j;
  };
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 0xfeff) {
      i++;
    } else if ((mysql && c === 35) || (c === 45 && text.charCodeAt(i + 1) === 45 && (!mysql || i + 2 >= n || text.charCodeAt(i + 2) <= 32))) {
      const e = text.indexOf("\n", i);
      if (lineComments !== undefined && c === 45) lineComments.push({ start: i, end: e < 0 ? n : e, token: out.length });
      i = e < 0 ? n : e + 1;
    } else if (c === 47 && text.charCodeAt(i + 1) === 42) {
      const start = i;
      i += 2;
      for (let depth = 1; depth > 0;) {
        const end = text.indexOf("*/", i), inner = pg ? text.indexOf("/*", i) : -1;
        if (end < 0) throw new LexError("unterminated /* comment", start);
        const opens = inner >= 0 && inner < end;
        depth += opens ? 1 : -1;
        i = (opens ? inner : end) + 2;
      }
    } else if (pg && c === 36 && DOLLAR_QUOTE.test(text.slice(i))) {
      const tag = DOLLAR_QUOTE.exec(text.slice(i))![0], from = i + tag.length, end = text.indexOf(tag, from);
      if (end < 0) throw new LexError("unterminated string literal", i);
      out.push({ kind: "string", text: text.slice(i, end + tag.length), value: text.slice(from, end), start: i, end: end + tag.length });
      i = end + tag.length;
    } else if (pg && (c === 69 || c === 101) && text.charCodeAt(i + 1) === 39) {
      const start = i++;
      quoted("'", "string", true);
      const t = out.pop()!;
      out.push({ kind: "string", text: text.slice(start, t.end), value: t.value, start, end: t.end });
    } else if (c === 39) {
      quoted("'", "string", mysql);
    } else if (c === 34) {
      quoted('"', "qident", mysql);
    } else if (c === 96) {
      quoted("`", "qident");
    } else if (c === 91 && dialect === "sqlite") {
      quoted("]", "qident");
    } else if ((c === 120 || c === 88) && text.charCodeAt(i + 1) === 39) {
      const start = i;
      i++;
      quoted("'", "string");
      const t: Token | undefined = out.pop();
      if (t !== undefined) out.push({ kind: "blob", text: text.slice(start, t.end), value: t.value, start, end: t.end });
    } else if (isDigit(c) || (c === 46 && isDigit(text.charCodeAt(i + 1)))) {
      const start = i;
      const next = text.charAt(i + 1);
      if (c === 48 && (next === "x" || next === "X")) {
        i += 2;
        while (i < n && isHexOrUnderscore(text.charCodeAt(i))) i++;
      } else {
        while (i < n && (isDigit(text.charCodeAt(i)) || text.charCodeAt(i) === 95)) i++;
        if (text.charAt(i) === ".") {
          i++;
          while (i < n && (isDigit(text.charCodeAt(i)) || text.charCodeAt(i) === 95)) i++;
        }
        const e = text.charAt(i);
        if (e === "e" || e === "E") {
          let j = i + 1;
          const sign = text.charAt(j);
          if (sign === "+" || sign === "-") j++;
          if (isDigit(text.charCodeAt(j))) {
            i = j;
            while (i < n && isDigit(text.charCodeAt(i))) i++;
          }
        }
      }
      const t = text.slice(start, i);
      out.push({ kind: "number", text: t, value: t, start, end: i });
    } else if (isIdentStart(c)) {
      const start = i;
      while (i < n && isIdentPart(text.charCodeAt(i))) i++;
      const t = text.slice(start, i);
      out.push({ kind: "word", text: t, value: t.toLowerCase(), start, end: i });
    } else if (c === 58 && isAsciiIdentStart(text.charCodeAt(i + 1))) {
      // the same `:name` the core's rewriteNamed (src/sql.ts) recognises: ASCII letters, digits, `_`
      const start = i;
      i++;
      while (i < n && (isAsciiIdentStart(text.charCodeAt(i)) || isDigit(text.charCodeAt(i)))) i++;
      out.push({ kind: "param", text: text.slice(start, i), value: text.slice(start + 1, i), start, end: i });
    } else if ((c === 63 && !pg) || ((c === 36 || c === 64) && isIdentStart(text.charCodeAt(i + 1))) || (c === 36 && isDigit(text.charCodeAt(i + 1)))) {
      const start = i;
      i++;
      while (i < n && isIdentPart(text.charCodeAt(i))) i++;
      const t = text.slice(start, i);
      out.push({ kind: "badparam", text: t, value: t, start, end: i });
    } else {
      const start = i;
      const three = text.slice(i, i + 3);
      const two = text.slice(i, i + 2);
      const t = OPS3.includes(three) ? three : OPS2.includes(two) ? two : text.charAt(i);
      i += t.length;
      out.push({ kind: "op", text: t, value: t, start, end: i });
    }
  }
  return out;
}

/** `tokens[i]`, or undefined outside the list (negative indices included). */
export function at(tokens: readonly Token[], i: number): Token | undefined {
  return i >= 0 && i < tokens.length ? tokens[i] : undefined;
}

/** The token is one of the keywords `kw` (a bare word). */
export function isKw(t: Token | undefined, ...kw: string[]): boolean {
  return t !== undefined && t.kind === "word" && kw.includes(t.value);
}

export function isOp(t: Token | undefined, ...ops: string[]): boolean {
  return t !== undefined && t.kind === "op" && ops.includes(t.value);
}

/** An identifier: a bare word or a quoted identifier. */
export function isName(t: Token | undefined): boolean {
  return t !== undefined && (t.kind === "word" || t.kind === "qident");
}

export interface Statement {
  readonly tokens: Token[];
  readonly start: number;
  readonly end: number;
}

/**
 * Splits tokens into statements at `;`. A CREATE TRIGGER goes on until `; END ;`, as sqlite3_complete() has it: names such as `end`
 * and the END of a CASE do not close its body. Returns the non-empty statements.
 */
export function splitStatements(tokens: readonly Token[]): Statement[] {
  const out: Statement[] = [];
  let cur: Token[] = [];
  const flush = (): void => {
    const first = at(cur, 0);
    const last = at(cur, cur.length - 1);
    if (first !== undefined && last !== undefined) out.push({ tokens: cur, start: first.start, end: last.end });
    cur = [];
  };
  for (const t of tokens) {
    if (isOp(t, ";")) {
      if (cur.length === 0) continue;
      const n = cur.length;
      if (!isTrigger(cur) || (isKw(at(cur, n - 1), "end") && isOp(at(cur, n - 2), ";"))) {
        flush();
        continue;
      }
    }
    cur.push(t);
  }
  flush();
  return out;
}

function isTrigger(tokens: readonly Token[]): boolean {
  return isKw(at(tokens, 0), "create") && isKw(at(tokens, isKw(at(tokens, 1), "temp", "temporary") ? 2 : 1), "trigger");
}

/** Index of the token after the parenthesised group opening at `i` (tokens[i] is `(`). */
export function skipParens(tokens: readonly Token[], i: number): number {
  let depth = 0;
  for (let j = i; j < tokens.length; j++) {
    const t = at(tokens, j);
    if (isOp(t, "(")) depth++;
    else if (isOp(t, ")")) {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return tokens.length;
}

/** A token range `[start, end)`. */
export type Range = readonly [number, number];

/** Splits `tokens[from, to)` at top-level commas. */
export function splitCommas(tokens: readonly Token[], from: number, to: number): Range[] {
  const parts: Range[] = [];
  let depth = 0;
  let s = from;
  for (let j = from; j < to; j++) {
    const t = at(tokens, j);
    if (isOp(t, "(", "[")) depth++;
    else if (isOp(t, ")", "]")) depth--;
    else if (isKw(t, "case")) depth++;
    else if (isKw(t, "end") && depth > 0) depth--;
    else if (depth === 0 && isOp(t, ",")) {
      parts.push([s, j]);
      s = j + 1;
    }
  }
  if (s < to || parts.length > 0) parts.push([s, to]);
  return parts;
}
