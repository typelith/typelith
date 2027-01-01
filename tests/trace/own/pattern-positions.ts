// A pattern or a class value in every place where a statement or an expression may stand without a block.
function pair(tag: string, a: number, b: number): [number, number] {
  console.log("pair", tag);
  return [a, b];
}
function branch(flag: boolean): string {
  let a = 0, b = 0;
  if (flag) [a, b] = pair("then", 1, 2);
  else ({ a, b } = { a: 3, b: 4 });
  return a + "," + b;
}
console.log(branch(true), branch(false));

let x = 0, y = 0;
while (x < 2) [x, y] = pair("while", x + 1, x * 10);
console.log(x, y);
do [x, y] = pair("do", x + 1, x * 10); while (x < 4);
console.log(x, y);

let turns = 0;
for (let [i, end] = pair("init", 0, 3); i < end; [i, end] = pair("update", i + 1, end)) turns += i;
console.log(turns);
for ([x, y] = pair("assign", 0, 2); ([turns] = [x]), turns < y; x++) console.log("body", x);
for (const { k, v = 9 } of [{ k: 1 }, { k: 2, v: 3 }] as { k: number; v?: number }[]) console.log(k, v);
for ([x, y] of [pair("of", 5, 6), pair("of", 7, 8)]) console.log(x, y);
for (const [key, value] of new Map([["m", 1], ["n", 2]])) console.log(key, value);

outer: for (const [p, q] of [[1, 2], [3, 4], [5, 6]]) {
  inner: while (true) {
    [x, y] = [y, x];
    if (p === 3) continue outer;
    if (q === 6) break outer;
    break inner;
  }
  console.log("after", p, q);
}
one: [x, y] = pair("labelled", 11, 12);
console.log(x, y);

function choose(n: number): string {
  let s = "", t = "";
  switch (n) {
    case 0: [s, t] = ["zero", "none"]; break;
    case 1: const [u, w] = ["one", "first"]; s = u; t = w;
    case 2: ({ s, t } = { s: s + "+", t: t + "-" }); break;
    default: const { length } = "four"; s = String(length);
  }
  return s + "/" + t;
}
console.log(choose(0), choose(1), choose(2), choose(3));

class Res {
  readonly name: string;
  constructor(name: string) { this.name = name; console.log("open", name); }
  [Symbol.dispose](): void { console.log("close", this.name); }
}
function held(n: number): void {
  if (n > 0) { using r = new Res("if" + n); console.log("in", r.name); }
  else { using r = new Res("else"); console.log("in", r.name); }
  let k = 0;
  while (k < 2) { using r = new Res("while" + k); k++; if (k === 1) continue; console.log("in", r.name); }
  do { using r = new Res("do"); const { name } = r; console.log("in", name); } while (false);
  block: { using r = new Res("label"); if (n === 2) break block; console.log("never", r.name); }
  switch (n) { case 2: { using r = new Res("case"); console.log("in", r.name); } }
}
held(1);
held(0);

class Base {
  static made = 0;
  static readonly names: string[] = [];
  id = ++Base.made;
  tag = "base" + this.id;
  size: number;
  constructor(size = 1, { step = 2 }: { step?: number } = {}) { this.size = size + step; Base.names.push(this.tag); }
}
class Derived extends Base {
  static twice = Base.made * 2;
  extra = this.size * 10;
  mark: string;
  constructor(size = 5, [more, rest = 7]: [number, number?] = [3], mark = `m${more}`) {
    super(size + more, { step: rest });
    this.extra += rest;
    this.mark = mark;
  }
}
class Plain extends Derived { last = this.extra + 1; }
const kinds: (new () => Base)[] = [Base, Derived, Plain, class extends Base { own = 1; }];
for (const Kind of kinds) { const o = new Kind(); console.log(o.id, o.tag, o.size, JSON.stringify(o)); }
if (kinds.length > 3) for (const Kind of kinds) if (Kind === Derived) x = new Kind().size; else y = new Kind().size;
console.log(x, y, Base.made, Derived.twice, Base.names.join());
const made = [1, 2].map(() => new (class { v = ++turns; w = this.v * 2; static s = "st"; })());
console.log(JSON.stringify(made));
const pick = (flag: boolean) => (flag ? new Derived(1, [2]) : new Plain());
console.log(pick(true).mark, pick(false).mark, new Derived(undefined, [4, 1], "z").size);
