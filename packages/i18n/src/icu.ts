// ICU MessageFormat subset in pure Typelith static-subset TS.
// Zero node:* imports, zero TS enum, zero constructor parameter properties.

export class IcuError extends Error {
  readonly offset: number;
  constructor(message: string, offset: number) {
    super(message);
    this.offset = offset;
  }
}

export const PLURAL_CATEGORIES: readonly string[] = ["zero", "one", "two", "few", "many", "other"];
export const NUMBER_STYLES: readonly string[] = ["integer", "percent", "compact"];
export const DATE_STYLES: readonly string[] = ["short", "medium", "long", "full"];
export const TAG_OPEN = "\uFDD0";
export const TAG_MID = "\uFDD1";
export const TAG_CLOSE = "\uFDD2";

export interface IcuTextNode {
  readonly type: "text";
  readonly value: string;
}
export interface IcuArgNode {
  readonly type: "arg";
  readonly name: string;
}
export interface IcuPoundNode {
  readonly type: "pound";
}
export interface IcuOption {
  readonly key: string;
  readonly value: readonly IcuNode[];
}
export interface IcuPluralNode {
  readonly type: "plural";
  readonly name: string;
  readonly ordinal: boolean;
  readonly offset: number;
  readonly options: readonly IcuOption[];
}
export interface IcuSelectNode {
  readonly type: "select";
  readonly name: string;
  readonly options: readonly IcuOption[];
}
export interface IcuNumberNode {
  readonly type: "number";
  readonly name: string;
  readonly style: string;
}
export interface IcuDateNode {
  readonly type: "date";
  readonly name: string;
  readonly style: string;
}
export interface IcuTagNode {
  readonly type: "tag";
  readonly index: number;
  readonly children: readonly IcuNode[] | null;
}

export type IcuNode =
  | IcuTextNode
  | IcuArgNode
  | IcuPoundNode
  | IcuPluralNode
  | IcuSelectNode
  | IcuNumberNode
  | IcuDateNode
  | IcuTagNode;

export type PlaceholderKind = "text" | "number" | "date" | "select";
export type TagKind = "pair" | "empty" | "mixed";

const NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$|^\d+$/;
const EXACT_NUM_RE = /^-?\d+(\.\d+)?$/;
const TAG_RE = /^<(\/?)(\d+)(\/?)>/;
const TAG_ESC_RE = /^<\/?\d/;

/** Parse an ICU MessageFormat string; throws IcuError with UTF-16 offset on syntax error. */
export function parseIcu(text: string): IcuNode[] {
  let i = 0;
  const fail = (message: string, at: number = i): never => {
    throw new IcuError(message, at);
  };
  const ws = (): void => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
  };
  const word = (): string => {
    ws();
    const start = i;
    while (i < text.length && /[^\s{},#'|]/.test(text[i]!)) i++;
    if (i === start) fail("expected a name");
    return text.slice(start, i);
  };
  const expect = (c: string): void => {
    ws();
    if (text[i] !== c) fail(`expected '${c}'`);
    i++;
  };

  const message = (inPlural: boolean, top: boolean, close: number | undefined): IcuNode[] => {
    const out: IcuNode[] = [];
    let buf = "";
    const flush = (): void => {
      if (buf !== "") {
        out.push({ type: "text", value: buf });
        buf = "";
      }
    };
    while (i < text.length) {
      const c = text[i]!;
      if (c === "'") {
        const n = text[i + 1];
        if (n === "'") {
          buf += "'";
          i += 2;
          continue;
        }
        if (n === "{" || n === "}" || n === "|" || n === "<" || (n === "#" && inPlural)) {
          i++;
          for (;;) {
            if (i >= text.length) fail("unterminated quote");
            if (text[i] === "'") {
              if (text[i + 1] === "'") {
                buf += "'";
                i += 2;
                continue;
              }
              i++;
              break;
            }
            buf += text[i++]!;
          }
          continue;
        }
        buf += c;
        i++;
        continue;
      }
      if (c === "}") {
        if (close !== undefined) fail(`unterminated tag <${close}>`);
        if (top) fail("unmatched '}'");
        break;
      }
      if (c === "<") {
        const m = TAG_RE.exec(text.slice(i, i + 16));
        if (m !== null && !(m[1] !== "" && m[3] !== "")) {
          const index = Number(m[2]!);
          if (m[1] !== "") {
            if (close !== index) fail(close === undefined ? `unmatched </${index}>` : `expected </${close}>`);
            flush();
            i += m[0].length;
            return out;
          }
          flush();
          i += m[0].length;
          out.push(
            m[3] !== ""
              ? { type: "tag", index, children: null }
              : { type: "tag", index, children: message(inPlural, false, index) },
          );
          continue;
        }
      }
      if (c === "#" && inPlural) {
        flush();
        out.push({ type: "pound" });
        i++;
        continue;
      }
      if (c === "{") {
        flush();
        out.push(argument(inPlural));
        continue;
      }
      buf += c;
      i++;
    }
    flush();
    if (close !== undefined) fail(`unterminated tag <${close}>`);
    return out;
  };

  const options = (kind: string, inPlural: boolean): IcuOption[] => {
    const out: IcuOption[] = [];
    const seen = new Set<string>();
    for (;;) {
      ws();
      if (i >= text.length) fail(`unterminated ${kind}`);
      if (text[i] === "}") break;
      const at = i;
      let key: string;
      if (text[i] === "=") {
        i++;
        const n = word();
        if (!EXACT_NUM_RE.test(n)) fail(`'=${n}': expected a number after '='`, at);
        key = "=" + n;
      } else {
        key = word();
      }
      if (kind !== "select" && !key.startsWith("=") && !PLURAL_CATEGORIES.includes(key)) {
        fail(`'${key}' is not a plural category (${PLURAL_CATEGORIES.join(", ")}, or =N)`, at);
      }
      if (seen.has(key)) fail(`duplicate option '${key}'`, at);
      seen.add(key);
      expect("{");
      const value = message(kind !== "select" || inPlural, false, undefined);
      if (text[i] !== "}") fail(`unterminated option '${key}'`);
      i++;
      out.push({ key, value });
    }
    if (!seen.has("other")) fail(`${kind} needs an 'other' option`);
    return out;
  };

  const argument = (inPlural: boolean): IcuNode => {
    const open = i;
    i++;
    const name = word();
    if (!NAME_RE.test(name)) fail(`'${name}' is not a placeholder name`, open + 1);
    ws();
    if (text[i] === "}") {
      i++;
      return { type: "arg", name };
    }
    expect(",");
    ws();
    const typeAt = i;
    const type = word();
    ws();
    if (type === "plural" || type === "selectordinal" || type === "select") {
      expect(",");
      let offset = 0;
      ws();
      if (type !== "select" && text.startsWith("offset:", i)) {
        i += 7;
        ws();
        const start = i;
        while (i < text.length && /\d/.test(text[i]!)) i++;
        if (start === i) fail("expected a number after offset:");
        offset = Number(text.slice(start, i));
      }
      const opts = options(type, inPlural);
      i++;
      if (type === "select") return { type: "select", name, options: opts };
      return { type: "plural", name, ordinal: type === "selectordinal", offset, options: opts };
    }
    if (type === "number" || type === "date") {
      let style = "";
      if (text[i] === ",") {
        i++;
        ws();
        const at = i;
        style = word();
        const allowed = type === "number" ? NUMBER_STYLES : DATE_STYLES;
        if (!allowed.includes(style)) fail(`'${style}' is not a ${type} style (${allowed.join(", ")})`, at);
      }
      expect("}");
      return type === "number" ? { type: "number", name, style } : { type: "date", name, style };
    }
    return fail(`unknown argument type '${type}' (plural, selectordinal, select, number, date)`, typeAt);
  };

  const out = message(false, true, undefined);
  if (i < text.length) fail("unmatched '}'");
  return out;
}

function isQuoteStarter(c: string | undefined, inPlural: boolean): boolean {
  return c === "{" || c === "}" || c === "|" || c === "<" || (c === "#" && inPlural);
}

function needsQuote(value: string, k: number, inPlural: boolean): boolean {
  const c = value[k]!;
  return (
    c === "{" ||
    c === "}" ||
    (c === "#" && inPlural) ||
    c === "|" ||
    (c === "<" && TAG_ESC_RE.test(value.slice(k, k + 3)))
  );
}

function escapeText(value: string, inPlural: boolean): string {
  let out = "";
  let quoted = false;
  for (let k = 0; k < value.length; k++) {
    const c = value[k]!;
    if (quoted) {
      if (c === "'") {
        out += "''";
        continue;
      }
      if (needsQuote(value, k, inPlural)) {
        out += c;
        continue;
      }
      out += "'";
      quoted = false;
    }
    if (needsQuote(value, k, inPlural)) {
      out += "'" + c;
      quoted = true;
    } else if (c === "'") {
      const n = value[k + 1];
      out += n === undefined || n === "'" || isQuoteStarter(n, inPlural) ? "''" : "'";
    } else {
      out += c;
    }
  }
  if (quoted) out += "'";
  return out;
}

/** Serialize ICU AST nodes back to canonical ICU MessageFormat string. */
export function printIcu(nodes: readonly IcuNode[], inPlural: boolean = false): string {
  let out = "";
  const merged: IcuNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    const last = merged[merged.length - 1];
    if (n.type === "text" && last !== undefined && last.type === "text") {
      merged[merged.length - 1] = { type: "text", value: last.value + n.value };
    } else {
      merged.push(n);
    }
  }
  for (let i = 0; i < merged.length; i++) {
    const n = merged[i]!;
    switch (n.type) {
      case "text":
        out += escapeText(n.value, inPlural);
        break;
      case "pound":
        out += "#";
        break;
      case "arg":
        out += `{${n.name}}`;
        break;
      case "number":
        out += `{${n.name}, number${n.style !== "" ? ", " + n.style : ""}}`;
        break;
      case "date":
        out += `{${n.name}, date${n.style !== "" ? ", " + n.style : ""}}`;
        break;
      case "select":
        out += `{${n.name}, select, ${n.options.map((o) => `${o.key} {${printIcu(o.value, inPlural)}}`).join(" ")}}`;
        break;
      case "plural":
        out += `{${n.name}, ${n.ordinal ? "selectordinal" : "plural"}, ${n.offset !== 0 ? `offset:${n.offset} ` : ""}${n.options.map((o) => `${o.key} {${printIcu(o.value, true)}}`).join(" ")}}`;
        break;
      case "tag":
        out += n.children === null ? `<${n.index}/>` : `<${n.index}>${printIcu(n.children, inPlural)}</${n.index}>`;
        break;
    }
  }
  return out;
}

/** Collect placeholder usage kinds in first-appearance order. */
export function placeholders(
  nodes: readonly IcuNode[],
  out: Map<string, Set<PlaceholderKind>> = new Map<string, Set<PlaceholderKind>>(),
): Map<string, Set<PlaceholderKind>> {
  const use = (name: string, kind: PlaceholderKind): void => {
    let set = out.get(name);
    if (set === undefined) {
      set = new Set<PlaceholderKind>();
      out.set(name, set);
    }
    set.add(kind);
  };
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.type === "arg") use(n.name, "text");
    else if (n.type === "number") use(n.name, "number");
    else if (n.type === "date") use(n.name, "date");
    else if (n.type === "select") {
      use(n.name, "select");
      for (const o of n.options) placeholders(o.value, out);
    } else if (n.type === "plural") {
      use(n.name, "number");
      for (const o of n.options) placeholders(o.value, out);
    } else if (n.type === "tag" && n.children !== null) {
      placeholders(n.children, out);
    }
  }
  return out;
}

/** Collect rich-text tags by index. */
export function tagsOf(
  nodes: readonly IcuNode[],
  out: Map<number, TagKind> = new Map<number, TagKind>(),
): Map<number, TagKind> {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.type === "tag") {
      const kind: TagKind = n.children === null ? "empty" : "pair";
      const have = out.get(n.index);
      out.set(n.index, have === undefined || have === kind ? kind : "mixed");
      if (n.children !== null) tagsOf(n.children, out);
    } else if (n.type === "select" || n.type === "plural") {
      for (const o of n.options) tagsOf(o.value, out);
    }
  }
  return out;
}

/** Counts add in sequence. Alternatives include zero for every missing tag. */
type TagCount = { min: number; max: number };
function tagCounts(nodes: readonly IcuNode[]): Map<number, TagCount> {
  const counts = new Map<number, TagCount>();
  const add = (index: number, min: number, max: number): void => {
    const prev = counts.get(index);
    counts.set(index, { min: (prev?.min ?? 0) + min, max: (prev?.max ?? 0) + max });
  };
  for (const node of nodes) {
    if (node.type === "tag") {
      add(node.index, 1, 1);
      if (node.children !== null) for (const [index, n] of tagCounts(node.children)) add(index, n.min, n.max);
    } else if (node.type === "select" || node.type === "plural") {
      const alternatives = new Map<number, TagCount>();
      for (let i = 0; i < node.options.length; i++) {
        const branch = tagCounts(node.options[i]!.value);
        for (const [index, n] of alternatives) if (!branch.has(index)) n.min = 0;
        for (const [index, n] of branch) {
          const prev = alternatives.get(index);
          alternatives.set(index, { min: i === 0 ? n.min : Math.min(prev?.min ?? 0, n.min), max: Math.max(prev?.max ?? 0, n.max) });
        }
      }
      for (const [index, n] of alternatives) add(index, n.min, n.max);
    }
  }
  return counts;
}

/** Collect all plural nodes (including nested). */
export function pluralNodes(nodes: readonly IcuNode[], out: IcuPluralNode[] = []): IcuPluralNode[] {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.type === "plural") {
      out.push(n);
      for (const o of n.options) pluralNodes(o.value, out);
    } else if (n.type === "select") {
      for (const o of n.options) pluralNodes(o.value, out);
    } else if (n.type === "tag" && n.children !== null) {
      pluralNodes(n.children, out);
    }
  }
  return out;
}

export interface MessageSlots {
  readonly s: readonly string[];
  readonly n: readonly string[];
}

export function slotsOf(nodes: readonly IcuNode[]): MessageSlots {
  const uses = placeholders(nodes);
  const s: string[] = [];
  const n: string[] = [];
  for (const [name, kinds] of uses) {
    if (kinds.has("text") || kinds.has("select")) s.push(name);
    if (kinds.has("number") || kinds.has("date")) n.push(name);
  }
  return { s, n };
}

export function placeholderProblems(source: readonly IcuNode[], translation: readonly IcuNode[]): string[] {
  const src = placeholders(source);
  const tr = placeholders(translation);
  const problems: string[] = [];
  for (const [name, kinds] of tr) {
    const have = src.get(name);
    if (have === undefined) {
      problems.push(`{${name}} is not in the source message`);
      continue;
    }
    const srcNumber = have.has("number") || have.has("date");
    const srcText = have.has("text") || have.has("select");
    if ((kinds.has("number") || kinds.has("date")) && !srcNumber) {
      problems.push(`{${name}} is a number in the translation but text in the source message`);
    } else if (have.has("date") && !have.has("number") && !srcText && (kinds.has("text") || kinds.has("number"))) {
      // {d} and {d, number} would print the date as milliseconds
      problems.push(`{${name}} is a date in the source message: write {${name}, date}`);
    } else if (kinds.has("date") && !have.has("date")) {
      problems.push(`{${name}} is a date in the translation but a number in the source message`);
    }
    if (kinds.has("select") && !srcText) {
      problems.push(`{${name}, select} needs a text value, but the source message uses {${name}} as a number`);
    }
  }
  for (const name of src.keys()) {
    if (!tr.has(name)) problems.push(`the translation drops {${name}}`);
  }
  const srcTags = tagsOf(source);
  const trTags = tagsOf(translation);
  for (const [index, kind] of trTags) {
    const have = srcTags.get(index);
    if (have === undefined) problems.push(`<${index}> is not in the source message`);
    else if (have !== kind) {
      problems.push(`<${index}> is ${have === "empty" ? `<${index}/>` : `<${index}>…</${index}>`} in the source message`);
    }
  }
  for (const index of srcTags.keys()) {
    if (!trTags.has(index)) problems.push(`the translation drops <${index}>`);
  }
  const srcCounts = tagCounts(source);
  for (const [index, n] of tagCounts(translation)) {
    const have = srcCounts.get(index);
    if (have === undefined) continue;
    if (n.min < have.min) problems.push(`the translation drops <${index}> in a branch`);
    if (n.max > have.max) problems.push(`the translation has <${index}> ${n.max} times, the source message ${have.max === 1 ? "once" : `${have.max} times`}`);
  }
  return problems;
}

const categoryCache = new Map<string, readonly string[]>();

export function requiredCategories(locale: string, ordinal: boolean): readonly string[] {
  const key = (ordinal ? "o:" : "c:") + locale;
  const cached = categoryCache.get(key);
  if (cached !== undefined) return cached;
  const rules = new Intl.PluralRules(locale, { type: ordinal ? "ordinal" : "cardinal" });
  const categories = rules.resolvedOptions().pluralCategories;
  categoryCache.set(key, categories);
  return categories;
}

export function missingCategories(nodes: readonly IcuNode[], locale: string): { node: IcuPluralNode; missing: string[] }[] {
  const out: { node: IcuPluralNode; missing: string[] }[] = [];
  for (const node of pluralNodes(nodes)) {
    const have = new Set<string>(node.options.map((option) => option.key));
    const missing = requiredCategories(locale, node.ordinal).filter((key) => !have.has(key));
    if (missing.length > 0) out.push({ node, missing });
  }
  return out;
}
