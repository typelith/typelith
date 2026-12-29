// Object.assign and accessors. The writes are [[Set]]: a setter of the target is called, also when the target is
// seen through an interface. A source copies its own properties only: a class's accessors and methods live on the
// prototype, so a class instance behind an object shape copies its fields and nothing else.
const log: string[] = [];
function flush(): string {
  const s = log.join(" | ");
  log.length = 0;
  return s;
}

class Temp {
  kelvin = 0;
  get celsius(): number { log.push("get celsius"); return this.kelvin - 273; }
  set celsius(v: number) { log.push("set celsius " + v); this.kelvin = v + 273; }
}

// a setter of the target's class is called; the getter is not
const t = new Temp();
Object.assign(t, { celsius: 27 });
console.log(t.kelvin, flush());
Object.assign(t, { celsius: 0 }, { kelvin: 5 }, { celsius: 1 });
console.log(t.kelvin, flush());

// the setter's parameter type may be wider than the getter's
class Label {
  text = "";
  get value(): string { return this.text; }
  set value(v: string | number) { log.push("set value " + typeof v); this.text = String(v); }
}
const label = new Label();
Object.assign(label, { value: 12 });
console.log(label.text, flush());
Object.assign(label, { value: "twelve" });
console.log(label.value, flush());

// an inherited setter, and an override
class Base {
  n = 0;
  set half(v: number) { log.push("Base.half " + v); this.n = v * 2; }
  get half(): number { return this.n / 2; }
}
class Mid extends Base {}
class Loud extends Base {
  override set half(v: number) { log.push("Loud.half " + v); this.n = v * 20; }
  override get half(): number { return this.n / 20; }
}
const mid = new Mid();
Object.assign(mid, { half: 4 });
console.log(mid.n, flush());
const loud: Base = new Loud();
Object.assign(loud, { half: 4 });
console.log(loud.n, flush());

// the target seen through an interface: still the setter
interface HasCelsius { celsius: number }
const viaIface: HasCelsius = t;
Object.assign(viaIface, { celsius: 100 });
console.log(t.kelvin, flush());

// a source seen through an interface: `celsius` is an accessor on the prototype (not an own property, not copied, its
// getter not called); `kelvin` is a field (copied)
interface Reading { celsius: number; kelvin: number }
const plain: Reading = { celsius: -1, kelvin: -1 };
const src = new Temp();
src.kelvin = 300;
const srcView: Reading = src;
Object.assign(plain, srcView);
console.log(plain.celsius, plain.kelvin, "[" + flush() + "]");
// the same shape with a plain object behind it: both are own properties
const srcObj: Reading = { celsius: 1, kelvin: 2 };
Object.assign(plain, srcObj);
console.log(plain.celsius, plain.kelvin);

// a class's method behind an object shape's member is not an own property either
interface Greeter { name: string; greet(): string }
class GreeterC {
  name = "class";
  greet(): string { return "class " + this.name; }
}
const g: Greeter = { name: "literal", greet() { return "literal"; } };
const gc: Greeter = new GreeterC();
Object.assign(g, gc);
console.log(g.name, g.greet());

// a class source: its fields only; the accessor's name is not a member of the target, so nothing is expected of it
const snapshot = { kelvin: 0 };
Object.assign(snapshot, src);
console.log(snapshot.kelvin, "[" + flush() + "]");

// a class with methods copied onto the same class and onto a subclass: the methods stay those of the target
class Animal {
  legs = 4;
  sound(): string { return "..."; }
}
class Bird extends Animal {
  override sound(): string { return "tweet"; }
}
const bird = new Bird();
const generic = new Animal();
generic.legs = 2;
Object.assign(bird, generic);
console.log(bird.legs, bird.sound());

// setters run in the source's order, between the plain writes
class Rec {
  seen: string[] = [];
  a = 0;
  set b(v: number) { this.seen.push("b=" + v + " a=" + this.a + " c=" + this.c); }
  c = 0;
}
const rec = new Rec();
Object.assign(rec, { a: 1, b: 2, c: 3 }, { c: 30, b: 20, a: 10 });
console.log(rec.seen.join(" | "), rec.a, rec.c);
