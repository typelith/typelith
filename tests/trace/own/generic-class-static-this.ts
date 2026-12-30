// Static members of a generic class that use `this`: it is the class that the call names.
class G<T> {
  x?: T;
  static n = 2;
  static count = 0;
  static use(): number { return this.n; }
  static bump(by: number): number { this.count += by; return this.count; }
  static twice(): number { return this.use() + this.use(); }
  static get double(): number { return this.n * 2; }
  static set double(v: number) { this.n = v / 2; }
  static of<U>(x: U): G<U> { const g = new G<U>(); g.x = x; this.count++; return g; }
}
console.log(G.use(), G.bump(3), G.twice(), G.double);
G.double = 10;
console.log(G.n, G.use(), G.of("s").x, G.of(4).x, G.count);
class H<T extends { id: number }, U = T> extends G<U> {
  item?: T;
  static override n = 7;
  static name2(): string { return `H${this.n}`; }
  static viaSuper(): number { return super.use() + 1; }
}
console.log(H.use(), H.name2(), H.viaSuper(), H.twice(), G.use());
const C = H;
console.log(C.use(), C.name2());
