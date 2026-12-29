import { arrayLikeSource, arrayLikeGet } from "../binary/buffer-codec.js";
import { __rt_in } from "../values/object.js";
import { is } from "lith:internal:core";
// Common part of native Intl (ICU4X): the locale lists (CanonicalizeLocaleList, ResolveLocale, supportedLocalesOf) and option reading of ECMA-402
// (GetOption, GetNumberOption, SetNumberFormatDigitOptions), with V8's error messages. Formatting is in Rust (crates/lith-intl, intl* of lith:internal:system).
// The locales are only those configured in lith.locales of package.json (or --locales); others use the default locale.
import { intlCoreCanonicalize, intlCoreResolve, intlCoreSupported } from "lith:internal:system";
import type { IntlParts } from "lith:internal:system";
import { Uint8Array, Uint32Array } from "../binary/buffer.js";
import { RangeError, TypeError } from "../values/errors.js";
import { __isPrimitive, __toNumber, __rt_toString } from "../values/core.js";

export type IntlDigitOptions = {
  minInt: number;
  minFrac: number;
  maxFrac: number;
  minSig: number;
  maxSig: number;
  roundingType: string;
  increment: number;
  mode: string;
  stripIfInteger: boolean;
};

// Primary language subtag of a canonical BCP 47 locale.
export function __intl_language(locale: string): string {
  const dash = locale.indexOf("-");
  return dash < 0 ? locale : locale.substring(0, dash);
}

/** CanonicalizeLocaleList: undefined → []; a string or string array → canonicalized, deduplicated tags. An invalid tag throws RangeError */
export function __intl_requestedLocales(locales: unknown): string[] {
  const out: string[] = [];
  if (is.undefined(locales)) return out;
  if (is.string(locales)) {
    out.push(canonical(locales as string));
    return out;
  }
  if (is.null(locales)) throw new TypeError("Cannot convert undefined or null to object");
  const list = arrayLikeSource(locales);
  for (let i = 0; i < list.length; i++) {
    if (!__rt_in(__rt_toString(i), locales)) continue;
    const v = arrayLikeGet(list, i);
    if (!is.string(v) && __isPrimitive(v)) throw new TypeError("Language ID should be string or object.");
    const t = canonical(__rt_toString(v));
    if (out.indexOf(t) < 0) out.push(t);
  }
  return out;
}

function canonical(tag: string): string {
  const t = intlCoreCanonicalize(tag);
  if (t.length === 0) throw new RangeError(`Invalid language tag: ${tag}`);
  return t;
}

/** ResolveLocale (lookup): the first supported requested locale (with the -u- extensions kept in keys), else the default locale */
export function __intl_resolveLocale(requested: string[], keys: string[]): string {
  return intlCoreResolve(requested, keys);
}

/** supportedLocalesOf (the localeMatcher option is only validated) */
export function __intl_supportedLocalesOf(locales: unknown, options: unknown, ctor: string): string[] {
  const req = __intl_requestedLocales(locales);
  if (__intl_optionsObject(options)) {
    __intl_stringOption((options as { localeMatcher?: unknown }).localeMatcher, ["lookup", "best fit"], "localeMatcher", ctor, "best fit");
  }
  return intlCoreSupported(req);
}

/** Whether options is an object to read properties from (undefined: not read; null: TypeError; a primitive converts to an object without properties) */
export function __intl_optionsObject(options: unknown): boolean {
  if (is.undefined(options)) return false;
  if (is.null(options)) throw new TypeError("Cannot convert undefined or null to object");
  return !(is.string(options) || is.number(options) || is.boolean(options));
}

/** GetOption (string): dflt if absent; RangeError if not in allowed */
export function __intl_stringOption(v: unknown, allowed: string[], name: string, ctor: string, dflt: string): string {
  if (is.undefined(v)) return dflt;
  const s = __rt_toString(v);
  if (allowed.indexOf(s) < 0) throw new RangeError(`Value ${s} out of range for ${ctor} options property ${name}`);
  return s;
}

/** DefaultNumberOption: dflt if absent; NaN or out of range throws RangeError; rounds down */
export function __intl_numberOption(v: unknown, lo: number, hi: number, dflt: number, name: string): number {
  if (is.undefined(v)) return dflt;
  const n = __toNumber(v);
  if (n !== n || n < lo || n > hi) throw new RangeError(`${name} value is out of range.`);
  return Math.floor(n);
}

type DigitOptions = {
  minimumIntegerDigits?: unknown; minimumFractionDigits?: unknown; maximumFractionDigits?: unknown;
  minimumSignificantDigits?: unknown; maximumSignificantDigits?: unknown; roundingIncrement?: unknown;
  roundingMode?: unknown; roundingPriority?: unknown; trailingZeroDisplay?: unknown;
};

/** ECMA-402 SetNumberFormatDigitOptions (ES2023) */
export function __intl_digitOptions(options: unknown, mnfdDefault: number, mxfdDefault: number, compact: boolean, ctor: string): IntlDigitOptions {
  const d: IntlDigitOptions = {
    minInt: 1, minFrac: 0, maxFrac: 3, minSig: 1, maxSig: 21,
    roundingType: "fractionDigits", increment: 1, mode: "halfExpand", stripIfInteger: false,
  };
  const has = __intl_optionsObject(options);
  const o = has ? options as DigitOptions : ({} as DigitOptions);
  d.minInt = __intl_numberOption(o.minimumIntegerDigits, 1, 21, 1, "minimumIntegerDigits");
  const mnfd = o.minimumFractionDigits;
  const mxfd = o.maximumFractionDigits;
  const mnsd = o.minimumSignificantDigits;
  const mxsd = o.maximumSignificantDigits;
  const inc = __intl_numberOption(o.roundingIncrement, 1, 5000, 1, "roundingIncrement");
  if ([1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000].indexOf(inc) < 0) throw new RangeError("roundingIncrement value is out of range.");
  d.increment = inc;
  d.mode = __intl_stringOption(o.roundingMode, ["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"], "roundingMode", ctor, "halfExpand");
  const priority = __intl_stringOption(o.roundingPriority, ["auto", "morePrecision", "lessPrecision"], "roundingPriority", ctor, "auto");
  d.stripIfInteger = __intl_stringOption(o.trailingZeroDisplay, ["auto", "stripIfInteger"], "trailingZeroDisplay", ctor, "auto") === "stripIfInteger";
  if (inc !== 1) mxfdDefault = mnfdDefault;
  const hasSd = !is.undefined(mnsd) || !is.undefined(mxsd);
  const hasFd = !is.undefined(mnfd) || !is.undefined(mxfd);
  let needSd = true;
  let needFd = true;
  if (priority === "auto") {
    needSd = hasSd;
    if (needSd || (!hasFd && compact)) needFd = false;
  }
  if (needSd) {
    if (hasSd) {
      d.minSig = __intl_numberOption(mnsd, 1, 21, 1, "minimumSignificantDigits");
      d.maxSig = __intl_numberOption(mxsd, d.minSig, 21, 21, "maximumSignificantDigits");
    } else {
      d.minSig = 1;
      d.maxSig = 21;
    }
  }
  if (needFd) {
    if (hasFd) {
      let mn = __intl_numberOption(mnfd, 0, 100, -1, "minimumFractionDigits");
      let mx = __intl_numberOption(mxfd, 0, 100, -1, "maximumFractionDigits");
      if (mn < 0) mn = mnfdDefault < mx ? mnfdDefault : mx;
      else if (mx < 0) mx = mxfdDefault > mn ? mxfdDefault : mn;
      else if (mn > mx) throw new RangeError("maximumFractionDigits value is out of range.");
      d.minFrac = mn;
      d.maxFrac = mx;
    } else {
      d.minFrac = mnfdDefault;
      d.maxFrac = mxfdDefault;
    }
  }
  if (!needSd && !needFd) {
    d.minFrac = 0;
    d.maxFrac = 0;
    d.minSig = 1;
    d.maxSig = 2;
    d.roundingType = "morePrecision";
  } else if (priority === "auto") {
    d.roundingType = needSd ? "significantDigits" : "fractionDigits";
  } else {
    d.roundingType = priority;
  }
  if (inc !== 1) {
    if (d.roundingType !== "fractionDigits") throw new TypeError("RoundingType is not fractionDigits");
    if (d.maxFrac !== d.minFrac) throw new RangeError("maximumFractionDigits value is out of range.");
  }
  return d;
}

// Byte tags from lith-intl/src/parts.rs, indexed by ICU run.
export function __intl_parts(list: IntlParts, unit?: string): { type: string; value: string; unit?: string }[] {
  const names = ["literal", "integer", "group", "decimal", "fraction", "minusSign", "plusSign", "nan", "infinity", "percentSign", "currency", "unit", "compact", "exponentSeparator", "exponentMinusSign", "exponentInteger", "era", "year", "relatedYear", "yearName", "month", "day", "weekday", "dayPeriod", "hour", "minute", "second", "timeZoneName", "element"];
  const types = new Uint8Array(list.types);
  const bounds = new Uint32Array(list.utf16Bounds);
  const out: { type: string; value: string; unit?: string }[] = [];
  let start = 0;
  for (let i = 0; i < types.length; i++) {
    const end = bounds.at(i + 1)!;
    const type = names[types.at(i)!]!;
    const value = list.text.substring(start, end);
    if (unit !== undefined && type !== "literal") out.push({ type, value, unit });
    else out.push({ type, value });
    start = end;
  }
  return out;
}

/** A Unicode extension type value (3–8 alphanumerics, parts joined by -) */
export function isUnicodeType(s: string): boolean {
  const parts = s.split("-");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.length < 3 || p.length > 8) return false;
    for (let k = 0; k < p.length; k++) {
      const c = p.charCodeAt(k);
      if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122))) return false;
    }
  }
  return true;
}

/**
 * Value of a Unicode extension key in a tag (-u-nu-arab → arab). Values may have several parts (-u-ca-islamic-umalqura → islamic-umalqura):
 * all 3–8 character subtags after the key belong to it, up to the next key (2 characters) or the next singleton extension. null if absent.
 */
export function unicodeKeyword(tag: string, key: string): string | null {
  const at = tag.indexOf("-u-");
  if (at < 0) return null;
  const subs = tag.substring(at + 3).split("-");
  for (let i = 0; i < subs.length; i++) {
    const s = subs[i]!;
    if (s.length === 1) return null;
    if (s !== key) continue;
    let v = "";
    for (let k = i + 1; k < subs.length && subs[k]!.length > 2; k++) v = v.length === 0 ? subs[k]! : v + "-" + subs[k]!;
    return v;
  }
  return null;
}

/** Removes a Unicode extension key from a tag (-u-hc-h12 → empty; -u-hc-h12-nu-arab → -u-nu-arab) */
export function dropUnicodeKeyword(tag: string, key: string): string {
  const at = tag.indexOf("-u-");
  if (at < 0) return tag;
  const subs = tag.substring(at + 3).split("-");
  const kept: string[] = [];
  for (let i = 0; i < subs.length; i++) {
    if (subs[i] === key) {
      while (i + 1 < subs.length && subs[i + 1]!.length > 2) i++;
      continue;
    }
    kept.push(subs[i]!);
  }
  return kept.length === 0 ? tag.substring(0, at) : tag.substring(0, at + 3) + kept.join("-");
}

/** `tag` with the Unicode extension `key` set to `value`. */
export function withUnicodeKeyword(tag: string, key: string, value: string): string {
  const base = dropUnicodeKeyword(tag, key);
  const subs = base.split("-");
  const added = key + "-" + value;
  let at = subs.indexOf("u");
  if (at >= 0) {
    at++;
    while (at < subs.length && subs[at]!.length > 1) at++; // the end of this extension
    subs.splice(at, 0, added);
  } else {
    at = subs.indexOf("x"); // private use comes last
    subs.splice(at < 0 ? subs.length : at, 0, "u-" + added);
  }
  return subs.join("-");
}

// The numbering systems whose digits the native formatters have (all of them decimal). They ignore any other.
const NUMBERING_SYSTEMS = " adlm arab arabext beng cakm deva gujr guru hanidec khmr knda laoo latn mlym mymr nkoo olck orya tamldec telu thai tibt vaii ";

/**
 * ResolveLocale for `nu` (ECMA-402 §9.2.7): the option when it is supported, then the extension of `locale`. `format` is the tag for the native
 * formatter; `locale` keeps the extension only when it is what is used. `system` is "" when neither says anything.
 */
export function resolveNumberingSystem(locale: string, option: string): { format: string; locale: string; system: string } {
  const has = (system: string): boolean => system.length > 0 && NUMBERING_SYSTEMS.includes(" " + system + " ");
  const own = unicodeKeyword(locale, "nu") ?? "";
  if (has(option) && option !== own) {
    return { format: withUnicodeKeyword(locale, "nu", option), locale: dropUnicodeKeyword(locale, "nu"), system: option };
  }
  if (has(own)) return { format: locale, locale, system: own };
  const plain = dropUnicodeKeyword(locale, "nu");
  return { format: plain, locale: plain, system: "" };
}

// IsWellFormedCurrencyCode (ECMA-402 §6.3.1): exactly 3 ASCII letters. No regex literal here: a regex in the runtime would make every program
// generate match functions in a `<generated>` segment and fill __rx_run.
export function isCurrencyCode(s: string): boolean {
  if (s.length !== 3) return false;
  for (let k = 0; k < 3; k++) {
    const c = s.charCodeAt(k) | 32;
    if (c < 97 || c > 122) return false;
  }
  return true;
}

/** ECMA-402 "available simple units" (IsSanctionedSingleUnitIdentifier) */
export function sanctionedUnits(): string[] {
  return [
    "acre", "bit", "byte", "celsius", "centimeter", "day", "degree", "fahrenheit", "fluid-ounce", "foot", "gallon", "gigabit",
    "gigabyte", "gram", "hectare", "hour", "inch", "kilobit", "kilobyte", "kilogram", "kilometer", "liter", "megabit", "megabyte",
    "meter", "microsecond", "mile", "mile-scandinavian", "milliliter", "millimeter", "millisecond", "minute", "month", "nanosecond",
    "ounce", "percent", "petabyte", "pound", "second", "stone", "terabit", "terabyte", "week", "yard", "year",
  ];
}
