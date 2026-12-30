// A field without an initializer is defined as undefined, also over a value that was written before its definition.
class Base {
  constructor() { this.load(); }
  load(): void {}
}
class D extends Base {
  items: string[] | undefined;
  name?: string;
  raw: unknown;
  kept = 1;
  override load(): void { this.items = ["a"]; this.name = "n"; this.raw = 3; this.kept = 9; }
}
const d = new D();
console.log(d.items, d.name, d.raw, d.kept, Object.keys(d).join());
d.load();
console.log(d.items, d.name, d.raw, d.kept);
class E extends D { other?: number; override load(): void { super.load(); this.other = 5; } }
console.log(new E().other, new E().items);
// An initializer that comes first writes it.
class F {
  first = this.write();
  second?: number;
  third = (this.second = 7);
  write(): number { this.second = 4; return 1; }
}
console.log(new F().first, new F().second, new F().third);
class G { first?: number; second = this.write(); write(): number { this.first = 4; return 1; } }
console.log(new G().first, new G().second);
// The write can come from any base class, also from one that is an expression.
class Between extends Base { extra = 8; }
class H extends Between { items?: string[]; override load(): void { this.items = ["h"]; } }
console.log(new H().items, new H().extra);
const Made = class { constructor() { this.load(); } load(): void {} };
class I extends Made { value?: number; override load(): void { this.value = 2; } }
console.log(new I().value);
class Early { size = this.measure(); measure(): number { return 1; } }
class J extends Early { seen?: boolean; override measure(): number { this.seen = true; return 2; } }
console.log(new J().size, new J().seen);
// Nothing writes the field of these before it is defined.
abstract class Quiet { label = "q"; abstract next(): number; }
class K extends Quiet { last?: number; next(): number { return this.last = (this.last ?? 0) + 1; } }
const k = new K();
console.log(k.last, k.next(), k.next(), k.last, Object.keys(k).join());
