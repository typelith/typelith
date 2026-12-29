// ICU nodes → one catalog message function body (S-16), shared by both hosts. The hosts only spell the code: the native macro
// builds TIR (lith-macro.ts) and the Web codegen builds TS text (compiler/icu.mjs). Slots: the function's parameters are
// (s: readonly string[], n: readonly number[]); text / select values are in s, plural / number / date values in n.

import { TAG_OPEN, TAG_MID, TAG_CLOSE } from "./icu.ts";
import type { IcuNode } from "./icu.ts";

/** A plural with category forms: its category is computed once per test (TIR) or hoisted into local p<local> (Web). */
export interface PluralSite {
  readonly local: number;
  readonly locale: string;
  readonly index: number;
  readonly offset: number;
  readonly ordinal: boolean;
}

/**
 * How a host spells catalog code. lowerMessage calls these in a fixed order (the TIR host allocates a node per call), so a
 * host may rely on it: tests before their branch, and each `#` emitted fresh at its occurrence.
 */
export interface CatalogEmitter<X> {
  str(value: string): X;
  /** `#` in a plural branch: formats n[index] - offset as a number (emitted fresh per occurrence). */
  pound(locale: string, index: number, offset: number): X;
  textSlot(index: number): X;
  format(kind: string, locale: string, index: number, style: string): X;
  /** Called when a plural with category forms is entered, before its branches. */
  pluralCategory(site: PluralSite): void;
  textIs(index: number, key: string): X;
  numberIs(index: number, value: number): X;
  categoryIs(site: PluralSite, key: string): X;
  cond(test: X, then: X, otherwise: X): X;
  /** A nested sequence used as one operand (the innermost `other`, a tag's content). */
  group(x: X): X;
  concat(parts: readonly X[]): X;
}

/** The message function body for `nodes` in `locale`; throws Error when a placeholder has no slot of the right kind. */
export function lowerMessage<X>(
  em: CatalogEmitter<X>,
  nodes: readonly IcuNode[],
  locale: string,
  sIndex: ReadonlyMap<string, number>,
  nIndex: ReadonlyMap<string, number>,
): X {
  let locals = 0;
  const numberSlot = (name: string): number => {
    const ni = nIndex.get(name);
    if (ni === undefined) throw new Error(`{${name}} needs a number value`);
    return ni;
  };
  const lower = (list: readonly IcuNode[], pound: PluralSite | undefined): X => {
    const parts: X[] = [];
    for (let i = 0; i < list.length; i++) {
      const n = list[i]!;
      switch (n.type) {
        case "text":
          parts.push(em.str(n.value));
          break;
        case "pound":
          if (pound === undefined) throw new Error("'#' outside plural");
          parts.push(em.pound(locale, pound.index, pound.offset));
          break;
        case "arg": {
          const si = sIndex.get(n.name);
          if (si !== undefined) {
            parts.push(em.textSlot(si));
          } else {
            const ni = nIndex.get(n.name);
            if (ni === undefined) throw new Error(`unknown placeholder {${n.name}}`);
            parts.push(em.format("number", locale, ni, ""));
          }
          break;
        }
        case "number":
          parts.push(em.format("number", locale, numberSlot(n.name), n.style));
          break;
        case "date":
          parts.push(em.format("date", locale, numberSlot(n.name), n.style));
          break;
        case "select": {
          const si = sIndex.get(n.name);
          if (si === undefined) throw new Error(`{${n.name}, select} needs a text value`);
          let acc = em.group(lower(n.options.find((o) => o.key === "other")!.value, pound));
          for (let j = n.options.length - 1; j >= 0; j--) {
            const o = n.options[j]!;
            if (o.key === "other") continue;
            const test = em.textIs(si, o.key);
            acc = em.cond(test, lower(o.value, pound), acc);
          }
          parts.push(acc);
          break;
        }
        case "plural": {
          const ni = numberSlot(n.name);
          const site: PluralSite = { local: locals, locale, index: ni, offset: n.offset, ordinal: n.ordinal };
          // Only other and =N: no category to compute
          if (n.options.some((o) => o.key !== "other" && !o.key.startsWith("="))) {
            em.pluralCategory(site);
            locals++;
          }
          let acc = em.group(lower(n.options.find((o) => o.key === "other")!.value, site));
          // =N before categories (ICU: an exact match wins); built inside out, so the last built is outermost
          const ordered = [...n.options.filter((o) => o.key.startsWith("=")), ...n.options.filter((o) => !o.key.startsWith("=") && o.key !== "other")];
          for (let j = ordered.length - 1; j >= 0; j--) {
            const o = ordered[j]!;
            const test = o.key.startsWith("=") ? em.numberIs(ni, Number(o.key.slice(1))) : em.categoryIs(site, o.key);
            acc = em.cond(test, lower(o.value, site), acc);
          }
          parts.push(acc);
          break;
        }
        case "tag":
          // Rich-text markers (runtime rich splits on them): U+FDD0 index U+FDD1 content U+FDD2
          parts.push(em.str(TAG_OPEN + String(n.index) + TAG_MID));
          if (n.children !== null && n.children.length > 0) parts.push(em.group(lower(n.children, pound)));
          parts.push(em.str(TAG_CLOSE));
          break;
      }
    }
    return em.concat(parts);
  };
  return lower(nodes, undefined);
}
