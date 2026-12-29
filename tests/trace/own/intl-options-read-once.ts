// Intl constructors read each option once.
let log: string[] = [];
/** The first value the first time, the second from then on. */
function twice<T>(name: string, first: T, second: T): () => T {
  let read = false;
  return () => { log.push(name); const value = read ? second : first; read = true; return value; };
}
const run = (f: () => string): string => {
  log = [];
  try { return f() + " " + log.join(); } catch (e) { return (e as Error).name + " " + log.join(); }
};

const currency = twice("currency", "USD", "JPY"), unit = twice("unit", "meter", "liter"), zone = twice("timeZone", "UTC", "Asia/Tokyo");
const calendar = twice("calendar", "gregory", "x"), numeric = twice("numeric", true, false);
const digits = [0, 1, 2].map(() => twice("numberingSystem", "latn", "x"));
console.log(run(() => {
  const f = new Intl.NumberFormat("en", { style: "currency", get currency() { return currency(); }, get numberingSystem() { return digits[0]!(); } });
  return f.format(1.5) + " " + f.resolvedOptions().currency;
}));
console.log(run(() => new Intl.NumberFormat("en", { style: "unit", get unit() { return unit(); } }).format(2)));
console.log(run(() => new Intl.DateTimeFormat("en", {
  get calendar() { return calendar(); }, get numberingSystem() { return digits[1]!(); }, get timeZone() { return zone(); }, hour: "numeric", hourCycle: "h23",
}).format(0)));
console.log(run(() => new Intl.RelativeTimeFormat("en", { get numberingSystem() { return digits[2]!(); } }).format(1, "day")));
console.log(run(() => String(new Intl.Locale("en", { get numeric() { return numeric(); } }).numeric)));

