// Own properties are created parent first: a subclass field that implements the parent's `declare` field comes after
// the parent's real fields (Object.keys, JSON.stringify).
class Base {
  declare x: number;
  b = 2;
}
class Sub extends Base {
  override x = 1;
  c = 3;
}
const s = new Sub();
console.log(Object.keys(s).join(","), JSON.stringify(s), s.x, s.b, s.c);
class Mid extends Base {}
const m = new Mid();
m.x = 5;
console.log(Object.keys(m).join(","));
