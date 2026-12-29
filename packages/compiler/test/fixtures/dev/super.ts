// super(...) and super.m(), implicit constructors forwarding arguments to the base, multi-level inheritance, method overrides through dispatch tables
class Base {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
  describe(): string {
    return "base " + this.id;
  }
  twice(): number {
    return this.id * 2;
  }
}
class Mid extends Base {
  override describe(): string {
    return "mid(" + super.describe() + ")";
  }
}
class Leaf extends Mid {
  extra: number;
  constructor(id: number, extra: number) {
    super(id);
    this.extra = extra;
  }
  override describe(): string {
    return "leaf[" + super.describe() + "]+" + this.extra;
  }
  override twice(): number {
    return super.twice() + this.extra;
  }
}
const items: Base[] = [new Base(1), new Mid(2), new Leaf(3, 10)];
for (const it of items) console.log(it.describe(), it.twice());
