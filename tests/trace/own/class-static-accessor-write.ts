class Store {
  static accessor shared = 100;
  accessor value = 10;
}
class Child extends Store {
  bump(): number { return super.value += 5; }
}
console.log(Store.shared += 23, Store.shared);
const child = new Child();
console.log(child.bump(), child.value, Object.hasOwn(child, "value"));

class Parent {
  static tag = "parent";
  static set label(text: string) { this.tag = text; }
}
class Derived extends Parent {}
console.log(Derived.label = "derived", Parent.tag, Derived.tag, Object.hasOwn(Derived, "label"));
