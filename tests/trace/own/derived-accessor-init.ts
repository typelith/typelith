// An abstract field contributes a base type but creates no own JS property.
abstract class Base {
  abstract value: number;
}
class Derived extends Base {
  later: number;
  override get value(): number {
    console.log("get", typeof this.later);
    return 7;
  }
  override set value(n: number) {
    console.log("set", n, typeof this.later);
  }
  constructor() {
    super();
    this.value = this.value;
    this.later = 42;
  }
}
console.log(new Derived().later);
