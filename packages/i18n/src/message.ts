// The message semantics both macro hosts share (S-16): call sites → ICU nodes, translation vetting against the catalogs, and the
// evaluation order of placeholder values. Pure Typelith static-subset TS with no syntax library: the native macro (lith-macro.ts,
// TIR) and the Web transform (compiler/transform.mjs, the checker AST) each implement MacroSyntax over their own tree and emit their own code.

import { PLURAL_CATEGORIES, NUMBER_STYLES, DATE_STYLES, IcuError, parseIcu, placeholderProblems, missingCategories } from "./icu.ts";
import type { IcuNode, IcuOption, PlaceholderKind } from "./icu.ts";

export const ARGUMENT_MACROS: readonly string[] = ["plural", "select", "selectOrdinal", "num", "date"];
const EXACT_INT_RE = /^=?\d+$/;
const SELECT_KEY_RE = /^[A-Za-z0-9_-]+$/;

/** A message's key in the program: catalog + context + msgid. */
export function messageKey(catalog: string, context: string | undefined, id: string): string {
  return catalog + "\u0004" + (context ?? "") + "\u0004" + id;
}

/** Source text → ICU nodes; inside a plural branch `#` is the formatted number. */
export function textNodes(s: string, inPlural: boolean): IcuNode[] {
  if (s === "") return [];
  if (!inPlural || !s.includes("#")) return [{ type: "text", value: s }];
  const out: IcuNode[] = [];
  const parts = s.split("#");
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) out.push({ type: "pound" });
    if (parts[i]! !== "") out.push({ type: "text", value: parts[i]! });
  }
  return out;
}

/** A placeholder's name and identity: the same sig is the same value (TIR: the binding; Web: the source text). */
export interface NameCandidate {
  readonly name: string;
  readonly sig: string;
}
/** A piece of a string or template literal: text, or a `${…}` expression. */
export interface TemplatePart<E> {
  readonly text: string;
  readonly expr: E | undefined;
}
/** One form of plural(…) / select(…): its key as written, the node to report at, the branch expression. */
export interface FormEntry<E> {
  readonly key: string;
  readonly at: E;
  readonly value: E;
}

/** What a host reads from its own tree; E is its expression handle, V the host code that carries one placeholder value. */
export interface MacroSyntax<E, V> {
  fail(at: E, code: string, message: string): never;
  /** The expression a placeholder stands for (TIR looks through type assertions). */
  unwrap(e: E): E;
  /** plural / select / selectOrdinal / num / date when e calls one of them. */
  argumentMacro(e: E): string | undefined;
  callArgs(call: E): readonly E[];
  isSpread(e: E): boolean;
  /** Identifiers and member accesses name their placeholder; anything else is numbered. */
  nameOf(e: E): NameCandidate | undefined;
  /** A constant (string, number or no-substitution template literal): it does not take part in the evaluation order. */
  isLiteral(e: E): boolean;
  /** A string literal is one text part; undefined unless e is a string or template literal. */
  literalParts(e: E): readonly TemplatePart<E>[] | undefined;
  /** The forms argument of plural / select (`obj`, to report at) and its properties; fails unless it is an object literal. */
  forms(call: E, kind: string): { readonly obj: E; readonly props: readonly E[] };
  formEntry(prop: E, kind: string): FormEntry<E>;
  /** The style argument of num / date and its value when it is a string literal. */
  styleArg(call: E): { readonly at: E; readonly value: string | undefined } | undefined;
  textValue(e: E): V;
  numberValue(e: E, isDate: boolean): V;
  /** The call was read as a placeholder (the Web host still visits its arguments for nested call sites). */
  usedAsPlaceholder(call: E): void;
}

/** A placeholder's values: the first expression under the name, its text and number forms, and their evaluation order. */
export interface ValueSlot<E, V> {
  node: E;
  text: V | undefined;
  textOrder: number;
  number: V | undefined;
  numberOrder: number;
  isDate: boolean | undefined;
}

/** Builds one message's ICU nodes from a call site, recording the placeholder values in `values`. */
export class MessageBuilder<E, V> {
  readonly sx: MacroSyntax<E, V>;
  readonly values: Map<string, ValueSlot<E, V>> = new Map<string, ValueSlot<E, V>>();
  private positional = 0;
  private nextOrder = 0;
  private readonly named: Map<string, string> = new Map<string, string>();

  constructor(sx: MacroSyntax<E, V>) {
    this.sx = sx;
  }

  private nameOf(e: E): string {
    const c = this.sx.nameOf(e);
    if (c === undefined) return String(this.positional++);
    const prev = this.named.get(c.name);
    if (prev === undefined) {
      this.named.set(c.name, c.sig);
      return c.name;
    }
    return prev === c.sig ? c.name : String(this.positional++);
  }

  private slotOf(name: string, e: E): ValueSlot<E, V> {
    let slot = this.values.get(name);
    if (slot === undefined) {
      slot = { node: e, text: undefined, textOrder: -1, number: undefined, numberOrder: -1, isDate: undefined };
      this.values.set(name, slot);
    }
    return slot;
  }

  textValue(e: E): string {
    const name = this.nameOf(e);
    const slot = this.slotOf(name, e);
    if (slot.text === undefined) {
      slot.text = this.sx.textValue(e);
      slot.textOrder = this.sx.isLiteral(e) ? -1 : this.nextOrder++;
    }
    return name;
  }

  numberValue(e: E, isDate: boolean): string {
    const name = this.nameOf(e);
    const slot = this.slotOf(name, e);
    if (slot.number !== undefined && slot.isDate !== isDate) {
      this.sx.fail(e, "I18N005", `{${name}} is used both as a date and as a number`);
    }
    if (slot.number === undefined) {
      slot.number = this.sx.numberValue(e, isDate);
      slot.numberOrder = !isDate && this.sx.isLiteral(e) ? -1 : this.nextOrder++;
    }
    slot.isDate = isDate;
    return name;
  }

  /** `values: { name: e }` of a descriptor whose message is an ICU string; kinds are the uses of {name} in it. */
  descriptorValue(name: string, e: E, at: E, kinds: Set<PlaceholderKind> | undefined): void {
    if (kinds === undefined) this.sx.fail(at, "I18N005", `{${name}} is not in the message`);
    if (kinds.has("date") && kinds.has("number")) this.sx.fail(at, "I18N005", `{${name}} is used both as a date and as a number`);
    const literal = this.sx.isLiteral(e);
    const hasText = kinds.has("text") || kinds.has("select");
    const hasDate = kinds.has("date");
    const hasNumber = hasDate || kinds.has("number");
    const textOrder = hasText && !literal ? this.nextOrder++ : -1;
    const numberOrder = hasNumber && (hasDate || !literal) ? (textOrder >= 0 ? textOrder : this.nextOrder++) : -1;
    const text = hasText ? this.sx.textValue(e) : undefined;
    const number = hasNumber ? this.sx.numberValue(e, hasDate) : undefined;
    this.values.set(name, { node: e, text, textOrder, number, numberOrder, isDate: undefined });
  }

  /** A string or template literal (a plural / select branch, a descriptor's template message). */
  literal(e: E, inPlural: boolean): IcuNode[] {
    const parts = this.sx.literalParts(this.sx.unwrap(e));
    if (parts === undefined) return this.sx.fail(e, "I18N005", "expected a string or template literal");
    const out: IcuNode[] = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      const nodes = p.expr === undefined ? textNodes(p.text, inPlural) : this.placeholder(p.expr, inPlural);
      for (let k = 0; k < nodes.length; k++) out.push(nodes[k]!);
    }
    return out;
  }

  private forms(call: E, kind: string, inPlural: boolean): IcuOption[] {
    const forms = this.sx.forms(call, kind);
    const obj = forms.obj;
    const props = forms.props;
    const options: IcuOption[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < props.length; i++) {
      const f = this.sx.formEntry(props[i]!, kind);
      let key = f.key;
      if (kind !== "select") {
        if (EXACT_INT_RE.test(key) && !key.startsWith("=")) key = "=" + key;
        if (!key.startsWith("=") && !PLURAL_CATEGORIES.includes(key)) {
          this.sx.fail(f.at, "I18N005", `'${key}' is not a plural category (${PLURAL_CATEGORIES.join(", ")}, or a number for an exact match)`);
        }
      } else if (!SELECT_KEY_RE.test(key)) {
        this.sx.fail(f.at, "I18N005", `select case '${key}' must be a word`);
      }
      if (seen.has(key)) this.sx.fail(f.at, "I18N005", `duplicate form '${key}'`);
      seen.add(key);
      options.push({ key, value: this.literal(f.value, kind !== "select" || inPlural) });
    }
    if (!seen.has("other")) this.sx.fail(obj, "I18N005", `${kind} needs an 'other' form`);
    return options;
  }

  private style(call: E, allowed: readonly string[], kind: string): string {
    const a = this.sx.styleArg(call);
    if (a === undefined) return "";
    const s = a.value;
    if (s === undefined || !allowed.includes(s)) {
      return this.sx.fail(a.at, "I18N005", `${kind} style must be one of ${allowed.map((x) => `"${x}"`).join(", ")}`);
    }
    return s;
  }

  /** `${e}`: a plural / select / … call is an ICU argument, anything else a text placeholder. */
  placeholder(e: E, inPlural: boolean): IcuNode[] {
    const sx = this.sx;
    const n = sx.unwrap(e);
    const m = sx.argumentMacro(n);
    if (m === undefined) return [{ type: "arg", name: this.textValue(n) }];
    sx.usedAsPlaceholder(n);
    const args = sx.callArgs(n);
    const val = args[0];
    if (val === undefined) return sx.fail(n, "I18N005", `${m} needs a value`);
    if (sx.isSpread(val)) sx.fail(val, "I18N005", `${m} does not take spread arguments`);
    if (m === "plural" || m === "selectOrdinal") {
      if (args.length !== 2) sx.fail(n, "I18N005", `${m}(value, forms) takes two arguments`);
      const name = this.numberValue(val, false);
      return [{ type: "plural", name, ordinal: m === "selectOrdinal", offset: 0, options: this.forms(n, "plural", true) }];
    }
    if (m === "select") {
      if (args.length !== 2) sx.fail(n, "I18N005", "select(value, cases) takes two arguments");
      const name = this.textValue(val);
      return [{ type: "select", name, options: this.forms(n, "select", inPlural) }];
    }
    if (args.length > 2) sx.fail(n, "I18N005", `${m}(value, style?) takes at most two arguments`);
    if (m === "num") return [{ type: "number", name: this.numberValue(val, false), style: this.style(n, NUMBER_STYLES, "num") }];
    return [{ type: "date", name: this.numberValue(val, true), style: this.style(n, DATE_STYLES, "date") }];
  }
}

// ---- Translations ----

export interface CatalogEntryLike {
  readonly str: string;
  readonly fuzzy: boolean;
  readonly line: number;
}

/**
 * One problem with a translation. I18N002: missing, empty or fuzzy (entry may be undefined); I18N001: not ICU (detail and offset
 * from the IcuError); I18N003: placeholders or tags differ (detail: the problems joined by "; "); I18N004: one plural lacks the
 * locale's categories (detail: the categories joined by ", ").
 */
export interface TranslationProblem {
  readonly code: string;
  readonly locale: string;
  readonly entry: CatalogEntryLike | undefined;
  readonly detail: string;
  readonly offset: number;
}

/** Each non-source locale's translation of `source`; a translation with a problem is reported and not used. */
export function vetTranslations(
  source: readonly IcuNode[],
  locales: readonly string[],
  sourceLocale: string,
  lookup: (locale: string) => CatalogEntryLike | undefined,
  report: (problem: TranslationProblem) => void,
): Record<string, string> {
  const translations: Record<string, string> = {};
  for (let i = 0; i < locales.length; i++) {
    const locale = locales[i]!;
    if (locale === sourceLocale) continue;
    const entry = lookup(locale);
    if (entry === undefined || entry.str === "" || entry.fuzzy) {
      report({ code: "I18N002", locale, entry, detail: "", offset: 0 });
      continue;
    }
    let tr: IcuNode[];
    try {
      tr = parseIcu(entry.str);
    } catch (err) {
      if (!(err instanceof IcuError)) throw err;
      report({ code: "I18N001", locale, entry, detail: err.message, offset: err.offset });
      continue;
    }
    const problems = placeholderProblems(source, tr);
    if (problems.length > 0) {
      report({ code: "I18N003", locale, entry, detail: problems.join("; "), offset: 0 });
      continue;
    }
    const lacking = missingCategories(tr, locale);
    if (lacking.length > 0) {
      for (let k = 0; k < lacking.length; k++) report({ code: "I18N004", locale, entry, detail: lacking[k]!.missing.join(", "), offset: 0 });
      continue;
    }
    translations[locale] = entry.str;
  }
  return translations;
}

/**
 * The placeholder values (s list, then n list) evaluate in source order. keys: each value's source order (< 0 for constants);
 * reads: the value is a plain read, which commutes with other reads. Undefined when the lists already evaluate in order; otherwise
 * the indices of the values to bind first, in source order. One expression that is both text and number has the same key twice: it
 * is bound once, at the first of its indices.
 */
export function evaluationOrder(keys: readonly number[], reads: readonly boolean[]): number[] | undefined {
  const all: number[] = [];
  let allRead = true;
  for (let i = 0; i < keys.length; i++) {
    if (keys[i]! < 0) continue;
    all.push(i);
    if (!reads[i]!) allRead = false;
  }
  if (allRead) return undefined;
  const sorted = all.slice().sort((a, b) => keys[a]! - keys[b]!);
  const once = sorted.filter((v, k) => k === 0 || keys[v] !== keys[sorted[k - 1]!]);
  return once.length === all.length && all.every((v, k) => v === sorted[k]) ? undefined : once;
}
