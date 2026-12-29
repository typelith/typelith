// @tz: UTC
// Compare the string and projected columns, including UTF-16 offsets.
const date = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "long", year: "numeric" });
const leap = Date.UTC(2024, 1, 29);
console.log(date.format(leap), JSON.stringify(date.formatToParts(leap)));
const number = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 3 });
console.log(number.format(-1234.567), JSON.stringify(number.formatToParts(-1234.567)));
const list = new Intl.ListFormat("en");
const items = ["a🌱", "é", "𐐀"];
console.log(list.format(items), JSON.stringify(list.formatToParts(items)));
console.log(new Intl.Collator("en", { numeric: true }).compare("v2", "v10"));
console.log(new Intl.PluralRules("en", { minimumFractionDigits: 1 }).select(1));
const words = new Intl.Segmenter("en", { granularity: "word" }).segment("a b c d e 🌱 z");
for (const i of [0, 8, 10, 11, 13]) console.log(JSON.stringify(words.containing(i)));
console.log(words.containing(8) === words.containing(8));
let calls = 0;
const unit = { toString(): string { calls++; return calls === 1 ? "days" : "hours"; } };
const relative: { formatToParts(n: number, u: unknown): unknown } = new Intl.RelativeTimeFormat("en");
console.log(JSON.stringify(relative.formatToParts(-2, unit)), calls);
console.log(new Intl.Collator("en-u-kn").compare("v2", "v10"), new Intl.Collator("en-u-kn", { numeric: false }).compare("v2", "v10"));
