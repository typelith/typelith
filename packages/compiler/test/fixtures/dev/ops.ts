// operators: typeof, instanceof (preorder ranges), **, bit operations (ToInt32 / ToUint32), string comparison, `x == null`
class Animal {
  legs: number;
  constructor(legs: number) {
    this.legs = legs;
  }
}
class Dog extends Animal {
  constructor() {
    super(4);
  }
}
class Rock {
  weight: number = 1;
}
function kind(v: unknown): string {
  return typeof v;
}
function isAnimal(v: unknown): boolean {
  return v instanceof Animal;
}
function isDog(v: unknown): boolean {
  return v instanceof Dog;
}
console.log(kind(1), kind("s"), kind(true), kind(undefined), kind(null), kind(new Rock()), kind(kind), kind([1]));
console.log(isAnimal(new Dog()), isDog(new Dog()), isAnimal(new Animal(2)), isDog(new Animal(2)), isAnimal(new Rock()), isAnimal(3), isAnimal(null));
const two = 2;
console.log(two ** 10, 2 ** -1, (-8) ** (1 / 3), 1 ** Infinity, two ** 0.5);
const big = 4294967296 + 5;
const neg = -1;
console.log(5 | 2, 5 & 3, 5 ^ 1, ~5, 1 << 31, -16 >> 2, -16 >>> 28, big | 0, neg >>> 0, 2.9 | 0, -2.9 | 0, NaN | 0, 1 << 33);
console.log("apple" < "banana", "b" < "a", "abc" <= "abc", "Z" > "a", "aa" >= "a");
function nul(v: string | null | undefined): string {
  if (v == null) return "nullish";
  return v;
}
console.log(nul(null), nul(undefined), nul("x"));
