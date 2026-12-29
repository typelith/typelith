// `#x in o` is true once the field is defined on o, not before.
class Plain {
  "@brand#x" = false;
  #x = 1;
  has() { return #x in this; }
}
if (!new Plain().has()) throw new Error("public brand key");
class C {
  "@brand#x" = false;
  early = this.has();
  #x = 1;
  has() { return #x in this; }
  read() { return this.#x; }
}
const c = new C();
console.log(c.early, c.has(), c.read());
if (c["@brand#x"]) throw new Error("overwrote public property");
class Self {
  #u: boolean | undefined = this.has();
  has() { return #u in this; }
  first() { return this.#u; }
}
const s = new Self();
console.log(s.first(), s.has());
abstract class Base {
  seen: boolean;
  constructor() { this.seen = this.probe(); }
  abstract probe(): boolean;
}
class Sub extends Base {
  #y: number | undefined;
  probe() { return #y in this; }
  clear() { this.#y = undefined; return #y in this; }
}
const d = new Sub();
console.log(d.seen, d.probe(), d.clear());
let writes = 0;
class Early {
  early = this.probe();
  #x = 1;
  probe() {
    const seen = #x in this;
    try { this.#x = ++writes; } catch (e) { return !seen && e instanceof TypeError; }
    return false;
  }
}
if (!new Early().early || writes !== 1) throw new Error("private access before initialization");
export {};
