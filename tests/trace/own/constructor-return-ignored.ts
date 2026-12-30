// A constructor can return a value. `new` gives an object that was returned. Of anything else a base class takes no notice, and in a
// derived class it is a TypeError.
class Empty {
  constructor(flag: boolean) { if (flag) return 1; }
}
console.log(typeof new Empty(false), typeof new Empty(true), new Empty(true) instanceof Empty);

class Any {
  constructor(value: Any | number | string | boolean | bigint) { return value; }
}
const other = new Any(1);
console.log(new Any(other) === other, new Any("s") !== other, new Any(true) instanceof Any, new Any(2n) instanceof Any);

let made = 0;
class Kept {
  n = ++made;
  constructor(old?: Kept) {
    if (old !== undefined) return old;
    if (made > 2) return;
  }
}
const first = new Kept();
console.log(first.n, new Kept(first) === first, new Kept().n, made);

const log: string[] = [];
class Finally {
  constructor(flag: boolean) {
    try { if (flag) return 1; log.push("body"); } finally { log.push("finally"); }
  }
}
console.log(new Finally(true) instanceof Finally, new Finally(false) instanceof Finally, log.join());

class Base { b = 1; }
class Derived extends Base {
  d = 2;
  constructor(old?: Derived) { super(); if (old) return old; }
}
const d = new Derived();
console.log(d.d, d.b, new Derived(d) === d);

class Wrong extends Empty {
  constructor(value: Wrong | number) { super(false); if (value !== 0) return value; }
}
const w = new Wrong(0);
console.log(new Wrong(w) === w);
try { console.log(typeof new Wrong(1)); } catch (e) { console.log(e instanceof TypeError); }
