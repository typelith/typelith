// Generates tests/number-cases.txt: formatToParts of Node (V8 + ICU) for a set of NumberFormat options and numbers, with its resolvedOptions
// (the Rust test uses the resolved options directly and tests only the lith-intl layer).
//   node crates/lith-intl/tests/gen-cases.mjs > crates/lith-intl/tests/number-cases.txt
// First row holds inputs. Each following row holds locale, resolved options and one parts column per input.
const locales = ['en', 'en-IN', 'zh-Hans', 'de', 'fr', 'ja', 'ru', 'ar', 'ar-EG'];
const optionSets = [
  {},
  { maximumFractionDigits: 0 },
  { minimumFractionDigits: 2 },
  { maximumSignificantDigits: 3 },
  { minimumIntegerDigits: 3 },
  { useGrouping: false },
  { signDisplay: 'always' },
  { signDisplay: 'exceptZero' },
  { roundingMode: 'floor', maximumFractionDigits: 1 },
  { roundingIncrement: 5, maximumFractionDigits: 2, minimumFractionDigits: 2 },
  { style: 'percent' },
  { style: 'percent', maximumFractionDigits: 1 },
  { style: 'currency', currency: 'USD' },
  { style: 'currency', currency: 'EUR' },
  { style: 'currency', currency: 'JPY' },
  { style: 'currency', currency: 'CNY', currencyDisplay: 'code' },
  { style: 'currency', currency: 'USD', currencyDisplay: 'name' },
  { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' },
  { style: 'currency', currency: 'USD', currencySign: 'accounting' },
  { style: 'unit', unit: 'kilometer' },
  { style: 'unit', unit: 'kilogram', unitDisplay: 'long' },
  { style: 'unit', unit: 'hour', unitDisplay: 'narrow' },
  { notation: 'compact' },
  { notation: 'compact', compactDisplay: 'long' },
  { notation: 'scientific' },
  { notation: 'engineering' },
  { notation: 'compact', style: 'currency', currency: 'USD' },
];
const values = [0, 1, -1, 1.5, 1234.5678, -1234567.891, 0.000123, 999999];
const flat = (o) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(';');
console.log(values.join('\t'));
for (const l of locales) for (const o of optionSets) {
  const f = new Intl.NumberFormat(l, o);
  const parts = values.map(v => f.formatToParts(v).map(p => `${p.type}:${p.value}`).join('\u0001'));
  console.log([l, flat(f.resolvedOptions()), ...parts].join('\t'));
}
