// @deviation: #37 — Native NumberFormat uses ICU4X 2.4 CLDR 49 data (Node 26 is ICU 78 / CLDR 48), symbols and unit names of some languages differ; units ICU4X has no data for show the unit identifier; there is an extra no-break space between a currency code and NaN / ∞
const show = (loc: string, o: Intl.NumberFormatOptions, n: number): void => {
  console.log(loc, JSON.stringify(o), new Intl.NumberFormat(loc, o).format(n));
};
// ICU4X carries unit names only for length, area, mass, volume and duration; others (speed, temperature, digital, angle, X-per-Y) show the identifier
show("en", { style: "unit", unit: "kilometer-per-hour" }, 50);
show("en", { style: "unit", unit: "celsius" }, 21.5);
show("en", { style: "unit", unit: "megabyte", unitDisplay: "long" }, 3);
// long unit names: English kilograms is preferred; the root locale's kg must not shadow it
show("en", { style: "unit", unit: "kilogram", unitDisplay: "long" }, 2);
// full currency names in zh / ja: CLDR 49 has a space between number and name
show("zh-Hans", { style: "currency", currency: "USD", currencyDisplay: "name" }, 3);
show("ja", { style: "currency", currency: "USD", currencyDisplay: "name" }, 3);
// the yen symbol in fr / es
show("fr", { style: "currency", currency: "JPY" }, 1000);
// en-IN accounting format: CLDR 49 uses Indian grouping, Node uses Western grouping
show("en-IN", { style: "currency", currency: "INR", currencySign: "accounting" }, -1234567.5);
// French keeps a narrow no-break space (U+202F) between kilometer value and unit
show("fr", { style: "unit", unit: "kilometer" }, 12);
// NaN is localized per language, Russian keeps U+00A0, Traditional Chinese percent keeps %
show("ru", {}, NaN);
show("zh-Hant", { style: "percent" }, NaN);
// between a currency code and NaN / ∞: ICU4X still inserts a no-break space, ICU4C only when next to digits
show("en", { style: "currency", currency: "EUR", currencyDisplay: "code" }, NaN);
show("en", { style: "currency", currency: "EUR", currencyDisplay: "code" }, -Infinity);
