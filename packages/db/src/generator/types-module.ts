// The `types` module: the exported types that `"col: T"` aliases and `-- param: p T` name. The rule
// is about how a type is WRITTEN, so only the module's syntax is read (a small scanner, no type checker):
//
//   brand   `export type T = P` or `export type T = P & …` where P is number / string / boolean / Date / Uint8Array (no
//           type arguments, parentheses allowed) and no other member of the intersection is one of those. Read with P's
//           reader and cast (`r.int(0) as UserId`).
//   JSON    every other exported interface or type alias (object types, arrays, unions, …). Read as text and decoded with
//           `JSON.parse(text) as T` (the native typed parse, validated against T).
//
// Exported classes, enums, generic types and types re-exported from other modules cannot be used (an error names them when
// a query does). Only top-level statements count; a namespace's or `declare module`'s members are not the module's exports.

export type BrandBase = "number" | "bigint" | "string" | "boolean" | "Date" | "Uint8Array";

export type TypeInfo =
  | { readonly kind: "brand"; readonly base: BrandBase }
  | { readonly kind: "json" }
  | { readonly kind: "unsupported"; readonly why: string };

type TsKind = "id" | "str" | "num" | "tmpl" | "regex" | "punct";

interface TsToken {
  readonly kind: TsKind;
  readonly text: string;
  /** A line break comes before the token. */
  readonly nl: boolean;
}

const isIdStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c > 127;
const isIdPart = (c: number): boolean => isIdStart(c) || (c >= 48 && c <= 57);

/** After these words a `/` starts a regular expression, not a division. */
const REGEX_AFTER_WORD: ReadonlySet<string> = new Set([
  "return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "instanceof", "yield", "await",
]);

/** Tokens of a TS module: comments dropped; strings, template literals and regular expressions are single tokens. */
function scanTs(text: string): TsToken[] {
  const out: TsToken[] = [];
  const n = text.length;
  let i = 0;
  let nl = false;
  const push = (kind: TsKind, start: number): void => {
    out.push({ kind, text: text.slice(start, i), nl });
    nl = false;
  };
  const skipString = (q: number): void => {
    i++;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 92) i += 2;
      else if (c === q) {
        i++;
        return;
      } else if (c === 10) return;
      else i++;
    }
  };
  // a template literal; `${ … }` is skipped as code (strings, comments, nested templates and braces inside it)
  const skipTemplate = (): void => {
    i++;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 92) i += 2;
      else if (c === 96) {
        i++;
        return;
      } else if (c === 36 && text.charCodeAt(i + 1) === 123) {
        i += 2;
        skipCode();
      } else i++;
    }
  };
  // code up to (and including) the `}` that closes the enclosing `${`
  const skipCode = (): void => {
    let depth = 0;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 39 || c === 34) skipString(c);
      else if (c === 96) skipTemplate();
      else if (c === 47 && text.charCodeAt(i + 1) === 47) skipLine();
      else if (c === 47 && text.charCodeAt(i + 1) === 42) skipBlock();
      else if (c === 123) {
        depth++;
        i++;
      } else if (c === 125) {
        i++;
        if (depth === 0) return;
        depth--;
      } else i++;
    }
  };
  const skipLine = (): void => {
    while (i < n && text.charCodeAt(i) !== 10) i++;
  };
  const skipBlock = (): void => {
    const e = text.indexOf("*/", i + 2);
    const end = e < 0 ? n : e + 2;
    if (text.slice(i, end).includes("\n")) nl = true;
    i = end;
  };
  const regexAllowed = (): boolean => {
    const prev: TsToken | undefined = out[out.length - 1];
    if (prev === undefined) return true;
    if (prev.kind === "id") return REGEX_AFTER_WORD.has(prev.text);
    if (prev.kind === "punct") return prev.text !== ")" && prev.text !== "]" && prev.text !== "}";
    return false;
  };
  while (i < n) {
    const c = text.charCodeAt(i);
    const start = i;
    if (c === 10) {
      nl = true;
      i++;
    } else if (c === 32 || c === 9 || c === 13 || c === 12 || c === 11 || c === 0xfeff || c === 0xa0) {
      i++;
    } else if (c === 47 && text.charCodeAt(i + 1) === 47) {
      skipLine();
    } else if (c === 47 && text.charCodeAt(i + 1) === 42) {
      skipBlock();
    } else if (c === 39 || c === 34) {
      skipString(c);
      push("str", start);
    } else if (c === 96) {
      skipTemplate();
      push("tmpl", start);
    } else if (c === 47 && regexAllowed()) {
      i++;
      let cls = false;
      while (i < n) {
        const d = text.charCodeAt(i);
        if (d === 10) break;
        if (d === 92) i += 2;
        else if (d === 91) {
          cls = true;
          i++;
        } else if (d === 93) {
          cls = false;
          i++;
        } else if (d === 47 && !cls) {
          i++;
          break;
        } else i++;
      }
      while (i < n && isIdPart(text.charCodeAt(i))) i++;
      push("regex", start);
    } else if (isIdStart(c) || c === 92) {
      i++;
      while (i < n && (isIdPart(text.charCodeAt(i)) || text.charCodeAt(i) === 92)) i++;
      push("id", start);
    } else if (c >= 48 && c <= 57) {
      i++;
      while (i < n && (isIdPart(text.charCodeAt(i)) || text.charCodeAt(i) === 46)) i++;
      push("num", start);
    } else if (c === 61 && text.charCodeAt(i + 1) === 62) {
      i += 2;
      push("punct", start);
    } else if (c === 46 && text.charCodeAt(i + 1) === 46 && text.charCodeAt(i + 2) === 46) {
      i += 3;
      push("punct", start);
    } else {
      i++;
      push("punct", start);
    }
  }
  return out;
}

const isId = (t: TsToken | undefined, word: string): boolean => t !== undefined && t.kind === "id" && t.text === word;
const isPunct = (t: TsToken | undefined, p: string): boolean => t !== undefined && t.kind === "punct" && t.text === p;

/** A word that starts a new top-level statement when it begins a line (automatic semicolon insertion for our purposes). */
const STATEMENT_START: ReadonlySet<string> = new Set([
  "export", "import", "type", "interface", "class", "enum", "declare", "abstract", "const", "let", "var", "function", "namespace",
  "module", "async", "if", "for", "while", "do", "switch", "try", "throw", "return",
]);

/** After these a type or expression continues on the next line. */
const CONTINUES: ReadonlySet<string> = new Set(["=", "|", "&", ",", ":", "?", "=>", "<", ".", "(", "[", "{"]);

/** Top-level statements: split at `;` and at a line that starts with a statement keyword, both at bracket depth 0. */
function statements(tokens: readonly TsToken[]): TsToken[][] {
  const out: TsToken[][] = [];
  let cur: TsToken[] = [];
  let depth = 0;
  for (const t of tokens) {
    if (depth === 0 && cur.length > 0 && t.nl && t.kind === "id" && STATEMENT_START.has(t.text)) {
      const prev: TsToken | undefined = cur[cur.length - 1];
      const continues = prev !== undefined && prev.kind === "punct" && CONTINUES.has(prev.text);
      if (!continues) {
        out.push(cur);
        cur = [];
      }
    }
    if (depth === 0 && isPunct(t, ";")) {
      if (cur.length > 0) out.push(cur);
      cur = [];
      continue;
    }
    if (t.kind === "punct") {
      if (t.text === "(" || t.text === "[" || t.text === "{") depth++;
      else if (t.text === ")" || t.text === "]" || t.text === "}") depth = Math.max(0, depth - 1);
    }
    cur.push(t);
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

/** Index after the bracket group that opens at `i` (`(`, `[`, `{` or `<`; `<` … `>` counts only angle brackets inside). */
function closeOf(toks: readonly TsToken[], i: number): number {
  let depth = 0;
  for (let j = i; j < toks.length; j++) {
    const t = toks[j];
    if (t === undefined || t.kind !== "punct") continue;
    if (t.text === "(" || t.text === "[" || t.text === "{" || t.text === "<") depth++;
    else if (t.text === ")" || t.text === "]" || t.text === "}" || t.text === ">") {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return toks.length;
}

/** Splits a type at bracket depth 0 on `op` (`|` or `&`); a leading `op` is dropped. */
function splitTop(toks: readonly TsToken[], op: string): TsToken[][] {
  const parts: TsToken[][] = [];
  let cur: TsToken[] = [];
  let depth = 0;
  for (let j = 0; j < toks.length; j++) {
    const t = toks[j];
    if (t === undefined) continue;
    if (t.kind === "punct") {
      if (t.text === "(" || t.text === "[" || t.text === "{" || t.text === "<") depth++;
      else if (t.text === ")" || t.text === "]" || t.text === "}" || t.text === ">") depth--;
      else if (depth === 0 && t.text === op) {
        if (j > 0) parts.push(cur);
        cur = [];
        continue;
      }
    }
    cur.push(t);
  }
  parts.push(cur);
  return parts;
}

/** `( T )` around the whole type, repeatedly. */
function stripParens(toks: readonly TsToken[]): readonly TsToken[] {
  let t = toks;
  while (t.length >= 2 && isPunct(t[0], "(") && closeOf(t, 0) === t.length) t = t.slice(1, -1);
  return t;
}

/** The brand base a type written as `number` / `string` / `boolean` / `Date` / `Uint8Array` (parentheses allowed) names. */
function baseOf(toks: readonly TsToken[]): BrandBase | null {
  const t = stripParens(toks);
  const only: TsToken | undefined = t[0];
  if (t.length !== 1 || only === undefined || only.kind !== "id") return null;
  switch (only.text) {
    case "number":
      return "number";
    case "bigint":
      return "bigint";
    case "string":
      return "string";
    case "boolean":
      return "boolean";
    case "Date":
      return "Date";
    case "Uint8Array":
      return "Uint8Array";
    default:
      return null;
  }
}

/** Whether a type has a function / constructor arrow or a conditional at depth 0 (then it is neither a brand nor an intersection). */
function hasTopLevel(toks: readonly TsToken[], ...marks: string[]): boolean {
  let depth = 0;
  for (const t of toks) {
    if (t.kind === "punct") {
      if (t.text === "(" || t.text === "[" || t.text === "{" || t.text === "<") depth++;
      else if (t.text === ")" || t.text === "]" || t.text === "}" || t.text === ">") depth--;
      else if (depth === 0 && marks.includes(t.text)) return true;
    } else if (depth === 0 && t.kind === "id" && marks.includes(t.text)) return true;
  }
  return false;
}

/** The class of a type alias's right-hand side. */
function classifyAlias(rhs: readonly TsToken[]): TypeInfo {
  const t = stripParens(rhs);
  const direct = baseOf(t);
  if (direct !== null) return { kind: "brand", base: direct };
  if (hasTopLevel(t, "=>", "?", "extends")) return { kind: "json" };
  if (splitTop(t, "|").length > 1) return { kind: "json" };
  const members = splitTop(t, "&");
  if (members.length > 1) {
    const bases: BrandBase[] = [];
    for (const m of members) {
      const b = baseOf(m);
      if (b !== null) bases.push(b);
    }
    const first: BrandBase | undefined = bases[0];
    if (bases.length === 1 && first !== undefined) return { kind: "brand", base: first };
    if (bases.length > 1) return { kind: "unsupported", why: "it intersects more than one primitive type" };
  }
  return { kind: "json" };
}

const GENERIC: TypeInfo = { kind: "unsupported", why: "it is generic" };

/** A declaration statement: its name, whether it is exported, and its class. */
interface Declared {
  readonly name: string;
  readonly exported: boolean;
  readonly info: TypeInfo;
}

/** A `type` / `interface` / `class` / `enum` declaration (with `export` / `export default` / `declare` / `abstract` / `const`). */
function declaration(st: readonly TsToken[]): Declared | null {
  let i = 0;
  let exported = false;
  if (isId(st[i], "export")) {
    exported = true;
    i++;
    if (isId(st[i], "default")) { // the module exports it as `default`, not under this name
      exported = false;
      i++;
    }
  }
  if (isId(st[i], "declare")) i++;
  if (isId(st[i], "abstract") && isId(st[i + 1], "class")) i++;
  if (isId(st[i], "const") && isId(st[i + 1], "enum")) i++;
  const kw: TsToken | undefined = st[i];
  const nameTok: TsToken | undefined = st[i + 1];
  if (kw === undefined || kw.kind !== "id" || nameTok === undefined || nameTok.kind !== "id") return null;
  const name = nameTok.text;
  const after: TsToken | undefined = st[i + 2];
  const generic = isPunct(after, "<") && closeOf(st, i + 2) > i + 4;
  switch (kw.text) {
    case "interface":
      if (name === "extends" || name === "implements") return null;
      return { name, exported, info: generic ? GENERIC : { kind: "json" } };
    case "type": {
      let eq = i + 2;
      if (isPunct(after, "<")) eq = closeOf(st, i + 2);
      if (!isPunct(st[eq], "=")) return null;
      return { name, exported, info: generic ? GENERIC : classifyAlias(st.slice(eq + 1)) };
    }
    case "class":
      if (name === "extends" || name === "implements") return null;
      return { name, exported, info: generic ? GENERIC : { kind: "unsupported", why: "it is a class (use an interface for JSON values)" } };
    case "enum":
      return { name, exported, info: { kind: "unsupported", why: "it is an enum (use a brand or a union read as JSON)" } };
    default:
      return null;
  }
}

/** One element of `export { … }`: the exported name and the local name it refers to. */
interface ExportElement {
  readonly name: string;
  readonly from: string;
}

/** `export [type] { a, b as c, type d } [from "…"]`: the elements and whether there is a module specifier. */
function exportClause(st: readonly TsToken[]): { readonly elements: ExportElement[]; readonly reexport: boolean } | null {
  if (!isId(st[0], "export")) return null;
  let i = 1;
  if (isId(st[i], "type") && isPunct(st[i + 1], "{")) i++;
  if (!isPunct(st[i], "{")) return null;
  const close = closeOf(st, i);
  const inner = st.slice(i + 1, close - 1);
  const elements: ExportElement[] = [];
  for (const part of splitTop(inner, ",")) {
    let p = part;
    if (p.length >= 2 && isId(p[0], "type") && !isId(p[1], "as")) p = p.slice(1);
    else if (p.length === 4 && isId(p[0], "type") && isId(p[1], "as") && isId(p[2], "as")) p = p.slice(1);
    const a: TsToken | undefined = p[0];
    if (a === undefined) continue;
    const b: TsToken | undefined = p[2];
    if (p.length === 3 && isId(p[1], "as") && b !== undefined) elements.push({ name: b.text, from: a.text });
    else if (p.length === 1) elements.push({ name: a.text, from: a.text });
  }
  return { elements, reexport: isId(st[close], "from") };
}

/** Exported type names of the module text → their class. */
export function readTypesModule(text: string): Map<string, TypeInfo> {
  const stmts = statements(scanTs(text));
  const local = new Map<string, TypeInfo>();
  const exported = new Map<string, TypeInfo>();
  for (const st of stmts) {
    const d = declaration(st);
    if (d === null) continue;
    local.set(d.name, d.info);
    if (d.exported) exported.set(d.name, d.info);
  }
  for (const st of stmts) {
    const clause = exportClause(st);
    if (clause === null) continue;
    for (const el of clause.elements) {
      if (clause.reexport) exported.set(el.name, { kind: "unsupported", why: "it is re-exported from another module; declare it in the types module" });
      else exported.set(el.name, local.get(el.from) ?? { kind: "unsupported", why: "it is not a type alias or an interface of the types module" });
    }
  }
  return exported;
}
