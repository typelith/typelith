// Intl.Collator usage "search" keeps the locale's -u-kn (numeric) and -u-kf (caseFirst) keywords, and the numeric / caseFirst
// options still override them; only the tailoring data is the root search collation. resolvedOptions() reports what compare does.
// Expectations are Node 26's output. Locales are the configured lith.locales (sv / da are not); the words are ASCII only: CLDR gives
// de a search tailoring for "ä" (a primary difference) that icu_collator_data 2.4 does not ship.
const words = ["a10", "a2", "A2", "a1", "b", "B", "a", "A", "x9", "x10", "X10", "a-1", "a 2"];
const cases: [string, Intl.CollatorOptions][] = [
  ["de-u-kn-true", { usage: "search" }], ["de-u-kn", { usage: "search" }], ["de-u-kn-false", { usage: "search" }],
  ["de-u-kn-true", { usage: "search", numeric: false }], ["de", { usage: "search", numeric: true }], ["es-u-kn", { usage: "search" }],
  ["en-u-kn", { usage: "search" }], ["fr-u-kn-true", { usage: "search", sensitivity: "base" }], ["zh-u-kn", { usage: "search" }],
  ["de-u-kf-upper", { usage: "search" }], ["de-u-kf-lower", { usage: "search" }], ["ja-u-kf-upper", { usage: "search" }],
  ["de", { usage: "search", caseFirst: "upper" }], ["de-u-kf-upper", { usage: "search", caseFirst: "lower" }],
  ["de-u-kf-upper", { usage: "search", caseFirst: "false" }], ["en-u-kf-upper-kn", { usage: "search" }],
  ["en-u-kn-kf-upper", { usage: "search", sensitivity: "case" }], ["ru-u-kf-lower", { usage: "search" }], ["ar-u-kn-kf-upper", { usage: "search" }],
  ["de-u-kn-true", { usage: "sort" }], ["de-u-kf-upper", { usage: "sort" }],
];
for (const [loc, opts] of cases) {
  const c = new Intl.Collator(loc, opts);
  const r = c.resolvedOptions();
  console.log(loc, JSON.stringify(opts), c.compare("a2", "a10"), c.compare("a", "A"), c.compare("B", "b"), c.compare("x9", "X10"),
    JSON.stringify(words.slice().sort(c.compare)), r.locale, r.usage, r.numeric, r.caseFirst, r.sensitivity);
}
