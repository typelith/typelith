// Downcasts with `as` after an instanceof check (always valid casts).
class Base {
  constructor(public id: number) {}
}
class Left extends Base {
  left(): string {
    return `L${this.id}`;
  }
}
class Right extends Base {
  right(): string {
    return `R${this.id}`;
  }
}
const items: Base[] = [new Left(1), new Right(2), new Left(3), new Base(4)];
const out: string[] = [];
for (const it of items) {
  if (it instanceof Left) out.push((it as Left).left());
  else if (it instanceof Right) out.push((it as Right).right());
  else out.push(`B${it.id}`);
}
console.log(out.join(" "));
const up: Base = new Left(9) as Base;
console.log(up.id, (up as Left).left());
