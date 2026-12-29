// {n, number[, style]} and {d, date[, style]}: standard Intl.NumberFormat / DateTimeFormat, formatters cached per (locale, style).
// Plural categories: standard Intl.PluralRules, cached per (locale, cardinal / ordinal). Node / browser and native (ICU4X) share this code.
const numbers = new Map<string, Intl.NumberFormat>();
const dates = new Map<string, Intl.DateTimeFormat>();

function numberFormat(locale: string, style: string): Intl.NumberFormat {
  const key = locale + '\u0000' + style;
  const have = numbers.get(key);
  if (have !== undefined) return have;
  let f: Intl.NumberFormat;
  if (style === 'percent') f = new Intl.NumberFormat(locale, { style: 'percent' });
  else if (style === 'integer') f = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  else if (style === 'compact') f = new Intl.NumberFormat(locale, { notation: 'compact' });
  else f = new Intl.NumberFormat(locale);
  numbers.set(key, f);
  return f;
}

export function formatNumber(locale: string, n: number, style: string): string {
  return numberFormat(locale, style).format(n);
}

function dateFormat(locale: string, style: string): Intl.DateTimeFormat {
  const key = locale + '\u0000' + style;
  const have = dates.get(key);
  if (have !== undefined) return have;
  let f: Intl.DateTimeFormat;
  if (style === 'full') f = new Intl.DateTimeFormat(locale, { dateStyle: 'full' });
  else if (style === 'long') f = new Intl.DateTimeFormat(locale, { dateStyle: 'long' });
  else if (style === 'medium') f = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  else if (style === 'short') f = new Intl.DateTimeFormat(locale, { dateStyle: 'short' });
  else f = new Intl.DateTimeFormat(locale);
  dates.set(key, f);
  return f;
}

export function formatDate(locale: string, time: number, style: string): string {
  return dateFormat(locale, style).format(time);
}

const rules = new Map<string, Intl.PluralRules>();

export function pluralCategory(locale: string, n: number, ordinal: boolean): string {
  const key = (ordinal ? 'o' : 'c') + locale;
  let r = rules.get(key);
  if (r === undefined) {
    r = new Intl.PluralRules(locale, { type: ordinal ? 'ordinal' : 'cardinal' });
    rules.set(key, r);
  }
  return r.select(n);
}
