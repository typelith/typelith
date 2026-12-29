// OrdinarySet creates an own property on the receiving constructor.
class Base {
  static count = 0;
  static label = "base";
  static log: string[] = [];
  static #secret = 41;
  static get secret(): number {
    return Base.#secret + 1;
  }
  static set level(v: number) {
    this.log.push(`${this.label}.level=${v}`);
  }
  static bump(): number {
    this.count++;
    return this.count;
  }
  static twice(n: number): number {
    return n * 2;
  }
  static describe(): string {
    return `${this.name}(${this.label}, ${this.count})`;
  }
}
class Mid extends Base {
  static override label = "mid";
}
class Leaf extends Mid {}
class Other extends Base {
  static extra = "x";
}

const classes: (typeof Base)[] = [Base, Mid, Leaf, Other];
const show = (): string => classes.map((c) => c.describe()).join(" ");

console.log(show());
Mid.bump(); // creates Mid.count, also visible to Leaf
console.log(show());
Base.count = 10;
console.log(show(), Leaf.count, Other.count);
for (const c of classes) c.bump();
console.log(show());
const v: typeof Base = Leaf;
v.count += 5;
v.count++;
console.log(show(), v.count, Leaf.count, Mid.count);
let w: typeof Base = Other;
w.label = "other!";
console.log(show(), Base.label, Other.label, w.label);
w = Base;
w.level = 3;
v.level = 4;
console.log(Base.log.join(";"), v.secret, w.secret);
console.log("extra" in w, "extra" in classes[3]!, "count" in v, "nope" in v, "name" in v);

// a static method value taken through a class value (one that does not use `this`: a detached static method that
// does is a deviation of its own, the copy made for the class keeps `this`)
const twices = classes.map((c) => c.twice);
console.log(twices.map((t, i) => t(i)).join(","), twices[0] === Base.twice, twices[1] === twices[2]);
