// Named parameters (`:name`) rewritten to a dialect's placeholders.

import { isOp, tokenize } from "./lexer.js";
import type { Dialect } from "../core/values.js";

/** SQL in a dialect's placeholder form plus the parameter bound to each placeholder. */
export interface PlaceholderSql {
  readonly sql: string;
  /** sqlite / mysql: the name for each `?` in order (a name used twice appears twice); pg: the name for `$i` at i - 1. */
  readonly names: readonly string[];
}

/** Consume one opaque SQL token before considering parameters. */
export function rewriteNamed(text: string, dialect: Dialect): PlaceholderSql {
  const pg = dialect === "pg", mysql = dialect === "mysql";
  const quotes = pg ? "'\"" : mysql ? "'\"`" : "'\"`[";
  const names: string[] = [], out: string[] = [];
  const positions = new Map<string, number>();
  let i = 0, start = 0;
  while (i < text.length) {
    const c = text.charAt(i++), next = text.charAt(i);
    if (quotes.includes(c)) {
      const end = c === "[" ? "]" : c;
      const escape = mysql ? c !== "`" : pg && c === "'" && /^[Ee]$/.test(text.charAt(i - 2)) && !/[\w$\u0080-\uffff]/.test(text.charAt(i - 3));
      while (i < text.length) {
        const ch = text.charAt(i++);
        if (escape && ch === "\\") i++;
        else if (ch === end) {
          if (c === "[" || text.charAt(i) !== end) break;
          i++;
        }
      }
    } else if ((mysql && c === "#") || (c === "-" && next === "-" && (!mysql || text.charCodeAt(i + 1) <= 32))) {
      while (i < text.length && text.charAt(i) !== "\n" && !(pg && text.charAt(i) === "\r")) i++;
    } else if (c === "/" && next === "*") {
      i++;
      for (let depth = 1; depth && i < text.length;) {
        const pair = text.slice(i, i + 2);
        if (pg && pair === "/*") { depth++; i += 2; }
        else if (pair === "*/") { depth--; i += 2; }
        else i++;
      }
    } else if (pg && c === "$" && !/[\w$\u0080-\uffff]/.test(text.charAt(i - 2))) {
      const tag = /^\$(?:[a-zA-Z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/.exec(text.slice(i - 1))?.[0];
      if (tag === undefined) continue;
      const end = text.indexOf(tag, i - 1 + tag.length);
      i = end < 0 ? text.length : end + tag.length;
    } else if (c === ":" && next === ":") i++;
    // pg: glued to a name or number, `:` is the middle of an array slice (`a[lo:hi]`)
    else if (c === ":" && /[a-zA-Z_]/.test(next) && !(pg && /[\w\u0080-\uffff]/.test(text.charAt(i - 2)))) {
      out.push(text.slice(start, i - 1));
      const from = i;
      while (/\w/.test(text.charAt(i))) i++;
      const name = text.slice(from, i);
      let n = positions.get(name);
      if (n === undefined) {
        n = names.push(name);
        if (pg) positions.set(name, n);
      }
      out.push(pg ? "$" + n : "?");
      start = i;
    }
  }
  return { sql: out.join("") + text.slice(start), names };
}

/** The statements of a PostgreSQL script (split at `;` outside strings, comments and `$$` bodies). */
export function pgStatements(script: string): string[] {
  const out: string[] = [];
  let from = 0, any = false, previous = "";
  for (const t of tokenize(script, "pg")) {
    // the `;` of a `BEGIN ATOMIC … END` body end no statement: such a script goes as one
    if (previous === "begin" && t.value === "atomic") return [script];
    previous = t.value;
    if (!isOp(t, ";")) any = true;
    else {
      if (any) out.push(script.slice(from, t.start));
      from = t.end;
      any = false;
    }
  }
  if (any) out.push(script.slice(from));
  return out;
}
