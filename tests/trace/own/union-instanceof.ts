// Narrowing unions of classes with instanceof.
class Cat {
  meow(): string {
    return "meow";
  }
}
class Dog {
  bark(): string {
    return "woof";
  }
}
class Fish {}
type Pet = Cat | Dog | Fish;
function talk(p: Pet): string {
  if (p instanceof Cat) return p.meow();
  if (p instanceof Dog) return p.bark();
  return "...";
}
const pets: Pet[] = [new Cat(), new Dog(), new Fish(), new Dog()];
console.log(pets.map(talk).join(" "));
function errText(e: Error | string): string {
  return e instanceof Error ? `E:${e.message}` : `S:${e}`;
}
console.log(errText(new Error("bad")), errText("plain"));
function maybeCat(p: Cat | null): string {
  return p instanceof Cat ? "cat" : "no cat";
}
console.log(maybeCat(new Cat()), maybeCat(null));
