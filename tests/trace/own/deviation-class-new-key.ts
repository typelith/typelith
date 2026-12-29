// @deviation: #28 — Reflect.set writes only the @reflect members of a class instance, those of built-in classes included, and throws for another key (V8 adds it and answers true).
class Point { constructor(public x: number) {} }
const bytes = new Uint8Array([7, 8]);
for (const [name, target] of [["typed array", bytes], ["Map", new Map<string, number>()], ["class", new Point(1)]] as const) {
  try { console.log(name, Reflect.set(target, "tag", "t")); }
  catch (e) { console.log(name, (e as Error).name); }
}
console.log(Object.keys(bytes).join());
