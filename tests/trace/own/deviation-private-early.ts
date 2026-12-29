// @deviation: #44 — JS throws TypeError on both reads and writes before definition.
class Base {
  constructor(fromBase: boolean) {
    if (fromBase) this.probe("base", 1);
  }
  probe(stage: string, n: number): number { return n; }
}

class Derived extends Base {
  earlier = this.probe("initializer", 2);
  #num: number = 3;
  #text: string = "defined";
  #obj = { n: 30 };
  #optional?: number = 300;

  show(stage: string): void {
    // The constructor lets this escape. All four slots hold Values, initially undefined.
    console.log(stage, this.#num, this.#text, this.#obj, this.#optional);
  }

  override probe(stage: string, n: number): number {
    this.show(stage);
    // Reading the slot succeeds. Dereferencing the still-undefined object throws.
    try { console.log("member", this.#obj.n); }
    catch (e) {
      if (!(e instanceof TypeError)) throw e;
      console.log("member", e.name);
    }
    this.#num = n;
    this.#text = stage;
    this.#obj = { n: n * 10 };
    this.#optional = n * 100;
    this.show("written");
    return n;
  }
}

// The initializer sees the base write on one instance and fresh slots on the other.
new Derived(true).show("defined");
new Derived(false).show("defined");
