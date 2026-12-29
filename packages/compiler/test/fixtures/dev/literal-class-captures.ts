// Literal classes capturing outer locals: member bodies are written as usual and t6-closures lets the instance carry the captures: initialized read-only ones
// store the value (`$cap$x`), written or TDZ ones store a box shared with the outer scope (`$box$x`). Covers: a counter shared with the outer function and another closure, `x++` with its value used,
// destructuring writes, bindings captured before initialization, per-iteration loop variables, nested literals, `...o` in a literal, and hidden fields not enumerated / `in`.
function makeCounter(label: string) {
  let count = 0;
  const bump = (): void => {
    count += 10;
  };
  const c = {
    calls: 0,
    get value(): number {
      return count;
    },
    inc(): number {
      this.calls++;
      return count++;
    },
    view() {
      const calls = this.calls;
      return { tag: "v", get shown(): string { return label + "=" + count + "/" + calls + this.tag; } };
    },
  };
  count = 5;
  return { c, bump, read: (): number => count };
}
const k = makeCounter("k");
console.log(k.c.value, k.c.inc(), k.c.inc(), k.read());
k.bump();
console.log(k.c.value, k.c.view().shown, k.c.calls);

function swapper(): string {
  let a = 1;
  let b = 2;
  const o = {
    n: 0,
    swap(): void {
      [a, b] = [b, a];
      this.n++;
    },
    rotate(): void {
      ({ a, b } = { a: b + 10, b: a + 10 });
      this.n++;
    },
    get pair(): string {
      return a + "," + b + "/" + this.n;
    },
  };
  o.swap();
  const s1 = o.pair;
  o.rotate();
  return s1 + " " + o.pair + " " + a + " " + b;
}
console.log(swapper());

// `late` is not initialized when the literal is evaluated (TDZ): the member reads it only after initialization
function early(): string {
  const o = {
    tag: "e",
    get later(): number {
      return late * 2 + this.tag.length;
    },
  };
  let late = 20;
  const first = o.later;
  late = 30;
  return first + " " + o.later;
}
console.log(early());

// a literal referring to its own binding
function selfRef(): number {
  const me = {
    n: 2,
    get twice(): number {
      return me.n * 2;
    },
  };
  me.n = 4;
  return me.twice;
}
console.log(selfRef());

// one binding of classic for's `let i` per iteration
const gets: { readonly v: number }[] = [];
for (let i = 0; i < 3; i++) {
  gets.push({ get v(): number { return i * 10; } });
}
let vs = "";
for (const g of gets) vs += g.v + ";";
console.log(vs);

// `...o` in a literal: expands by o's static properties, a later same-named property wins, key order by first appearance
const base = { x: 1, y: 2 };
const p = {
  ...base,
  y: 20,
  z: 3,
  sum(): number {
    return this.x + this.y + this.z;
  },
};
let pk = "";
for (const key of Object.keys(p)) pk += key + ";";
console.log(pk, p.sum());

// hidden capture fields are not own properties
const u: object = k.c;
let ck = "";
for (const key of Object.keys(k.c)) ck += key + ";";
console.log(ck, "calls" in u, "$box$count" in u, "$cap$label" in u, "count" in u);
