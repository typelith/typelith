// Dynamic reflection of object literal classes: methods and accessors written in the source are own properties of the object literal (`in` is true,
// Object.keys lists them), hidden capture fields `$cap$x` / `$box$x` are not (`in` false, not listed); TS `private` of an ordinary class
// is an ordinary property in JS and stays visible (the method is on the prototype and lith has no prototype chain, so `"peek" in` is not compared here).
function make(start: number) {
  let count = start;
  const label = "c" + start;
  const o = {
    n: 1,
    get y(): number {
      return this.n + count;
    },
    set y(v: number) {
      count = v;
    },
    m(): string {
      return label + ":" + this.n;
    },
  };
  return o;
}
const o = make(5);
console.log(o.y, o.m());
o.y = 7;
console.log(o.y);
const u: object = o;
console.log("n" in u, "y" in u, "m" in u, "z" in u, "label" in u, "count" in u);
console.log("$cap$label" in u, "$box$count" in u, "$cap$count" in u);
for (const k of Object.keys(o)) console.log("key", k);
class Plain {
  private p = 1;
  shown = 2;
  peek(): number {
    return this.p;
  }
}
const s = new Plain();
const su: object = s;
console.log("shown" in su, "p" in su, s.peek());
for (const k of Object.keys(s)) console.log("key", k);
