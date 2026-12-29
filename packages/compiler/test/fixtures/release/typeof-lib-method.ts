// The overloads return open mapped or indexed types. Only the tag escapes.
console.log(typeof (Promise.all), typeof Promise["allSettled"]);
console.log(typeof Promise.race, typeof Promise["any"]);

// Reading a method still evaluates its receiver exactly once.
let reads = 0;
function values(): number[] {
  reads++;
  return [1];
}
console.log(typeof values().map, reads);

// Both declarations share a let list. Only the first alias is stable.
let stable = JSON, mutable: { stringify(value: number): string } = JSON;
function replace(): void {
  mutable = { stringify(value: number): string { return "new " + value; } };
}
replace();
console.log(stable.stringify([1, 2]), mutable.stringify(3));
