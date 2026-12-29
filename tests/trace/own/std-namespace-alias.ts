// Const aliases of std namespace objects (Intl, Temporal) behave like the namespace itself.
function t(label: string, f: () => unknown): void {
  try { console.log(label + ":", String(f())); } catch (e) { console.log(label + ":", (e as Error).name); }
}
const I = Intl;
t("typeof I", () => typeof I);
t("same", () => I === Intl);
t("new NumberFormat", () => new I.NumberFormat("en-US").format(1234.5));
t("instanceof", () => new Intl.NumberFormat("en-US") instanceof I.NumberFormat);
t("class same", () => I.DateTimeFormat === Intl.DateTimeFormat);
t("dtf", () => new I.DateTimeFormat("en-US", { timeZone: "UTC" }).format(new Date(0)));
t("static", () => I.NumberFormat.supportedLocalesOf(["en-US"]).join(","));
t("getCanonicalLocales", () => I.getCanonicalLocales("EN-us").join(","));
t("toString", () => String(I));
function local(): string {
  const L = Intl;
  return new L.PluralRules("en-US").select(1);
}
t("local alias", local);
const { NumberFormat } = Intl;
t("destructured", () => new NumberFormat("en-US").format(0.5));
// alias of a namespace member chain, an alias of an alias, and instanceof through the alias inside an expression
const NF = I.NumberFormat;
const II = I;
t("alias of alias", () => new II.Collator("en").compare("a", "b"));
t("member alias", () => new NF("en-US").format(2) + "/" + (NF === Intl.NumberFormat));
let calls = 0;
function value(): unknown { calls++; return new Intl.PluralRules("en"); }
t("instanceof order", () => [value() instanceof I.PluralRules, value() instanceof II.NumberFormat, calls].join(","));
// the other built-in namespace objects as values
t("namespaces", () => [String(Math), String(JSON), String(Reflect), String(Atomics), String(Intl)].join(" "));
t("namespace typeof", () => [typeof Math, typeof JSON, typeof Reflect, typeof Atomics, typeof Intl].join(" "));
