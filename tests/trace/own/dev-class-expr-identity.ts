// @deviation: #11 — A class expression evaluated several times is one class (JS: a new class each time), so its statics are shared
class Base {
  tag(): string {
    return "base";
  }
}
function mk(): Base {
  const K = class extends Base {
    static made: number = 0;
    override tag(): string {
      K.made++;
      return "k" + String(K.made);
    }
  };
  return new K();
}
const a: Base = mk();
const b: Base = mk();
// JS: k1 k1 k2 (two classes, two counters)
console.log(a.tag(), b.tag(), a.tag());
