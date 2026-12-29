// Closed-world class hierarchy analysis: a method call on a class receiver only looks at instantiated classes.
// A method overridden by a subclass that is never instantiated calls the parent's implementation directly; a class instantiated only in a later round of reachability (created only
// by another directly called method) must not be misjudged as monomorphic.

abstract class Shape {
  abstract area(): number;
  describe(): string {
    return "shape with area " + this.area();
  }
}
class Sq extends Shape {
  constructor(private s: number) {
    super();
  }
  area(): number {
    return this.s * this.s;
  }
}
class Tri extends Shape {
  constructor(private b: number, private h: number) {
    super();
  }
  area(): number {
    return (this.b * this.h) / 2;
  }
}
// Tri is never instantiated: area() on Shape has only the Sq implementation
const shapes: Shape[] = [new Sq(2), new Sq(3)];
for (const s of shapes) console.log(s.describe(), s.area());

class Animal {
  speak(): string {
    return "...";
  }
  twice(): string {
    return this.speak() + this.speak();
  }
}
class Dog extends Animal {
  override speak(): string {
    return "woof";
  }
}
class Cat extends Animal {
  override speak(): string {
    return "meow";
  }
}
class Shelter {
  // Cat is created only through Shelter.adopt (a method that can be called directly by its declaration)
  adopt(): Animal {
    return new Cat();
  }
}
const pets: Animal[] = [new Animal(), new Dog()];
for (const p of pets) console.log(p.twice());
const c = new Shelter().adopt();
console.log(c.speak(), c.twice());

// only one class in the subtree is instantiated and its implementation is on the subclass: call directly after downcasting the receiver
class Node0 {
  value(): number {
    return 0;
  }
}
class Leaf extends Node0 {
  constructor(private v: number) {
    super();
  }
  override value(): number {
    return this.v;
  }
}
function sum(ns: Node0[]): number {
  let s = 0;
  for (const n of ns) s += n.value();
  return s;
}
console.log(sum([new Leaf(1), new Leaf(2.5)]));

// a nullable class receiver
function maybe(n: Node0 | null): number {
  return n === null ? -1 : n.value();
}
console.log(maybe(null), maybe(new Leaf(7)));
