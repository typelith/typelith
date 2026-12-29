// A derived constructor calling super() inside try / branches: field initializers follow the call.
class Parent {
  constructor(fail: boolean) { if (fail) throw new Error("parent failed"); console.log("parent ok"); }
}
class Child extends Parent {
  tag = "child-field";
  constructor(fail: boolean) {
    console.log("before super");
    try {
      super(fail);
    } catch (e) {
      console.log("caught", (e as Error).message);
      throw e;
    }
    console.log("after super", this.tag);
  }
}
console.log(new Child(false).tag);
try { new Child(true); } catch (e) { console.log("outer", (e as Error).message); }
class Cond extends Parent {
  v = 1;
  constructor(flag: boolean) {
    if (flag) super(false);
    else super(false);
    console.log("cond", this.v);
  }
}
new Cond(true); new Cond(false);
