// Methods returning `this`-typed instances for chaining, and objects holding objects.
class Builder {
  private parts: string[] = [];
  add(s: string): Builder {
    this.parts.push(s);
    return this;
  }
  addAll(xs: string[]): Builder {
    for (const x of xs) this.add(x);
    return this;
  }
  build(sep: string): string {
    return this.parts.join(sep);
  }
}
console.log(new Builder().add("a").add("b").addAll(["c", "d"]).build("-"));
class Engine {
  constructor(public hp: number) {}
}
class Car {
  engine: Engine;
  constructor(hp: number, public name: string) {
    this.engine = new Engine(hp);
  }
  tune(): Car {
    this.engine.hp += 10;
    return this;
  }
}
const car = new Car(100, "zoom");
car.tune().tune();
console.log(car.name, car.engine.hp);
const shared = new Engine(1);
const c1 = new Car(0, "a");
const c2 = new Car(0, "b");
c1.engine = shared;
c2.engine = shared;
c1.engine.hp = 77;
console.log(c2.engine.hp, c1.engine === c2.engine, c1 === c2);
