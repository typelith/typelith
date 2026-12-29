// Object.assign and exceptions: the first throw ends the copy and propagates; the writes already made stay, the
// rest of that source and the later sources are not copied.
class Strict {
  a = 0;
  b = 0;
  private value = 0;
  calls: string[] = [];
  get c(): number { return this.value; }
  set c(v: number) {
    this.calls.push("c=" + v);
    if (v < 0) throw new RangeError("negative c: " + v);
    this.value = v;
  }
  d = 0;
}
function state(s: Strict): string {
  return [s.a, s.b, s.c, s.d].join() + " [" + s.calls.join() + "]";
}

// a throwing setter in the middle of a source
const s1 = new Strict();
try {
  Object.assign(s1, { a: 1, c: -1, d: 4 }, { b: 2 });
  console.log("not reached");
} catch (e) {
  console.log(e instanceof RangeError, (e as Error).message);
}
console.log(state(s1));

// in a later source: the earlier sources were copied in full
const s2 = new Strict();
try {
  Object.assign(s2, { a: 1, c: 5, d: 4 }, { b: 2, c: -2 }, { a: 100 });
} catch (e) {
  console.log((e as Error).message);
}
console.log(state(s2));

// no throw: everything is copied, and the result is the target
const s3 = new Strict();
console.log(Object.assign(s3, { c: 1 }, { c: 2 }) === s3, state(s3));

// the thrown value is whatever the setter throws
class Picky {
  set v(x: number) { if (x > 1) throw "too big: " + x; }
  get v(): number { return 0; }
  after = "untouched";
}
const picky = new Picky();
try {
  Object.assign(picky, { v: 1 }, { v: 2, after: "written" });
} catch (e) {
  console.log(typeof e, e);
}
console.log(picky.after);

// an argument that throws: nothing is copied (the arguments are evaluated before the copy starts)
function boom(): { a: number } { throw new Error("argument"); }
const s4 = new Strict();
try {
  Object.assign(s4, { a: 7 }, boom(), { b: 8 });
} catch (e) {
  console.log((e as Error).message);
}
console.log(state(s4));

// through an interface, and in a fresh-target call's sources
interface HasC { c: number; d: number }
const s5 = new Strict();
const view: HasC = s5;
try {
  Object.assign(view, { d: 9, c: -9 });
} catch (e) {
  console.log((e as Error).message);
}
console.log(state(s5));

// finally runs, and the error passes through a caller
function apply(target: Strict, c: number): string {
  try {
    Object.assign(target, { a: c, c });
    return "ok";
  } finally {
    target.calls.push("finally");
  }
}
const s6 = new Strict();
console.log(apply(s6, 3), state(s6));
try {
  apply(s6, -3);
} catch (e) {
  console.log((e as Error).message, state(s6));
}
