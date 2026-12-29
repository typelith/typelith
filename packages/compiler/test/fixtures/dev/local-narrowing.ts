// Narrowing of a local at its read (the type of HK_LOCAL_GET): used as the subclass after `instanceof`, as non-null after `!= null`,
// including locals written in try and read in the handler (ehSlots).
class Animal {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
}
class Dog extends Animal {
  tricks = 2;
  bark(): string {
    return "woof from " + this.name;
  }
}
function speak(a: Animal): string {
  if (a instanceof Dog) return a.bark() + " (" + a.tricks + " tricks)";
  return a.name + " is quiet";
}
function len(s: string | null): number {
  if (s != null) return s.length;
  return -1;
}
function total(xs: (number | undefined)[]): number {
  let sum = 0;
  for (const x of xs) {
    if (x !== undefined) sum += x;
  }
  return sum;
}
function shared(start: Animal | null): string {
  let pet: Animal | null = start;
  let note = "none";
  try {
    if (pet === null) pet = new Dog("rex");
    throw "boom";
  } catch (e) {
    if (pet instanceof Dog) note = "caught " + pet.bark();
    else if (pet != null) note = "caught " + pet.name;
  }
  return note;
}
console.log(speak(new Dog("fido")));
console.log(speak(new Animal("cat")));
console.log(len("hello"), len(null));
console.log(total([1, undefined, 2, 3]));
console.log(shared(null));
console.log(shared(new Animal("tom")));
