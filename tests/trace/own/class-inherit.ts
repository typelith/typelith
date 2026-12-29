// Inheritance, super constructor calls and super method calls.
class Animal {
  constructor(public name: string, public legs: number) {}
  describe(): string {
    return `${this.name} has ${this.legs} legs`;
  }
  sound(): string {
    return "...";
  }
  speak(): string {
    return `${this.name} says ${this.sound()}`;
  }
}
class Dog extends Animal {
  constructor(name: string) {
    super(name, 4);
  }
  override sound(): string {
    return "woof";
  }
}
class Puppy extends Dog {
  override sound(): string {
    return super.sound() + "!";
  }
  override describe(): string {
    return "puppy: " + super.describe();
  }
}
class Bird extends Animal {
  canFly: boolean;
  constructor(name: string, canFly: boolean) {
    super(name, 2);
    this.canFly = canFly;
  }
  override sound(): string {
    return this.canFly ? "tweet" : "squawk";
  }
}
const zoo: Animal[] = [new Animal("thing", 0), new Dog("rex"), new Puppy("bit"), new Bird("tweety", true), new Bird("pingu", false)];
for (const a of zoo) {
  console.log(a.describe());
  console.log(a.speak());
}

class TaggedPuppy extends Puppy {
  tag = "young";
}
class TaggedDog extends Dog {
  tag = "adult";
}
const taggedPuppy = new TaggedPuppy("kit");
const taggedDog = new TaggedDog("dot");
console.log(taggedPuppy.describe(), taggedPuppy.tag);
console.log(taggedDog.describe(), taggedDog.tag);
