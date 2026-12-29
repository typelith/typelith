// @deviation: #1 — A generic interface that holds a primitive is not an object: `as` one says so at once; Node checks nothing.
interface Tagged<T> { toFixed(digits?: number): string; readonly tag?: T }
interface Plain { toFixed(digits?: number): string; readonly tag?: string }
type Loose = { readonly tag?: string } | null;
const report = (name: string, run: () => unknown): void => {
  try { console.log(name, run()); } catch (e) { console.log(name, (e as Error).name); }
};
const five: Tagged<string> = 5;
const box: Tagged<string> = { toFixed: () => "box", tag: "t" };
const plain: Plain = 5;
report("generic", () => { const l = five as Loose; return l === null ? "null" : "an object"; });
report("not generic", () => { const l = plain as Loose; return l === null ? "null" : "an object"; });
report("object", () => (box as Loose)?.tag);
report("still a number", () => five.toFixed(1));
