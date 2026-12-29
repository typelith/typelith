class Animal {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  speak(): string {
    return this.name + " makes a sound";
  }
  get kind(): string {
    return "animal";
  }
}
class Dog extends Animal {
  override speak(): string {
    return super.speak() + " (woof)";
  }
  override get kind(): string {
    return "dog/" + super.kind;
  }
}
const d = new Dog("rex");
console.log(d.speak(), d.kind);
