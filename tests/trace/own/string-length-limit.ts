// No string is longer than V8's limit of 2^29 - 24 code units, however it is made.
const n = (x: number): number => x;
const LIMIT = 2 ** 29 - 24;
function t(name: string, make: () => string): void {
  try {
    console.log(name, make().length);
  } catch (e) {
    console.log(name, (e as Error).name, (e as Error).message.startsWith("Invalid string length"));
  }
}
const quarter = "x".repeat(n(2 ** 27));
const wide = "é".repeat(n(1 << 20));
t("repeat", () => "x".repeat(n(LIMIT + 1)));
t("padStart", () => "x".padStart(n(LIMIT + 1)));
t("join", () => new Array<string>(n(600000)).fill("y".repeat(n(1000))).join(""));
t("join of wide", () => new Array<string>(n(600)).fill(wide).join(","));
t("concatenation", () => quarter + quarter + quarter + quarter);
t("template", () => `${quarter}${quarter}${quarter}${quarter}`);
t("replaceAll", () => "z".repeat(n(8)).replaceAll("z", quarter));
t("the limit", () => quarter + quarter + quarter + quarter.slice(n(24)));
t("+=", () => {
  let s = quarter;
  for (let i = 0; i < 3; i++) s += quarter;
  return s;
});
