// Nominal class narrowing: instanceof narrowing to a subclass structurally identical to its base (`TypeError extends Error`, `Pup extends Animal`
// without new public members) is still a nominal fact; nullable class unions (`Animal | null`) narrow to subclasses; locals shared with the handler
// (ehSlots) are read by declared type with a check at the narrowing: a lying type predicate throws TypeError in lith, and Node calling undefined throws TypeError too.
class Animal {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
}
class Dog extends Animal {
  bark(): string {
    return "woof from " + this.name;
  }
}
class Pup extends Animal {}
function takesTypeError(e: TypeError): string {
  return "TypeError: " + e.message;
}
function takesPup(p: Pup): string {
  return "pup " + p.name;
}
function classify(e: Error): string {
  if (e instanceof TypeError) return takesTypeError(e);
  return "other: " + e.message;
}
function pupOf(a: Animal): string {
  if (a instanceof Pup) return takesPup(a);
  return "not a pup";
}
function nullable(a: Animal | null): string {
  if (a instanceof Dog) return a.bark();
  return a === null ? "null" : a.name;
}
function maybePup(a: Animal | undefined): string {
  if (a instanceof Pup) return takesPup(a);
  return a === undefined ? "none" : "an animal";
}
function isDog(a: Animal): a is Dog {
  return a.name.length > 0; // a lie for a plain Animal
}
function lied(start: Animal): string {
  let pet: Animal = new Animal("");
  try {
    pet = start;
    throw new Error("boom");
  } catch {
    try {
      if (isDog(pet)) return pet.bark();
      return "not a dog";
    } catch (e) {
      return "caught TypeError: " + (e instanceof TypeError);
    }
  }
}
console.log(classify(new TypeError("bad")), classify(new Error("plain")));
console.log(pupOf(new Pup("p")), pupOf(new Animal("a")));
console.log(nullable(new Dog("rex")), nullable(null), nullable(new Animal("cat")));
console.log(maybePup(new Pup("q")), maybePup(undefined), maybePup(new Animal("r")));
console.log(lied(new Dog("fido")), lied(new Animal("tom")));
