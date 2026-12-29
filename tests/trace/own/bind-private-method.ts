// Function.prototype.bind on a private method bound directly (`this.#m.bind(..)`): the bound function's name is
// "bound #m" and its length max(0, 2 - 1) (ECMA-262 Function.prototype.bind steps 5-10; own/bind-length, own/bind-name).
class Priv {
  #m(a: number, b: number): number { return a * 10 + b; }
  bound(): (b: number) => number { return this.#m.bind(this, 4); }
}
const pb = new Priv().bound();
console.log(pb.name, pb.length, pb(2));
