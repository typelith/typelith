import { isCurrencyCode, sanctionedUnits, isUnicodeType, unicodeKeyword, dropUnicodeKeyword, withUnicodeKeyword } from "./options.js";
import { __PlatformObject } from "../values/platform.js";
import { is } from "lith:internal:core";
// Intl.Collator, ListFormat, DisplayNames, Segmenter, Locale, getCanonicalLocales, supportedValuesOf, String#localeCompare and
// toLocaleUpperCase / toLocaleLowerCase: options are read and validated per ECMA-402 (with V8's error messages);
// comparison, formatting, segmentation, case mapping and locale tag operations are in Rust (crates/lith-intl/src/text.rs, ICU4X).
// Behaviour can differ from V8.
import type { IntlLocaleInfo, IntlSegments, Opaque } from "lith:internal:system";
import {
  intlCasemapConvert, intlCollatorCompare, intlCollatorLocale, intlCollatorNew, intlCoreLocaleExpand, intlCoreLocaleInfo, intlCoreLocaleNew,
  intlDatetimeZones, intlDisplayLocale, intlDisplayOf, intlListLocale, intlListNew, intlListParts, intlNormalizeText, intlSegmenterLocale, intlSegmenterSegment,
} from "lith:internal:system";
import { Uint8Array, Uint32Array } from "../binary/buffer.js";
import { __toIntegerOrInfinity } from "../numbers/numconv.js";
import { RangeError, TypeError } from "../values/errors.js";
import { __rt_toString, __rt_truthy } from "../values/core.js";
import { __iterCloseQuiet, __rt_iterOpen } from "../collections/iter.js";
import { __newObject, __objSet } from "../values/object.js";
import {
  __intl_language, __intl_optionsObject, __intl_parts, __intl_requestedLocales, __intl_resolveLocale, __intl_stringOption, __intl_supportedLocalesOf,
} from "./options.js";

// ---- Collator --------------------------------------------------------------------------------------------

const COL = "Intl.Collator";

// Whether the native collator orders `language` by `collation`. It ignores one it has no data for, so that is known here.
function hasCollation(language: string, collation: string): boolean {
  switch (collation) {
    case "emoji": case "eor": return true;
    case "phonebk": return language === "de";
    case "trad": return language === "es" || language === "fi" || language === "sv";
    case "pinyin": case "stroke": case "zhuyin": return language === "zh";
    case "unihan": return language === "zh" || language === "ja" || language === "ko";
    case "compat": return language === "ar";
    default: return false;
  }
}

// The name of the order a language has when none is asked for: only Chinese says which it is.
function ownCollation(tag: string): string {
  if (__intl_language(tag) !== "zh") return "default";
  const base = tag.split("-u-")[0]!.split("-");
  return base.includes("Hant") || (!base.includes("Hans") && ["TW", "HK", "MO"].some((r) => base.includes(r))) ? "stroke" : "pinyin";
}

// ASCII fast path: primary order of ASCII characters in the CLDR root collation (derived from ICU4X). Unlisted control characters (U+0000–0008, 000E–001F, 007F) are completely
// ignorable; an upper-case letter has the same primary weight as its lower-case one and sorts after it at the tertiary level; ASCII has no secondary differences or contractions. crates/lith-intl/tests/collator_ascii.rs
// reads these two lines and checks all single-character pairs and random strings against ICU4X (per locale).
const ASCII_ROOT_ORDER = "\t\n\u000b\f\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz";
// Locales whose tailoring does not change the ASCII order (aa in da, y in lt, ch in cs, i in tr and others do, and are not listed)
const ASCII_ROOT_LANGS = "ar de en es fr it ja ko nl pt ru zh";

let asciiRank: number[] | null = null;

function asciiRanks(): number[] {
  let t = asciiRank;
  if (t === null) {
    t = [];
    for (let i = 0; i < 128; i++) t.push(0);
    for (let i = 0; i < ASCII_ROOT_ORDER.length; i++) t[ASCII_ROOT_ORDER.charCodeAt(i)] = i + 1;
    for (let c = 65; c <= 90; c++) t[c] = t[c + 32]!;
    asciiRank = t;
  }
  return t;
}

// Compares two pure ASCII strings by root collation at tertiary strength (the Collator default); returns 2 for non-ASCII characters (left to ICU4X)
function asciiCompare(a: string, b: string): number {
  const na = a.length;
  const nb = b.length;
  for (let k = 0; k < na; k++) if (a.charCodeAt(k) >= 128) return 2;
  for (let k = 0; k < nb; k++) if (b.charCodeAt(k) >= 128) return 2;
  const t = asciiRanks();
  let i = 0;
  let j = 0;
  let tertiary = 0;
  for (;;) {
    let ra = 0;
    let ua = false;
    while (i < na && ra === 0) {
      const c = a.charCodeAt(i++);
      ra = t[c]!;
      ua = c >= 65 && c <= 90;
    }
    let rb = 0;
    let ub = false;
    while (j < nb && rb === 0) {
      const c = b.charCodeAt(j++);
      rb = t[c]!;
      ub = c >= 65 && c <= 90;
    }
    if (ra === 0) return rb === 0 ? tertiary : -1;
    if (rb === 0) return 1;
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (tertiary === 0 && ua !== ub) tertiary = ua ? 1 : -1;
  }
}

function asciiFastLocale(locale: string): boolean {
  const lang = __intl_language(locale);
  return lang.length >= 2 && ` ${ASCII_ROOT_LANGS} `.indexOf(` ${lang} `) >= 0;
}

export class Collator extends __PlatformObject {
  get "@@toStringTag"(): string { return "Intl.Collator"; }
  #h: Opaque;
  #locale: string;
  #usage: string;
  #sensitivity: string;
  #ignorePunctuation: boolean;
  #collation: string;
  #numeric: boolean;
  #caseFirst: string;
  #bound: ((x: string, y: string) => number) | null = null;
  // Default options and a locale tailoring that keeps ASCII order: two pure ASCII strings are compared in TS without crossing the boundary
  #fast: boolean;

  constructor(locales?: unknown, options?: unknown) {
    super();
    const req = __intl_requestedLocales(locales);
    const has = __intl_optionsObject(options);
    const o = has ? options as {
      usage?: unknown; localeMatcher?: unknown; collation?: unknown; numeric?: unknown; caseFirst?: unknown; sensitivity?: unknown;
      ignorePunctuation?: unknown;
    } : {};
    this.#usage = __intl_stringOption(o.usage, ["sort", "search"], "usage", COL, "sort");
    __intl_stringOption(o.localeMatcher, ["lookup", "best fit"], "localeMatcher", COL, "best fit");
    const collation = o.collation;
    let c = "";
    if (!is.undefined(collation)) {
      c = __rt_toString(collation);
      if (!isUnicodeType(c)) throw new RangeError(`Invalid collation : ${c}`);
      c = c.toLowerCase();
    }
    const numeric = o.numeric;
    const numericOpt = is.undefined(numeric) ? undefined : __rt_truthy(numeric);
    const caseFirstOpt = __intl_stringOption(o.caseFirst, ["upper", "lower", "false"], "caseFirst", COL, "");
    this.#sensitivity = __intl_stringOption(o.sensitivity, ["base", "accent", "case", "variant"], "sensitivity", COL, "variant");
    this.#ignorePunctuation = __rt_truthy(o.ignorePunctuation);
    // ICU applies kn / kf when the corresponding option is absent.
    // ResolveLocale for `co`: the option when the language has it, then the extension. A search has no collation of its own.
    const sort = this.#usage === "sort";
    const selected = __intl_resolveLocale(req, ["co", "kn", "kf"]);
    const language = __intl_language(selected);
    const own = unicodeKeyword(selected, "co");
    const format = sort && hasCollation(language, c) ? withUnicodeKeyword(selected, "co", c)
      : own === null || (sort && hasCollation(language, own)) ? selected : dropUnicodeKeyword(selected, "co");
    this.#h = intlCollatorNew([format], this.#usage, this.#sensitivity, this.#ignorePunctuation, numericOpt, caseFirstOpt);
    const tag = intlCollatorLocale(this.#h);
    const kn = unicodeKeyword(tag, "kn");
    const kf = unicodeKeyword(tag, "kf");
    this.#numeric = numericOpt !== undefined ? numericOpt : kn !== null && kn !== "false";
    this.#caseFirst = caseFirstOpt.length > 0 ? caseFirstOpt : kf !== null && kf.length > 0 ? kf : "false";
    const co = unicodeKeyword(tag, "co");
    const tailored = co !== null && co.length > 0;
    this.#collation = tailored ? co! : sort ? ownCollation(tag) : "default";
    this.#locale = numericOpt !== undefined ? dropUnicodeKeyword(tag, "kn") : tag;
    // an option is not part of the locale, unless the request says the same
    if (co !== null && co !== own) this.#locale = dropUnicodeKeyword(this.#locale, "co");
    if (caseFirstOpt.length > 0) this.#locale = dropUnicodeKeyword(this.#locale, "kf");
    this.#fast = this.#usage === "sort" && this.#sensitivity === "variant" && !this.#ignorePunctuation && !this.#numeric &&
      this.#caseFirst === "false" && !tailored && asciiFastLocale(this.#locale);
  }

  // JS compare is a getter giving a bound function (`arr.sort(collator.compare)`)
  get compare(): (x: string, y: string) => number {
    let f = this.#bound;
    if (f === null) {
      const h = this.#h;
      f = this.#fast
        ? (x: string, y: string): number => {
          const r = asciiCompare(x, y);
          return r !== 2 ? r : intlCollatorCompare(h, x, y);
        }
        : (x: string, y: string): number => intlCollatorCompare(h, x, y);
      this.#bound = f;
    }
    return f;
  }

  resolvedOptions(): unknown {
    const o = __newObject();
    __objSet(o, "locale", this.#locale);
    __objSet(o, "usage", this.#usage);
    __objSet(o, "sensitivity", this.#sensitivity);
    __objSet(o, "ignorePunctuation", this.#ignorePunctuation);
    __objSet(o, "collation", this.#collation);
    __objSet(o, "numeric", this.#numeric);
    __objSet(o, "caseFirst", this.#caseFirst);
    return o;
  }

  static supportedLocalesOf(locales: unknown, options?: unknown): string[] {
    return __intl_supportedLocalesOf(locales, options, COL);
  }
}

let defaultCollator: Collator | null = null;

export function String$localeCompare(self: string, that: string, locales?: unknown, options?: unknown): number {
  if (is.undefined(locales) && is.undefined(options)) {
    let c = defaultCollator;
    if (c === null) {
      c = new Collator();
      defaultCollator = c;
    }
    return c.compare(self, that);
  }
  return new Collator(locales, options).compare(self, that);
}

// ---- Case ---------------------------------------------------------------------------------------------

// TransformCase: the first requested locale; without one use toUpperCase / toLowerCase (no Intl data linked; differs when the default locale is tr / az / lt)
export function __intl_caseMap(s: string, locales: unknown, upper: boolean): string {
  if (is.undefined(locales)) return upper ? s.toUpperCase() : s.toLowerCase();
  const req = __intl_requestedLocales(locales);
  return intlCasemapConvert(s, req.length > 0 ? req[0]! : "", upper);
}

export function String$toLocaleUpperCase(self: string, locales?: unknown): string {
  return __intl_caseMap(self, locales, true);
}

export function String$toLocaleLowerCase(self: string, locales?: unknown): string {
  return __intl_caseMap(self, locales, false);
}

// ---- Normalization -----------------------------------------------------------------------------------------------

export function String$normalize(self: string, form?: string): string {
  const f = is.undefined(form) ? "NFC" : __rt_toString(form);
  if (f !== "NFC" && f !== "NFD" && f !== "NFKC" && f !== "NFKD") throw new RangeError("The normalization form should be one of NFC, NFD, NFKC, NFKD.");
  // ASCII text is the same in every form
  for (let i = 0; i < self.length; i++) if (self.charCodeAt(i) >= 128) return intlNormalizeText(self, f);
  return self;
}

// ---- ListFormat ------------------------------------------------------------------------------------------

const LF = "Intl.ListFormat";

export class ListFormat extends __PlatformObject {
  get "@@toStringTag"(): string { return "Intl.ListFormat"; }
  #h: Opaque;
  #locale: string;
  #type: string;
  #style: string;

  constructor(locales?: unknown, options?: unknown) {
    super();
    const req = __intl_requestedLocales(locales);
    const has = __intl_optionsObject(options);
    const o = has ? options as { localeMatcher?: unknown; type?: unknown; style?: unknown } : {};
    __intl_stringOption(o.localeMatcher, ["lookup", "best fit"], "localeMatcher", LF, "best fit");
    this.#type = __intl_stringOption(o.type, ["conjunction", "disjunction", "unit"], "type", LF, "conjunction");
    this.#style = __intl_stringOption(o.style, ["long", "short", "narrow"], "style", LF, "long");
    this.#h = intlListNew(req, this.#type, this.#style);
    this.#locale = intlListLocale(this.#h);
  }

  #items(list: unknown): string[] {
    const items: string[] = [];
    if (!is.undefined(list)) {
      const it = __rt_iterOpen(list);
      for (;;) {
        const r = it.next();
        if (r.done) break;
        const v = r.value;
        if (!is.string(v)) {
          __iterCloseQuiet(it);
          let text = "non-string value";
          try { text = __rt_toString(v); } catch {}
          throw new TypeError(`Iterable yielded ${text} which is not a string`);
        }
        items.push(v as string);
      }
    }
    return items;
  }

  format(list: unknown): string {
    let out = "";
    for (const part of this.formatToParts(list)) out += part.value;
    return out;
  }

  formatToParts(list: unknown): { type: string; value: string }[] {
    const items = this.#items(list);
    const parts = __intl_parts(intlListParts(this.#h, items));
    // the items cross as UTF-8, which has no unpaired surrogate: the element parts, in list order, get the strings themselves back.
    // An empty item has no part.
    let next = 0;
    for (const part of parts) {
      if (part.type !== "element") continue;
      while (items[next] === "") next++;
      part.value = items[next++]!;
    }
    return parts;
  }

  resolvedOptions(): unknown {
    const o = __newObject();
    __objSet(o, "locale", this.#locale);
    __objSet(o, "type", this.#type);
    __objSet(o, "style", this.#style);
    return o;
  }

  static supportedLocalesOf(locales: unknown, options?: unknown): string[] {
    return __intl_supportedLocalesOf(locales, options, LF);
  }
}

// ---- DisplayNames ----------------------------------------------------------------------------------------

const DN = "Intl.DisplayNames";

export class DisplayNames extends __PlatformObject {
  get "@@toStringTag"(): string { return "Intl.DisplayNames"; }
  #locale: string;
  #style: string;
  #type: string;
  #fallback: string;
  #languageDisplay: string;

  constructor(locales?: unknown, options?: unknown) {
    super();
    const req = __intl_requestedLocales(locales);
    if (is.undefined(options)) throw new TypeError("invalid_argument");
    const has = __intl_optionsObject(options);
    const o = has ? options as { localeMatcher?: unknown; style?: unknown; type?: unknown; fallback?: unknown; languageDisplay?: unknown } : {};
    __intl_stringOption(o.localeMatcher, ["lookup", "best fit"], "localeMatcher", DN, "best fit");
    this.#style = __intl_stringOption(o.style, ["narrow", "short", "long"], "style", DN, "long");
    this.#type = __intl_stringOption(o.type, ["language", "region", "script", "currency", "calendar", "dateTimeField"], "type", DN, "");
    if (this.#type.length === 0) throw new TypeError("invalid_argument");
    this.#fallback = __intl_stringOption(o.fallback, ["code", "none"], "fallback", DN, "code");
    this.#languageDisplay = __intl_stringOption(o.languageDisplay, ["dialect", "standard"], "languageDisplay", DN, "dialect");
    this.#locale = intlDisplayLocale(req);
  }

  of(code: unknown): string | undefined {
    const c = __rt_toString(code);
    const t = this.#type;
    if (t === "language" || t === "region" || t === "script") {
      let name: string | undefined;
      try {
        name = intlDisplayOf(this.#locale, t, c, this.#style, this.#languageDisplay === "standard");
      } catch (e) {
        if ((e as { code?: string }).code === "ERR_INTL_CODE") throw new RangeError("invalid_argument");
        throw e;
      }
      if (name !== undefined) return name;
      return this.#fallback === "code" ? canonicalCode(t, c) : undefined;
    }
    // currency / calendar / dateTimeField: no name data; only validate the code and follow fallback
    if (t === "currency" && !isCurrencyCode(c)) throw new RangeError("invalid_argument");
    if (t === "calendar" && !isUnicodeType(c)) throw new RangeError("invalid_argument");
    if (t === "dateTimeField" && ["era", "year", "quarter", "month", "weekOfYear", "weekday", "day", "dayPeriod", "hour", "minute", "second", "timeZoneName"].indexOf(c) < 0) {
      throw new RangeError("invalid_argument");
    }
    return this.#fallback === "code" ? (t === "currency" ? c.toUpperCase() : c) : undefined;
  }

  resolvedOptions(): unknown {
    const o = __newObject();
    __objSet(o, "locale", this.#locale);
    __objSet(o, "style", this.#style);
    __objSet(o, "type", this.#type);
    __objSet(o, "fallback", this.#fallback);
    if (this.#type === "language") __objSet(o, "languageDisplay", this.#languageDisplay);
    return o;
  }

  static supportedLocalesOf(locales: unknown, options?: unknown): string[] {
    return __intl_supportedLocalesOf(locales, options, DN);
  }
}

function canonicalCode(type: string, c: string): string {
  if (type === "region") return c.toUpperCase();
  if (type === "script") return c.length === 0 ? c : c.substring(0, 1).toUpperCase() + c.substring(1).toLowerCase();
  return c;
}

// ---- Segmenter -------------------------------------------------------------------------------------------

const SEG = "Intl.Segmenter";

type SegmentData = { segment: string; index: number; input: string; isWordLike?: boolean };

class SegmentIterator {
  #read: (i: number) => SegmentData | undefined;
  #index = 0;

  constructor(read: (i: number) => SegmentData | undefined) {
    this.#read = read;
  }

  next(): { value: SegmentData | undefined; done: boolean } {
    const value = this.#read(this.#index);
    if (value !== undefined) this.#index++;
    return { value, done: value === undefined };
  }

  "@@iterator"(): SegmentIterator {
    return this;
  }
}

export class Segments extends __PlatformObject {
  #input: string;
  #bounds: Uint32Array;
  #words: Uint8Array;

  constructor(input: string, segments: IntlSegments) {
    super();
    this.#input = input;
    this.#bounds = new Uint32Array(segments.utf16Bounds);
    this.#words = new Uint8Array(segments.wordLikeBits);
  }

  #item(i: number): SegmentData | undefined {
    if (i + 1 >= this.#bounds.length) return undefined;
    const input = this.#input;
    const index = this.#bounds.at(i)!;
    const segment = input.substring(index, this.#bounds.at(i + 1)!);
    if (this.#words.length === 0) return { segment, index, input };
    const isWordLike = (this.#words.at(i >>> 3)! & (1 << (i & 7))) !== 0;
    return { segment, index, input, isWordLike };
  }

  containing(index?: unknown): SegmentData | undefined {
    const n = __toIntegerOrInfinity(Number(index));
    if (n < 0 || n >= this.#input.length) return undefined;
    let lo = 0;
    let hi = this.#bounds.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.#bounds.at(mid)! <= n) lo = mid;
      else hi = mid;
    }
    return this.#item(lo);
  }

  "@@iterator"(): SegmentIterator {
    return new SegmentIterator((i: number) => this.#item(i));
  }
}

export class Segmenter extends __PlatformObject {
  get "@@toStringTag"(): string { return "Intl.Segmenter"; }
  #locale: string;
  #granularity: string;

  constructor(locales?: unknown, options?: unknown) {
    super();
    const req = __intl_requestedLocales(locales);
    const has = __intl_optionsObject(options);
    const o = has ? options as { localeMatcher?: unknown; granularity?: unknown } : {};
    __intl_stringOption(o.localeMatcher, ["lookup", "best fit"], "localeMatcher", SEG, "best fit");
    this.#granularity = __intl_stringOption(o.granularity, ["grapheme", "word", "sentence"], "granularity", SEG, "grapheme");
    this.#locale = intlSegmenterLocale(req);
  }

  segment(input: unknown): Segments {
    const s = __rt_toString(input);
    const segments = intlSegmenterSegment(this.#locale, this.#granularity, s);
    return new Segments(s, segments);
  }

  resolvedOptions(): unknown {
    const o = __newObject();
    __objSet(o, "locale", this.#locale);
    __objSet(o, "granularity", this.#granularity);
    return o;
  }

  static supportedLocalesOf(locales: unknown, options?: unknown): string[] {
    return __intl_supportedLocalesOf(locales, options, SEG);
  }
}

// ---- Intl.Locale -----------------------------------------------------------------------------------------

export class Locale extends __PlatformObject {
  get "@@toStringTag"(): string { return "Intl.Locale"; }
  #tag: string;
  #info: IntlLocaleInfo;

  constructor(tag: unknown, options?: unknown) {
    super();
    if (!(is.string(tag) || tag instanceof Locale)) {
      throw new TypeError("First argument to Intl.Locale constructor can't be empty or missing");
    }
    const t = tag instanceof Locale ? tag.toString() : tag as string;
    if (t.length === 0) throw new RangeError("First argument to Intl.Locale constructor can't be empty or missing");
    let language = "";
    let script = "";
    let region = "";
    let calendar = "";
    let collation = "";
    let hourCycle = "";
    let caseFirst = "";
    let numeric = "";
    let numberingSystem = "";
    if (__intl_optionsObject(options)) {
      const o = options as {
        language?: unknown; script?: unknown; region?: unknown; calendar?: unknown; collation?: unknown; hourCycle?: unknown;
        caseFirst?: unknown; numeric?: unknown; numberingSystem?: unknown;
      };
      const str = (v: unknown): string => is.undefined(v) ? "" : __rt_toString(v);
      language = str(o.language);
      script = str(o.script);
      region = str(o.region);
      calendar = str(o.calendar);
      collation = str(o.collation);
      hourCycle = __intl_stringOption(o.hourCycle, ["h11", "h12", "h23", "h24"], "hourCycle", "Intl.Locale", "");
      caseFirst = __intl_stringOption(o.caseFirst, ["upper", "lower", "false"], "caseFirst", "Intl.Locale", "");
      const n = o.numeric;
      numeric = is.undefined(n) ? "" : __rt_truthy(n) ? "true" : "false";
      numberingSystem = str(o.numberingSystem);
    }
    const r = intlCoreLocaleNew(t, language, script, region, calendar, collation, hourCycle, caseFirst, numeric, numberingSystem);
    if (r.length === 0) throw new RangeError("Incorrect locale information provided");
    this.#tag = r;
    this.#info = intlCoreLocaleInfo(r);
  }

  toString(): string {
    return this.#tag;
  }

  toJSON(): string {
    return this.#tag;
  }

  maximize(): Locale {
    return new Locale(intlCoreLocaleExpand(this.#tag, true));
  }

  minimize(): Locale {
    return new Locale(intlCoreLocaleExpand(this.#tag, false));
  }

  get baseName(): string {
    return this.#info.baseName;
  }

  get language(): string {
    return this.#info.language;
  }

  get script(): string | undefined {
    return this.#info.script;
  }

  get region(): string | undefined {
    return this.#info.region;
  }

  get calendar(): string | undefined {
    return this.#info.calendar;
  }

  get collation(): string | undefined {
    return this.#info.collation;
  }

  get hourCycle(): string | undefined {
    return this.#info.hourCycle;
  }

  get caseFirst(): string | undefined {
    return this.#info.caseFirst;
  }

  get numeric(): boolean {
    return this.#info.numeric;
  }

  get numberingSystem(): string | undefined {
    return this.#info.numberingSystem;
  }
}

export function getCanonicalLocales(locales?: unknown): string[] {
  return __intl_requestedLocales(locales);
}

// Intl.supportedValuesOf: the values this implementation supports (only the Gregorian calendar; currencies are the current ISO 4217 codes)
export function supportedValuesOf(key: unknown): string[] {
  const k = __rt_toString(key);
  if (k === "calendar") return ["gregory"];
  if (k === "collation") return ["compat", "emoji", "eor", "phonebk", "pinyin", "searchjl", "stroke", "trad", "unihan", "zhuyin"];
  if (k === "currency") {
    return ("AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUC " +
      "CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HRK HTG HUF IDR ILS INR IQD IRR ISK JMD JOD " +
      "JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK " +
      "NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SLL SOS SRD SSP STN SVC SYP SZL THB TJS TMT " +
      "TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XCG XDR XOF XPF XSU YER ZAR ZMW ZWG ZWL").split(" ");
  }
  if (k === "numberingSystem") {
    return ["arab", "arabext", "beng", "deva", "fullwide", "gujr", "guru", "hanidec", "khmr", "knda", "laoo", "latn", "mlym", "mymr", "orya", "tamldec", "telu", "thai", "tibt"];
  }
  if (k === "timeZone") return intlDatetimeZones();
  if (k === "unit") return sanctionedUnits();
  throw new RangeError(`Invalid key : ${k}`);
}

export {
  Collator as __lib_Intl$Collator,
  DisplayNames as __lib_Intl$DisplayNames,
  getCanonicalLocales as __lib_Intl$getCanonicalLocales,
  ListFormat as __lib_Intl$ListFormat,
  Locale as __lib_Intl$Locale,
  Segmenter as __lib_Intl$Segmenter,
  Segments as __lib_Intl$Segments,
  supportedValuesOf as __lib_Intl$supportedValuesOf,
  String$localeCompare as __lib_String$prototype$localeCompare,
  String$normalize as __lib_String$prototype$normalize,
  String$toLocaleLowerCase as __lib_String$prototype$toLocaleLowerCase,
  String$toLocaleUpperCase as __lib_String$prototype$toLocaleUpperCase,
};
