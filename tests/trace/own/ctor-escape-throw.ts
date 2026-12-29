let leaked: C | undefined;
class C {
  before: number;
  after: number;
  constructor(fail: boolean) {
    this.before = 7;
    if (fail) {
      leaked = this;
      throw 1;
    }
    this.after = 42;
  }
}
try { new C(true); } catch (e) { console.log("caught", e); }
if (leaked) console.log(leaked.before, typeof leaked.after);
console.log(new C(false).after);
