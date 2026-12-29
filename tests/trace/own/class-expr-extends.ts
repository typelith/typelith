// Class expressions extending declarations / other class expressions; a class expression inside a function.
class Base { hello(): string { return "base"; } }
const Derived = class extends Base {
  override hello(): string { return "derived+" + super.hello(); }
};
console.log(new Derived().hello(), new Derived() instanceof Base);
function factory(): number {
  const Local = class {
    static count = 100;
    static bump(): number { return ++Local.count; }
  };
  return Local.bump();
}
console.log(factory());
const Sub = class extends Derived {};
console.log(new Sub().hello());
