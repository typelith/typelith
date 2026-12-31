// An arrow function made before super() has returned: `this` in it is the object from then on, and a ReferenceError until then.
class Base {
  n = 1;
  f: () => unknown;
  constructor(f: () => unknown) { this.f = f; }
}
class Self extends Base { x = 5; constructor() { super(() => this); } }
class Field extends Base { x = 6; constructor() { super(() => this.x); this.x = 7; } }
class Caught extends Base {
  x = 8;
  constructor() {
    try { super(() => this.x); } catch (e) { console.log("no"); throw e; }
  }
}
class Nested extends Base { x = [9]; constructor() { super(() => (() => () => this.x[0])()()); } }
const self = new Self();
console.log(self.f() === self, new Field().f(), new Caught().f(), new Nested().f());

// The parent calls it before `this` is bound
class Now {
  got: unknown;
  constructor(f: () => unknown) {
    try { this.got = f(); } catch (e) { this.got = `${(e as Error).name}: ${(e as Error).message}`; }
  }
}
class Reads extends Now { y = 1; constructor() { super(() => this.y); } }
class Writes extends Now { y: number[]; constructor() { super(() => { this.y = [1]; return 0; }); this.y = [2]; } }
console.log(new Reads().got, new Reads().y);
const writes = new Writes();
console.log(writes.got, writes.y);

// Made before the statement with super(), and called by a field initializer
class Before extends Base {
  z: number;
  constructor(up: boolean) {
    const get = () => this.z;
    if (up) super(get); else super(() => [this.z, get()]);
    this.z = up ? 10 : 11;
  }
}
console.log(new Before(true).f(), new Before(false).f());
let seen: unknown;
let read = (): unknown => undefined;
class Initializer extends Base { a = 3; b = read(); constructor() { super(read = () => { seen = this; return this.a; }); } }
const initializer = new Initializer();
console.log(initializer.b, seen === initializer);

// The attempt that threw leaves its function without an object; the next super() has its own
const kept: (() => unknown)[] = [];
class Maybe {
  constructor(f: () => unknown, fail: boolean) { kept.push(f); if (fail) throw new Error("fail"); }
}
class Twice extends Maybe {
  k = 4;
  constructor() {
    try { super(() => this.k, true); } catch { super(() => this.k + 1, false); }
  }
}
new Twice();
console.log(kept.map(f => f()));
// Functions made between two attempts, and behind the last one
class Between extends Maybe {
  k = 6;
  constructor(fail: boolean) {
    let early = (): number => 0;
    try { super(() => 0, fail); } catch {
      early = () => this.k;
      try { early(); } catch (e) { console.log((e as Error).name); }
      super(() => 1, false);
    }
    const late = (): number => this.k * 2;
    this.k++;
    console.log(early(), late());
  }
}
new Between(true);
new Between(false);
class Branch extends Maybe {
  k = 9;
  constructor(up: boolean) {
    if (up) super(() => 2, false); else super(() => 3, false);
    const late = (): number => this.k;
    console.log(late());
  }
}
new Branch(true);
new Branch(false);

// `super()` after a `try`, in one, and an object that lives across an `await`
class Parsed extends Base {
  v: number;
  constructor(text: string) {
    let v = 0;
    try { v = (JSON.parse(text) as number[])[0]!; } catch { v = -1; }
    super(() => v);
    this.v = v * 2;
  }
}
console.log(new Parsed("[4]").v, new Parsed("[4]").f(), new Parsed("{").v);
class Checked { items: string[]; constructor(s: string) { this.items = [s]; if (s === "") throw new Error("empty"); this.items = [s, s]; } }
async function across(s: string): Promise<string> {
  let kept: Checked | undefined;
  try {
    const made = new Checked(s);
    kept = made;
    await null;
    return made.items.join() + (kept === made);
  } catch (e) { return (e as Error).message + " " + (kept === undefined); }
}
console.log(await across("a"), await across(""));
// `new.target` is there before `this` is
class Named extends Base {
  own: string;
  constructor(label = new.target.name, get = (): string => new.target.name) {
    const early = new.target.name;
    super(() => new.target.name);
    this.own = [label, get(), early, new.target.name].join();
  }
}
class Derived extends Named {}
console.log(new Named().own, new Derived().own, new Derived("x").f());
class Asked extends Now { constructor() { super(() => new.target.name + (new.target === Asked)); } }
console.log(new Asked().got);
export {};
