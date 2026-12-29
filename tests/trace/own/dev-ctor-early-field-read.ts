class D { n = 1; }
class C {
  v: D;
  seen: string;
  constructor() {
    let r = "no throw";
    try {
      const got = (this as unknown as { v: D | undefined }).v;
      r = got === undefined ? "undefined" : "value";
    } catch (e) {
      r = e instanceof TypeError ? "TypeError" : "other";
    }
    this.seen = r === "undefined" ? "undefined" : "TypeError";
    this.v = new D();
  }
}
console.log(new C().seen);
