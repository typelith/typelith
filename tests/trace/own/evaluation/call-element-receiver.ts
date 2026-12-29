// A function read through `o[k]` or `o.#f` and called there gets the object as `this`, as with `o.f()`.
const log: string[] = [];
function note<T>(what: string, v: T): T { log.push(what); return v; }

class C {
  x = 7;
  m() { return this.x; }
  n(d = 0) { return this.x + 1 + d; }
  get g(): (this: C, d?: number) => number { log.push("getter"); return this.n; }
}
const c = new C();
const k = "m";
console.log(c["m"](), c[k]());
for (const key of ["m", "n"] as const) console.log(key, c[key]());

// object, key, function, argument: each once, in this order
function pick(): "m" | "n" { return note("key", "n"); }
console.log(note("object", c)[pick()](note("argument", 5)), log.splice(0).join());
const got: "g" = "g";
console.log(note("object", c)[got](note("argument", 1)), log.splice(0).join());

// a function that takes any receiver sees which one it got
function self(this: unknown): unknown { return this; }
const tuple: [typeof self, number] = [self, 1];
const list = [self, self];
console.log(tuple[0]() === tuple, list[1]!() === list);
const table: Record<string, typeof self> = { a: self };
const name = "a";
console.log(table[name]!() === table);
const bare = tuple[0];
console.log(bare() === undefined);

interface Host { n: number }
function getN(this: Host, add: number): number { return this.n + add; }
class P implements Host {
  n = 7;
  #self = self;
  #get: (this: Host, add: number) => number = getN;
  #maybe: typeof self | undefined = self;
  static #made = self;
  get #read() { log.push("private getter"); return self; }
  #method() { return this.n; }
  run() {
    const taken = this.#self;
    return [this.#self() === this, this.#get(3), this.#maybe?.() === this, this.#read() === this, this.#method(), taken() === undefined, P.#made() === P].join();
  }
  static seen(p: P): P { log.push("object"); return p; }
  static of(p: P) { return P.seen(p).#get(note("argument", 1)); }
}
console.log(new P().run(), log.splice(0).join());
console.log(P.of(new P()), log.splice(0).join());
export {};
