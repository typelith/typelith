// object spread: when the source type has many optional members (more than 16 presence shapes, core takes the fallback), members absent from the source do not override same-named ones written before
interface Opts {
  a?: string;
  b?: string;
  c?: number;
  d?: boolean;
  e?: string;
  f?: string;
}
const few: Opts = { c: 3 };
const all: Opts = { a: "A", b: "B", c: 1, d: true, e: "E", f: "F" };
const none: Opts = {};
for (const o of [few, all, none]) {
  const x: Opts = { a: "x", c: 9, ...o };
  const y: Opts = { ...o, a: "y" };
  const z = { b: "z", ...o, f: "last" };
  // key order follows the declaration order of the static type; only values and presence are checked here
  console.log(JSON.stringify(x), x.a, x.c, y.a, y.c, JSON.stringify(z), z.b);
}
function pick(i: number): Opts | undefined {
  return i > 0 ? all : undefined;
}
for (const i of [0, 1]) {
  const m: Opts = { a: "keep", e: "e", ...pick(i) };
  console.log(JSON.stringify(m), m.a);
}
