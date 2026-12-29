// OrdinaryToPrimitive with the hint "string": any primitive that toString returns is taken, an object leaves it to valueOf.
const log: string[] = [];
const hook = (name: string, string: unknown, value: unknown): object => ({
  toString(): unknown { log.push(name + ".toString"); return string; },
  valueOf(): unknown { log.push(name + ".valueOf"); return value; },
});
const attempt = (f: () => string): string => { try { return JSON.stringify(f()); } catch (e) { return (e as Error).name; } };
for (const [name, string, value] of [
  ["number", 123, "no"], ["undefined", undefined, "no"], ["null", null, "no"], ["boolean", false, "no"], ["bigint", 5n, "no"],
  ["fallback", {}, 123], ["neither", {}, {}],
] as [string, unknown, unknown][]) {
  const x = hook(name, string, value);
  console.log(name, attempt(() => String(x)), attempt(() => `<${x}>`), attempt(() => [x, 1].join("+")), attempt(() => [x].join()));
}
console.log(log.length, log.filter((l) => l.endsWith("valueOf")).join());
console.log(String({ toString: 1, valueOf: () => 7 }), attempt(() => String({ toString: undefined, valueOf: () => ({}) })));
class Celsius { degrees: number; constructor(degrees: number) { this.degrees = degrees; } toString(): string { return this.degrees + "C"; } }
console.log(String(new Celsius(3)), `${new Celsius(4)}`, String({}), String([1, [2, null]]), String(new Error("e")), String(new Map()));
