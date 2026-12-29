// S1: own keys, own reads, descriptors and the ToPrimitive probe all come from TypeInfo.members (object/ext.rs).
let calls = 0;
const lit = {
  b: 1,
  m(): number { return this.b; },
  get g(): number { calls++; return this.b + 1; },
  set g(v: number) { this.b = v; },
  set w(v: number) { this.b = v * 2; },
  a: "x",
};
console.log(Object.keys(lit).join(","));
console.log(calls, JSON.stringify(Object.entries(lit).map(([k, v]) => [k, typeof v])), calls);
const acc = { n: 1, get g(): number { calls++; return 2; }, set g(v: number) {}, set w(v: number) {} };
console.log(acc);
console.log(calls);
const vals = Object.values(lit);
console.log((vals[1] as (this: unknown) => number).call(lit), vals[2], vals[3], calls);
class P {
  x = 1;
  y = "y";
  get g(): number { return this.x; }
  m(): number { return this.x; }
  toString(): string { return "P(" + this.x + ")"; }
}
const p = new P();
console.log(Object.keys(p).join(","), Object.hasOwn(p, "m"), Object.hasOwn(p, "g"), Object.hasOwn(p, "x"));
console.log(`${p}`, String(p), p + "!");
class Q extends P {
  z = true;
  valueOf(): number { return 40 + this.x; }
}
const q = new Q();
console.log(Object.keys(q).join(","), +q, `${q}`, Number(q) + 1);
const d: Record<string, unknown> = { k: 1, j: 2 };
delete d.k;
d["5"] = 5;
d.k = 3;
d["1"] = 1;
console.log(Object.keys(d).join(","), JSON.stringify(d));
class Statics {
  static count = 2;
  static label = "s";
  static make(): Statics { return new Statics(); }
  static get size(): number { return 3; }
}
class SubStatics extends Statics {
  static extra = 1;
}
console.log(Object.keys(Statics).join(","), Object.keys(SubStatics).join(","));
console.log(Object.hasOwn(Statics, "count"), Object.hasOwn(Statics, "make"), Object.hasOwn(Statics, "size"), Object.hasOwn(Statics, "prototype"), Object.hasOwn(Statics, "nope"));
console.log(Object.hasOwn(SubStatics, "extra"), Object.hasOwn(SubStatics, "count"), Object.hasOwn(SubStatics, "make"), Object.hasOwn(SubStatics, "prototype"));
console.log(Reflect.has(SubStatics, "count"), Reflect.has(Statics, "label"), Reflect.has(SubStatics, "nope"));
class Num {
  static valueOf(): number { return 7; }
}
class SubNum extends Num {}
console.log(Number(Num), Number(SubNum) + 1);
const m = /(?<word>b+)c/.exec("abbc")!;
console.log(Object.hasOwn(m, "index"), Object.hasOwn(m, "input"), Object.hasOwn(m, "groups"), Object.hasOwn(m, "indices"), Object.hasOwn(m, "length"), Object.hasOwn(m, "0"));
const plain = ["a"];
console.log(Object.hasOwn(plain, "index"), Object.hasOwn(plain, "input"), Object.hasOwn(plain, "groups"));
const re = /x/g;
console.log(Object.hasOwn(re, "lastIndex"), Object.keys(re).length);
const strGetter = { get toString(): () => string { calls++; return () => "via getter"; } };
console.log(`${strGetter}`, calls);
const noString = { toString: undefined as (() => string) | undefined, valueOf(): number { return 9; } };
console.log(`${noString}`);
function named(a: number, b: number): number { return a + b; }
console.log(named.name, named.length, Statics.name, (class {}).name === "");
