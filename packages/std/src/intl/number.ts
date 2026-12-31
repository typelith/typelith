import { isCurrencyCode, sanctionedUnits, isUnicodeType, resolveNumberingSystem } from "./options.js";
import { __PlatformObject } from "../values/platform.js";
import { is } from "lith:internal:core";
// Intl.NumberFormat, Intl.PluralRules and Number.prototype.toLocaleString: options are read, validated and defaulted per ECMA-402
// (ES2023), with V8's error messages; formatting and plural rules are in Rust (crates/lith-intl, ICU4X + CLDR).
// Behaviour can differ from V8.
import type { IntlDigitOptions } from "./options.js";
import type { Opaque } from "lith:internal:system";
import {
  intlNumberCurrencyDigits, intlNumberFormat, intlNumberFormatString, intlNumberLocale, intlNumberNew, intlNumberNumberingSystem,
  intlNumberParts, intlNumberPartsString, intlPluralCategories, intlPluralNew, intlPluralSelect, intlPluralSelectRange,
} from "lith:internal:system";
import { RangeError, TypeError } from "../values/errors.js";
import { __toNumber, __rt_toString, __rt_truthy } from "../values/core.js";
import { __newObject, __objSet } from "../values/object.js";
import {
  __intl_language, __intl_digitOptions, __intl_optionsObject, __intl_parts, __intl_requestedLocales, __intl_resolveLocale, __intl_stringOption,
  __intl_supportedLocalesOf,
} from "./options.js";

// ---- Shared ------------------------------------------------------------------------------------------------

/** The digit options part of resolvedOptions (V8's key order). With morePrecision / lessPrecision, V8's PluralRules gives only the two significant digit items */
function digitsResolved(o: Record<string, unknown>, d: IntlDigitOptions, plural: boolean): void {
  __objSet(o, "minimumIntegerDigits", d.minInt);
  if (d.roundingType !== "significantDigits" && !(plural && d.roundingType !== "fractionDigits")) {
    __objSet(o, "minimumFractionDigits", d.minFrac);
    __objSet(o, "maximumFractionDigits", d.maxFrac);
  }
  if (d.roundingType !== "fractionDigits") {
    __objSet(o, "minimumSignificantDigits", d.minSig);
    __objSet(o, "maximumSignificantDigits", d.maxSig);
  }
}

function roundingResolved(o: Record<string, unknown>, d: IntlDigitOptions): void {
  __objSet(o, "roundingIncrement", d.increment);
  __objSet(o, "roundingMode", d.mode);
  __objSet(o, "roundingPriority", d.roundingType === "morePrecision" || d.roundingType === "lessPrecision" ? d.roundingType : "auto");
  __objSet(o, "trailingZeroDisplay", d.stripIfInteger ? "stripIfInteger" : "auto");
}

// ---- PluralRules -----------------------------------------------------------------------------------------

export class PluralRules extends __PlatformObject {
  get "@@toStringTag"(): string { return "Intl.PluralRules"; }
  #h: Opaque;
  #locale: string;
  #type: string;
  #notation: string;
  #compactDisplay: string;
  #digits: IntlDigitOptions;
  #categories: string[];

  constructor(locales?: unknown, options?: unknown) {
    super();
    const req = __intl_requestedLocales(locales);
    let type = "cardinal";
    let notation = "standard";
    let compactDisplay = "short";
    const has = __intl_optionsObject(options);
    if (has) {
      const o = options as { localeMatcher?: unknown; type?: unknown; notation?: unknown };
      __intl_stringOption(o.localeMatcher, ["lookup", "best fit"], "localeMatcher", "Intl.PluralRules", "best fit");
      type = __intl_stringOption(o.type, ["cardinal", "ordinal"], "type", "Intl.PluralRules", "cardinal");
      notation = __intl_stringOption(o.notation, ["standard", "scientific", "engineering", "compact"], "notation", "Intl.PluralRules", "standard");
    }
    this.#type = type;
    this.#notation = notation;
    this.#digits = __intl_digitOptions(options, 0, 3, notation === "compact", "Intl.PluralRules");
    if (has) {
      const o = options as { compactDisplay?: unknown };
      compactDisplay = __intl_stringOption(o.compactDisplay, ["short", "long"], "compactDisplay", "Intl.PluralRules", "short");
    }
    this.#compactDisplay = compactDisplay;
    const locale = __intl_resolveLocale(req, []);
    // V8's PluralRules lists available locales by language only (plural rules do not vary by region or script, except pt-PT): resolvedOptions().locale is the language subtag
    const lang = __intl_language(locale);
    this.#locale = lang === "pt" && (locale === "pt-PT" || locale.startsWith("pt-PT-")) ? "pt-PT" : lang;
    const d = this.#digits;
    this.#h = intlPluralNew(locale, type === "ordinal",
      d.minInt, d.minFrac, d.maxFrac, d.minSig, d.maxSig, d.roundingType, d.increment, d.mode, d.stripIfInteger);
    this.#categories = intlPluralCategories(this.#h);
  }

  select(n: unknown): string {
    return intlPluralSelect(this.#h, __toNumber(n));
  }

  selectRange(start: unknown, end: unknown): string {
    if (is.undefined(start)) throw new TypeError("Invalid startRange : undefined");
    if (is.undefined(end)) throw new TypeError("Invalid endRange : undefined");
    const x = __toNumber(start);
    const y = __toNumber(end);
    if (x !== x) throw new RangeError("Invalid startRange : NaN");
    if (y !== y) throw new RangeError("Invalid endRange : NaN");
    return intlPluralSelectRange(this.#h, x, y);
  }

  resolvedOptions(): unknown {
    const o = __newObject();
    __objSet(o, "locale", this.#locale);
    __objSet(o, "type", this.#type);
    __objSet(o, "notation", this.#notation);
    if (this.#notation === "compact") __objSet(o, "compactDisplay", this.#compactDisplay);
    digitsResolved(o, this.#digits, true);
    __objSet(o, "pluralCategories", this.#categories.slice());
    roundingResolved(o, this.#digits);
    return o;
  }

  static supportedLocalesOf(locales: unknown, options?: unknown): string[] {
    return __intl_supportedLocalesOf(locales, options, "Intl.PluralRules");
  }
}

// ---- NumberFormat ----------------------------------------------------------------------------------------

type NumberOptions = {
  localeMatcher?: unknown; numberingSystem?: unknown; style?: unknown; currency?: unknown; currencyDisplay?: unknown;
  currencySign?: unknown; unit?: unknown; unitDisplay?: unknown; notation?: unknown; compactDisplay?: unknown;
  useGrouping?: unknown; signDisplay?: unknown;
};

const CTOR = "Intl.NumberFormat";

function sanctionedUnit(u: string): boolean {
  return sanctionedUnits().indexOf(u) >= 0;
}

/** IsWellFormedUnitIdentifier: a simple unit, or <simple>-per-<simple> */
function wellFormedUnit(u: string): boolean {
  if (sanctionedUnit(u)) return true;
  const i = u.indexOf("-per-");
  if (i < 0) return false;
  return sanctionedUnit(u.substring(0, i)) && sanctionedUnit(u.substring(i + 5));
}

/** 3 ASCII letters → upper case; empty string if invalid */
function currencyCode(s: string): string {
  if (!isCurrencyCode(s)) return "";
  return s.toUpperCase();
}

export class NumberFormat extends __PlatformObject {
  get "@@toStringTag"(): string { return "Intl.NumberFormat"; }
  #h: Opaque;
  #locale: string;
  #numberingSystem: string;
  #style: string;
  #currency: string;
  #currencyDisplay: string;
  #currencySign: string;
  #unit: string;
  #unitDisplay: string;
  #notation: string;
  #compactDisplay: string;
  // "auto" / "always" / "min2", or "" for false
  #useGrouping: string;
  #signDisplay: string;
  #digits: IntlDigitOptions;

  constructor(locales?: unknown, options?: unknown) {
    super();
    const req = __intl_requestedLocales(locales);
    const has = __intl_optionsObject(options);
    const o = has ? options as NumberOptions : ({} as NumberOptions);
    __intl_stringOption(o.localeMatcher, ["lookup", "best fit"], "localeMatcher", CTOR, "best fit");
    let nu = "";
    const nuOption = o.numberingSystem;
    if (!is.undefined(nuOption)) {
      nu = __rt_toString(nuOption);
      if (!isUnicodeType(nu)) throw new RangeError(`Invalid numberingSystem : ${nu}`);
    }
    const resolved = resolveNumberingSystem(__intl_resolveLocale(req, ["nu"]), nu);
    // SetNumberFormatUnitOptions
    const style = __intl_stringOption(o.style, ["decimal", "percent", "currency", "unit"], "style", CTOR, "decimal");
    let currency = "";
    const currencyOption = o.currency;
    if (!is.undefined(currencyOption)) {
      const c = __rt_toString(currencyOption);
      currency = currencyCode(c);
      if (currency.length === 0) throw new RangeError(`Invalid currency code : ${c}`);
    }
    const currencyDisplay = __intl_stringOption(o.currencyDisplay, ["code", "symbol", "narrowSymbol", "name"], "currencyDisplay", CTOR, "symbol");
    const currencySign = __intl_stringOption(o.currencySign, ["standard", "accounting"], "currencySign", CTOR, "standard");
    let unit = "";
    const unitOption = o.unit;
    if (!is.undefined(unitOption)) {
      unit = __rt_toString(unitOption);
      if (!wellFormedUnit(unit)) throw new RangeError(`Invalid unit argument for Intl.NumberFormat() '${unit}'`);
    }
    const unitDisplay = __intl_stringOption(o.unitDisplay, ["short", "narrow", "long"], "unitDisplay", CTOR, "short");
    if (style === "currency" && currency.length === 0) throw new TypeError("Currency code is required with currency style.");
    if (style === "unit" && unit.length === 0) throw new TypeError("Invalid unit argument for Intl.NumberFormat() ''");
    this.#style = style;
    this.#currency = currency;
    this.#currencyDisplay = currencyDisplay;
    this.#currencySign = currencySign;
    this.#unit = unit;
    this.#unitDisplay = unitDisplay;
    // Notation and digits
    const notation = __intl_stringOption(o.notation, ["standard", "scientific", "engineering", "compact"], "notation", CTOR, "standard");
    this.#notation = notation;
    let mnfd = 0;
    let mxfd = style === "percent" ? 0 : 3;
    if (style === "currency" && notation === "standard") {
      mnfd = intlNumberCurrencyDigits(currency);
      mxfd = mnfd;
    }
    this.#digits = __intl_digitOptions(options, mnfd, mxfd, notation === "compact", CTOR);
    this.#compactDisplay = __intl_stringOption(o.compactDisplay, ["short", "long"], "compactDisplay", CTOR, "short");
    // GetBooleanOrStringNumberFormatOption (useGrouping)
    const dflt = notation === "compact" ? "min2" : "auto";
    let grouping = dflt;
    const g = o.useGrouping;
    if (!is.undefined(g)) {
      if (g === true) grouping = "always";
      else if (!__rt_truthy(g)) grouping = "";
      else {
        const s = __rt_toString(g);
        if (s === "true" || s === "false") grouping = dflt;
        else if (s === "min2" || s === "auto" || s === "always") grouping = s;
        else throw new RangeError(`Value ${s} out of range for ${CTOR} options property useGrouping`);
      }
    }
    this.#useGrouping = grouping;
    this.#signDisplay = __intl_stringOption(o.signDisplay, ["auto", "never", "always", "exceptZero", "negative"], "signDisplay", CTOR, "auto");
    const d = this.#digits;
    this.#h = intlNumberNew(resolved.locale, resolved.system, style, currency, currencyDisplay, currencySign, unit, unitDisplay, notation,
      this.#compactDisplay, grouping.length === 0 ? "false" : grouping, this.#signDisplay,
      d.minInt, d.minFrac, d.maxFrac, d.minSig, d.maxSig, d.roundingType, d.increment, d.mode, d.stripIfInteger);
    this.#locale = intlNumberLocale(this.#h);
    this.#numberingSystem = intlNumberNumberingSystem(this.#h);
  }

  // As in DateTimeFormat: format is a getter giving a bound function
  #bound: ((value: unknown) => string) | null = null;
  get format(): (value: unknown) => string {
    let f = this.#bound;
    if (f === null) {
      const h = this.#h;
      f = (value: unknown): string => {
        if (is.string(value)) {
          const r = intlNumberFormatString(h, value as string);
          if (r !== undefined) return r;
        }
        return intlNumberFormat(h, __toNumber(value));
      };
      this.#bound = f;
    }
    return f;
  }

  formatToParts(value: unknown): { type: string; value: string }[] {
    if (is.string(value)) {
      const r = intlNumberPartsString(this.#h, value as string);
      // A number always has at least one part. Non-decimal input needs ToNumber.
      if (r.text.length !== 0) return __intl_parts(r);
    }
    return __intl_parts(intlNumberParts(this.#h, __toNumber(value)));
  }

  resolvedOptions(): unknown {
    const o = __newObject();
    __objSet(o, "locale", this.#locale);
    __objSet(o, "numberingSystem", this.#numberingSystem);
    __objSet(o, "style", this.#style);
    if (this.#style === "currency") {
      __objSet(o, "currency", this.#currency);
      __objSet(o, "currencyDisplay", this.#currencyDisplay);
      __objSet(o, "currencySign", this.#currencySign);
    }
    if (this.#style === "unit") {
      __objSet(o, "unit", this.#unit);
      __objSet(o, "unitDisplay", this.#unitDisplay);
    }
    digitsResolved(o, this.#digits, false);
    __objSet(o, "useGrouping", this.#useGrouping.length === 0 ? false : this.#useGrouping);
    __objSet(o, "notation", this.#notation);
    if (this.#notation === "compact") __objSet(o, "compactDisplay", this.#compactDisplay);
    __objSet(o, "signDisplay", this.#signDisplay);
    roundingResolved(o, this.#digits);
    return o;
  }

  static supportedLocalesOf(locales: unknown, options?: unknown): string[] {
    return __intl_supportedLocalesOf(locales, options, CTOR);
  }
}

/** Number.prototype.toLocaleString: without arguments, one default formatter is reused */
let defaultNumberFormat: NumberFormat | null = null;

export function Number$toLocaleString(self: number, locales?: unknown, options?: unknown): string {
  if (is.undefined(locales) && is.undefined(options)) {
    let nf = defaultNumberFormat;
    if (nf === null) {
      nf = new NumberFormat(undefined, undefined);
      defaultNumberFormat = nf;
    }
    return nf.format(self);
  }
  return new NumberFormat(locales, options).format(self);
}

export {
  NumberFormat as __lib_Intl$NumberFormat,
  PluralRules as __lib_Intl$PluralRules,
  Number$toLocaleString as __lib_Number$prototype$toLocaleString,
};
