// An array of a subclass can hold an object of a sister class (array covariance). A direct call that the compiler makes from the static
// type of the element has to check the object, also when the method never looks at `this`. The answer is that of the object's own class
// or a TypeError, never that of the static type.
class Animal {
  sound(): string { return "?"; }
  get legs(): number { return 0; }
  set food(x: string) { log.push("animal eats " + x); }
  later(): Promise<string> { return Promise.resolve("?"); }
  *each(): Generator<string> { yield "?"; }
}
class Dog extends Animal {
  override sound(): string { return "woof"; }
  override get legs(): number { return 4; }
  override set food(x: string) { log.push("dog eats " + x); }
  override async later(): Promise<string> { return "woof"; }
  override *each(): Generator<string> { yield "woof"; }
}
class Cat extends Animal {
  override sound(): string { return "meow"; }
  override get legs(): number { return 3; }
  override set food(x: string) { log.push("cat eats " + x); }
  override async later(): Promise<string> { return "meow"; }
  override *each(): Generator<string> { yield "meow"; }
}
const log: string[] = [];
const dogs: Dog[] = [new Dog()];
const animals: Animal[] = dogs;
animals.push(new Cat());

/** Whether both animals gave their own answer; a TypeError stands for the one of the cat. */
function own(name: string, got: readonly unknown[], dog: unknown, cat: unknown): void {
  console.log(name, got.length, got[0] === dog, got[1] === cat || got[1] === "TypeError");
}
const failed = (e: unknown): string => e instanceof TypeError ? "TypeError" : "other";

const got: unknown[] = [];
for (const d of dogs) try { got.push(d.sound()); } catch (e) { got.push(failed(e)); }
own("method", got.splice(0), "woof", "meow");
for (const d of dogs) try { got.push(d.legs); } catch (e) { got.push(failed(e)); }
own("getter", got.splice(0), 4, 3);
for (const d of dogs) try { d.food = "fish"; got.push(log.pop()); } catch (e) { got.push(failed(e)); }
own("setter", got.splice(0), "dog eats fish", "cat eats fish");
for (const d of dogs) try { got.push([...d.each()].join()); } catch (e) { got.push(failed(e)); }
own("generator", got.splice(0), "woof", "meow");
console.log(log.length);

function hot(list: Dog[]): number {
  let right = 0;
  for (let i = 0; i < 100; i++) {
    let k = 0;
    for (const d of list) {
      const node = k++ === 0 ? "woof" : "meow";
      try { if (d.sound() === node) right++; } catch (e) { if (e instanceof TypeError && node === "meow") right++; }
    }
  }
  return right;
}
console.log(hot(dogs));

// The arguments are evaluated before the call can fail
let evaluated = 0;
class Echo { say(x: number): string { return "echo " + x; } }
class Loud extends Echo { override say(x: number): string { return "LOUD " + x; } }
class Soft extends Echo { override say(x: number): string { return "soft " + x; } }
const louds: Loud[] = [new Loud()];
(louds as Echo[]).push(new Soft());
for (const l of louds) try { got.push(l.say(++evaluated)); } catch (e) { got.push(failed(e)); }
own("argument", got.splice(0), "LOUD 1", "soft 2");
console.log(evaluated);

// What is true stays right
class Shape { area(): number { return 0; } name(): string { return "shape"; } }
class Unit extends Shape { override area(): number { return 1; } }
class Two extends Shape { override area(): number { return 2; } }
const shapes: Shape[] = [new Unit(), new Two(), new Shape()];
let sum = 0;
for (let i = 0; i < 10; i++) for (const s of shapes) sum += s.area();
console.log(sum, shapes.map(s => s.name()).join());

async function main(): Promise<void> {
  for (const d of dogs) try { got.push(await d.later()); } catch (e) { got.push(failed(e)); }
  own("async", got.splice(0), "woof", "meow");
}
main();
