// @deviation: #78 — the fields of a derived class are own properties before their initializers have run
// While a base constructor runs, the fields of the class below read as undefined, as in Node, whatever type they have.
let failed: Base | undefined;

class Base {
  a = 1;
  constructor(stop = false) {
    console.log(Object.keys(this).join(), "b" in this, Object.hasOwn(this, "count"), "none" in this);
    this.look();
    if (stop) { failed = this; throw new Error("stop"); }
  }
  look(): void {}
}

class Derived extends Base {
  b = "b";
  count = 2;
  on = true;
  list = [1];
  override look(): void {
    console.log(this.b, this.count, this.on, this.list, typeof this.count, this.count === undefined, this.on === false);
    // A use that needs the declared type is refused, where Node goes on with undefined
    try { console.log(this.count + 1); } catch (e) { console.log((e as Error).name); }
    try { console.log(this.b.length); } catch (e) { console.log((e as Error).name); }
  }
}
const d = new Derived();
console.log(Object.keys(d).join(), d.b, d.count, d.on, d.list);

// An object whose constructor failed keeps that state.
try { new Derived(true); } catch (e) { console.log((e as Error).message); }
console.log(Object.keys(failed!).join(), "b" in failed!, (failed as Derived).b);
export {};
