// A union of a tuple and other members stays boxed where it enters, and nothing is asked of the other members there. A value of a wrong class that
// got in through a cast is found where it is used: every use gives the value of JavaScript, or a TypeError.
type Pair = [number, number];
class Foo {
  constructor(n: number, s: string) { this.n = n; this.s = s; }
  n: number; s: string; #secret = 41;
  twice(): number { return this.n * 2; }
  loud(): string { return this.s.toUpperCase(); }
  secret(): number { return this.#secret + 1; }
  get half(): number { return this.n / 2; }
}
class Late extends Foo { extra = 5; override twice(): number { return this.n * 2 + this.extra; } }
// the same names with other types in other places, and none of them
class Swapped { s = 7; n = "seven"; twice = 3; loud(): number { return this.s; } }
class Empty {}
type FooPair = Foo | Pair;
type TextPair = string | Pair;
type CountPair = number | Pair;
type CallPair = (() => number) | Pair;
type Mixed = Foo | string | Pair | undefined;

// What Node gives for each case, in order. Here a case gives that value, or a TypeError;
// where the value belongs to the type (`fits`) only that value. `!` says that it is not undefined, so undefined never fits here
const node: string[] = [
  "number 4", "number 2", "number 6", "string XY", "number 42", "number 1.5", "number 9", "string foo", "boolean false", "number 4", "number 2", "number 6", "string XY",
  "number 42", "number 1.5", "number 9", "string foo", "boolean false", "number 4", "number 2", "number 6", "string XY", "number 42", "number 1.5", "number 9",
  "string foo", "boolean false", "number 4", "number 2", "number 6", "string XY", "number 42", "number 1.5", "number 9", "string foo", "boolean false", "number 4",
  "number 2", "number 6", "string XY", "number 42", "number 1.5", "number 9", "string foo", "boolean false", "number 4", "number 2", "number 6", "string XY", "number 42",
  "number 1.5", "number 9", "string foo", "boolean false", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined",
  "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError",
  "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN",
  "number NaN", "number NaN", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined",
  "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "number 6", "number 1", "number 6", "boolean false", "number 6", "number 1",
  "number 6", "boolean false", "number 6", "number 1", "number 6", "boolean false", "number 6", "number 1", "number 6", "boolean false", "number 6", "number 1",
  "number 6", "boolean false", "number 6", "number 1", "number 6", "boolean false", "number 4", "number 2", "number 11", "string XY", "number 42", "number 1.5",
  "number 14", "string foo", "boolean false", "number 4", "number 2", "number 11", "string XY", "number 42", "number 1.5", "number 14", "string foo", "boolean false",
  "number 4", "number 2", "number 11", "string XY", "number 42", "number 1.5", "number 14", "string foo", "boolean false", "number 4", "number 2", "number 11",
  "string XY", "number 42", "number 1.5", "number 14", "string foo", "boolean false", "number 4", "number 2", "number 11", "string XY", "number 42", "number 1.5",
  "number 14", "string foo", "boolean false", "number 4", "number 2", "number 11", "string XY", "number 42", "number 1.5", "number 14", "string foo", "boolean false",
  "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError",
  "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "number NaN", "number NaN",
  "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "undefined undefined", "TypeError",
  "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined",
  "TypeError", "number 11", "number 1", "number 6", "boolean false", "number 11", "number 1", "number 6", "boolean false", "number 11", "number 1", "number 6",
  "boolean false", "number 11", "number 1", "number 6", "boolean false", "number 11", "number 1", "number 6", "boolean false", "number 11", "number 1", "number 6",
  "boolean false", "number 7", "number 2", "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4", "boolean false", "number 7", "number 2",
  "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4", "boolean false", "number 7", "number 2", "number 3", "string pair", "number 0",
  "number 0", "number 10", "string 3-4", "boolean false", "number 7", "number 2", "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4",
  "boolean false", "number 7", "number 2", "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4", "boolean false", "number 7", "number 2",
  "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4", "boolean false", "number 7", "string pair", "number 2", "string 3", "number 8",
  "number 3", "number 7", "string pair", "number 2", "string 3", "number 8", "number 3", "number 7", "string pair", "number 2", "string 3", "number 8", "number 3",
  "number 7", "string pair", "number 2", "string 3", "number 8", "number 3", "number 7", "string pair", "number 2", "string 3", "number 8", "number 3", "number 7",
  "string pair", "number 2", "string 3", "number 8", "number 3", "number 4", "number 3", "number 4", "number 3", "number 4", "number 3", "number 4", "number 3",
  "number 4", "number 3", "number 4", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3",
  "number 3", "number 3", "number 7", "number 2", "number 0", "boolean false", "number 7", "number 2", "number 0", "boolean false", "number 7", "number 2", "number 0",
  "boolean false", "number 7", "number 2", "number 0", "boolean false", "number 7", "number 2", "number 0", "boolean false", "number 7", "number 2", "number 0",
  "boolean false", "number 7", "number 3", "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4-5", "boolean false", "number 7", "number 3",
  "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4-5", "boolean false", "number 7", "number 3", "number 3", "string pair", "number 0",
  "number 0", "number 10", "string 3-4-5", "boolean false", "number 7", "number 3", "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4-5",
  "boolean false", "number 7", "number 3", "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4-5", "boolean false", "number 7", "number 3",
  "number 3", "string pair", "number 0", "number 0", "number 10", "string 3-4-5", "boolean false", "number 7", "string pair", "number 3", "string 3", "number 8",
  "number 3", "number 7", "string pair", "number 3", "string 3", "number 8", "number 3", "number 7", "string pair", "number 3", "string 3", "number 8", "number 3",
  "number 7", "string pair", "number 3", "string 3", "number 8", "number 3", "number 7", "string pair", "number 3", "string 3", "number 8", "number 3", "number 7",
  "string pair", "number 3", "string 3", "number 8", "number 3", "number 4", "number 3", "number 4", "number 3", "number 4", "number 3", "number 4", "number 3",
  "number 4", "number 3", "number 4", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3", "number 3",
  "number 3", "number 3", "number 7", "number 3", "number 0", "boolean false", "number 7", "number 3", "number 0", "boolean false", "number 7", "number 3", "number 0",
  "boolean false", "number 7", "number 3", "number 0", "boolean false", "number 7", "number 3", "number 0", "boolean false", "number 7", "number 3", "number 0",
  "boolean false", "number NaN", "number 0", "undefined undefined", "string pair", "number 0", "number 0", "number NaN", "string ", "boolean false", "number NaN",
  "number 0", "undefined undefined", "string pair", "number 0", "number 0", "number NaN", "string ", "boolean false", "number NaN", "number 0", "undefined undefined",
  "string pair", "number 0", "number 0", "number NaN", "string ", "boolean false", "number NaN", "number 0", "undefined undefined", "string pair", "number 0", "number 0",
  "number NaN", "string ", "boolean false", "number NaN", "number 0", "undefined undefined", "string pair", "number 0", "number 0", "number NaN", "string ",
  "boolean false", "number NaN", "number 0", "undefined undefined", "string pair", "number 0", "number 0", "number NaN", "string ", "boolean false", "number NaN",
  "string pair", "number 0", "string ", "number NaN", "undefined undefined", "number NaN", "string pair", "number 0", "string ", "number NaN", "undefined undefined",
  "number NaN", "string pair", "number 0", "string ", "number NaN", "undefined undefined", "number NaN", "string pair", "number 0", "string ", "number NaN",
  "undefined undefined", "number NaN", "string pair", "number 0", "string ", "number NaN", "undefined undefined", "number NaN", "string pair", "number 0", "string ",
  "number NaN", "undefined undefined", "number NaN", "undefined undefined", "number NaN", "undefined undefined", "number NaN", "undefined undefined", "number NaN",
  "undefined undefined", "number NaN", "undefined undefined", "number NaN", "undefined undefined", "undefined undefined", "undefined undefined", "undefined undefined",
  "undefined undefined", "undefined undefined", "undefined undefined", "undefined undefined", "undefined undefined", "undefined undefined", "undefined undefined",
  "undefined undefined", "undefined undefined", "number NaN", "number 0", "number 0", "boolean false", "number NaN", "number 0", "number 0", "boolean false",
  "number NaN", "number 0", "number 0", "boolean false", "number NaN", "number 0", "number 0", "boolean false", "number NaN", "number 0", "number 0", "boolean false",
  "number NaN", "number 0", "number 0", "boolean false", "string ab", "number 2", "string a", "string pair", "number 0", "number 0", "string NaNb", "string a-b",
  "boolean false", "string ab", "number 2", "string a", "string pair", "number 0", "number 0", "string NaNb", "string a-b", "boolean false", "string ab", "number 2",
  "string a", "string pair", "number 0", "number 0", "string NaNb", "string a-b", "boolean false", "string ab", "number 2", "string a", "string pair", "number 0",
  "number 0", "string NaNb", "string a-b", "boolean false", "string ab", "number 2", "string a", "string pair", "number 0", "number 0", "string NaNb", "string a-b",
  "boolean false", "string ab", "number 2", "string a", "string pair", "number 0", "number 0", "string NaNb", "string a-b", "boolean false", "string ab", "string pair",
  "number 2", "string a", "number NaN", "string a", "string ab", "string pair", "number 2", "string a", "number NaN", "string a", "string ab", "string pair", "number 2",
  "string a", "number NaN", "string a", "string ab", "string pair", "number 2", "string a", "number NaN", "string a", "string ab", "string pair", "number 2", "string a",
  "number NaN", "string a", "string ab", "string pair", "number 2", "string a", "number NaN", "string a", "string a1", "string a", "string a1", "string a", "string a1",
  "string a", "string a1", "string a", "string a1", "string a", "string a1", "string a", "string a", "string a", "string a", "string a", "string a", "string a",
  "string a", "string a", "string a", "string a", "string a", "string a", "string ab", "number 2", "number 0", "boolean false", "string ab", "number 2", "number 0",
  "boolean false", "string ab", "number 2", "number 0", "boolean false", "string ab", "number 2", "number 0", "boolean false", "string ab", "number 2", "number 0",
  "boolean false", "string ab", "number 2", "number 0", "boolean false", "string seven1", "undefined undefined", "TypeError", "number 7", "TypeError",
  "undefined undefined", "number NaN", "TypeError", "boolean false", "string seven1", "undefined undefined", "TypeError", "number 7", "TypeError", "undefined undefined",
  "number NaN", "TypeError", "boolean false", "string seven1", "undefined undefined", "TypeError", "number 7", "TypeError", "undefined undefined", "number NaN",
  "TypeError", "boolean false", "string seven1", "undefined undefined", "TypeError", "number 7", "TypeError", "undefined undefined", "number NaN", "TypeError",
  "boolean false", "string seven1", "undefined undefined", "TypeError", "number 7", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false",
  "string seven1", "undefined undefined", "TypeError", "number 7", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN",
  "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "number NaN", "number NaN",
  "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "undefined undefined", "TypeError",
  "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined",
  "TypeError", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN",
  "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined",
  "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError",
  "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN",
  "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError",
  "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "undefined undefined", "TypeError",
  "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN",
  "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "undefined undefined", "TypeError", "undefined undefined", "TypeError",
  "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined",
  "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false",
  "number NaN", "undefined undefined", "number NaN", "boolean false", "number 6", "number 4", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN",
  "TypeError", "boolean false", "number 6", "number 4", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false",
  "number 6", "number 4", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number 6", "number 4", "TypeError",
  "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number 6", "number 4", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "number NaN", "TypeError", "boolean false", "number 6", "number 4", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN",
  "TypeError", "boolean false", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN",
  "number NaN", "number NaN", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined",
  "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number 10", "boolean false", "number NaN",
  "undefined undefined", "number 10", "boolean false", "number NaN", "undefined undefined", "number 10", "boolean false", "number NaN", "undefined undefined",
  "number 10", "boolean false", "number NaN", "undefined undefined", "number 10", "boolean false", "number NaN", "undefined undefined", "number 10", "boolean false",
  "string [object Object]1", "undefined undefined", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false",
  "string [object Object]1", "undefined undefined", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false",
  "string [object Object]1", "undefined undefined", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false",
  "string [object Object]1", "undefined undefined", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false",
  "string [object Object]1", "undefined undefined", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false",
  "string [object Object]1", "undefined undefined", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false",
  "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError",
  "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "number NaN", "number NaN",
  "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "undefined undefined", "TypeError",
  "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined",
  "TypeError", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN",
  "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined",
  "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError",
  "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN",
  "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError",
  "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "undefined undefined", "TypeError",
  "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN",
  "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "undefined undefined", "TypeError", "undefined undefined", "TypeError",
  "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "number NaN",
  "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined",
  "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false",
  "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "number 22", "string 7-8", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number 22", "string 7-8",
  "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number 22", "string 7-8", "boolean false", "number NaN",
  "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number 22", "string 7-8", "boolean false", "number NaN", "TypeError", "TypeError",
  "TypeError", "TypeError", "undefined undefined", "number 22", "string 7-8", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "number 22", "string 7-8", "boolean false", "number 15", "TypeError", "number 2", "string 7", "number 16", "number 7", "number 15", "TypeError",
  "number 2", "string 7", "number 16", "number 7", "number 15", "TypeError", "number 2", "string 7", "number 16", "number 7", "number 15", "TypeError", "number 2",
  "string 7", "number 16", "number 7", "number 15", "TypeError", "number 2", "string 7", "number 16", "number 7", "number 15", "TypeError", "number 2", "string 7",
  "number 16", "number 7", "number 8", "number NaN", "number 8", "number NaN", "number 8", "number NaN", "number 8", "number NaN", "number 8", "number NaN", "number 8",
  "number NaN", "number 7", "TypeError", "number 7", "TypeError", "number 7", "TypeError", "number 7", "TypeError", "number 7", "TypeError", "number 7", "TypeError",
  "number 15", "number 2", "number NaN", "boolean false", "number 15", "number 2", "number NaN", "boolean false", "number 15", "number 2", "number NaN", "boolean false",
  "number 15", "number 2", "number NaN", "boolean false", "number 15", "number 2", "number NaN", "boolean false", "number 15", "number 2", "number NaN", "boolean false",
  "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "string NaNb", "TypeError", "boolean false", "number NaN", "TypeError",
  "TypeError", "TypeError", "TypeError", "undefined undefined", "string NaNb", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError",
  "TypeError", "undefined undefined", "string NaNb", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "string NaNb", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "string NaNb", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "string NaNb", "TypeError",
  "boolean false", "number 4", "string ABC", "number 3", "string a", "string abc!", "string a", "number 4", "string ABC", "number 3", "string a", "string abc!",
  "string a", "number 4", "string ABC", "number 3", "string a", "string abc!", "string a", "number 4", "string ABC", "number 3", "string a", "string abc!", "string a",
  "number 4", "string ABC", "number 3", "string a", "string abc!", "string a", "number 4", "string ABC", "number 3", "string a", "string abc!", "string a", "string a1",
  "number NaN", "string a1", "number NaN", "string a1", "number NaN", "string a1", "number NaN", "string a1", "number NaN", "string a1", "number NaN", "string a",
  "TypeError", "string a", "TypeError", "string a", "TypeError", "string a", "TypeError", "string a", "TypeError", "string a", "TypeError", "number 3", "number 2",
  "number 97", "boolean true", "number 3", "number 2", "number 97", "boolean true", "number 3", "number 2", "number 97", "boolean true", "number 3", "number 2",
  "number 97", "boolean true", "number 3", "number 2", "number 97", "boolean true", "number 3", "number 2", "number 97", "boolean true", "number NaN", "TypeError",
  "TypeError", "TypeError", "TypeError", "undefined undefined", "string NaN€", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError",
  "TypeError", "undefined undefined", "string NaN€", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "string NaN€", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "string NaN€", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "string NaN€", "TypeError",
  "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "string NaN€", "TypeError", "boolean false", "number 5",
  "string Ä€😀", "number 4", "string ä", "string ä€😀!", "string ä", "number 5", "string Ä€😀", "number 4", "string ä", "string ä€😀!", "string ä", "number 5",
  "string Ä€😀", "number 4", "string ä", "string ä€😀!", "string ä", "number 5", "string Ä€😀", "number 4", "string ä", "string ä€😀!", "string ä", "number 5",
  "string Ä€😀", "number 4", "string ä", "string ä€😀!", "string ä", "number 5", "string Ä€😀", "number 4", "string ä", "string ä€😀!", "string ä", "string ä1",
  "number NaN", "string ä1", "number NaN", "string ä1", "number NaN", "string ä1", "number NaN", "string ä1", "number NaN", "string ä1", "number NaN", "string ä",
  "TypeError", "string ä", "TypeError", "string ä", "TypeError", "string ä", "TypeError", "string ä", "TypeError", "string ä", "TypeError", "number 4", "number 2",
  "number 228", "boolean false", "number 4", "number 2", "number 228", "boolean false", "number 4", "number 2", "number 228", "boolean false", "number 4", "number 2",
  "number 228", "boolean false", "number 4", "number 2", "number 228", "boolean false", "number 4", "number 2", "number 228", "boolean false", "number NaN", "TypeError",
  "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError",
  "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError",
  "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN",
  "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "undefined undefined",
  "TypeError", "string 5!", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string 5!", "undefined undefined", "number NaN",
  "TypeError", "undefined undefined", "TypeError", "string 5!", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string 5!",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string 5!", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "string 5!", "undefined undefined", "number 6", "number 10", "number 6", "number 10", "number 6", "number 10", "number 6",
  "number 10", "number 6", "number 10", "number 6", "number 10", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined",
  "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined",
  "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false",
  "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN",
  "undefined undefined", "number NaN", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN",
  "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false",
  "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError",
  "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError",
  "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "undefined undefined", "TypeError", "string 5!", "undefined undefined", "number NaN",
  "TypeError", "undefined undefined", "TypeError", "string 5!", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string 5!",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string 5!", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "string 5!", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string 5!",
  "undefined undefined", "number NaN", "TypeError", "number NaN", "TypeError", "number NaN", "TypeError", "number NaN", "TypeError", "number NaN", "TypeError",
  "number NaN", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined",
  "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN",
  "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined",
  "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false",
  "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError",
  "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError",
  "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError",
  "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN",
  "TypeError", "undefined undefined", "TypeError", "string true!", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string true!",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string true!", "undefined undefined", "number NaN", "TypeError",
  "undefined undefined", "TypeError", "string true!", "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string true!",
  "undefined undefined", "number NaN", "TypeError", "undefined undefined", "TypeError", "string true!", "undefined undefined", "number NaN", "number 2", "number NaN",
  "number 2", "number NaN", "number 2", "number NaN", "number 2", "number NaN", "number 2", "number NaN", "number 2", "undefined undefined", "TypeError",
  "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined", "TypeError", "undefined undefined",
  "TypeError", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN",
  "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "number NaN", "undefined undefined",
  "number NaN", "boolean false", "number NaN", "undefined undefined", "number NaN", "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "number 0", "TypeError", "number 0", "TypeError", "number 0", "TypeError", "number 0", "TypeError", "number 0", "TypeError", "number 0", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "boolean false", "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError",
  "boolean false", "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "boolean false",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "string undefined!", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "string undefined!", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "string undefined!", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "string undefined!", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "string undefined!", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "number NaN", "TypeError", "number NaN", "TypeError", "number NaN", "TypeError",
  "number NaN", "TypeError", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "string none", "TypeError", "number 0", "boolean false", "string none", "TypeError", "number 0",
  "boolean false", "string none", "TypeError", "number 0", "boolean false", "string none", "TypeError", "number 0", "boolean false", "string none", "TypeError",
  "number 0", "boolean false", "TypeError", "TypeError", "TypeError", "TypeError", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError",
  "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN",
  "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError",
  "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "number 0", "TypeError", "string () => 6!",
  "undefined undefined", "number NaN", "TypeError", "number 0", "TypeError", "string () => 6!", "undefined undefined", "number NaN", "TypeError", "number 0", "TypeError",
  "string () => 6!", "undefined undefined", "number NaN", "TypeError", "number 0", "TypeError", "string () => 6!", "undefined undefined", "number NaN", "TypeError",
  "number 0", "TypeError", "string () => 6!", "undefined undefined", "number NaN", "TypeError", "number 0", "TypeError", "string () => 6!", "undefined undefined",
  "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN",
  "number 6", "number 6", "number 6", "number 6", "number 6", "number 6", "number 6", "number 6", "number 6", "number 6", "number 6", "number 6", "number NaN",
  "number 0", "number NaN", "boolean false", "number NaN", "number 0", "number NaN", "boolean false", "number NaN", "number 0", "number NaN", "boolean false",
  "number NaN", "number 0", "number NaN", "boolean false", "number NaN", "number 0", "number NaN", "boolean false", "number NaN", "number 0", "number NaN",
  "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN",
  "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError",
  "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined",
  "number NaN", "TypeError", "boolean false", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "TypeError",
  "boolean false", "number NaN", "TypeError", "number 2", "TypeError",
  "string class Foo {\n  constructor(n        , s        ) { this.n = n; this.s = s; }\n  n        ; s        ; #secret = 41;\n  twice()         { return this.n * 2; }\n  loud()         { return this.s.toUpperCase(); }\n  secret()         { return this.#secret + 1; }\n  get half()         { return this.n / 2; }\n}!",
  "undefined undefined", "number NaN", "TypeError", "number 2", "TypeError",
  "string class Foo {\n  constructor(n        , s        ) { this.n = n; this.s = s; }\n  n        ; s        ; #secret = 41;\n  twice()         { return this.n * 2; }\n  loud()         { return this.s.toUpperCase(); }\n  secret()         { return this.#secret + 1; }\n  get half()         { return this.n / 2; }\n}!",
  "undefined undefined", "number NaN", "TypeError", "number 2", "TypeError",
  "string class Foo {\n  constructor(n        , s        ) { this.n = n; this.s = s; }\n  n        ; s        ; #secret = 41;\n  twice()         { return this.n * 2; }\n  loud()         { return this.s.toUpperCase(); }\n  secret()         { return this.#secret + 1; }\n  get half()         { return this.n / 2; }\n}!",
  "undefined undefined", "number NaN", "TypeError", "number 2", "TypeError",
  "string class Foo {\n  constructor(n        , s        ) { this.n = n; this.s = s; }\n  n        ; s        ; #secret = 41;\n  twice()         { return this.n * 2; }\n  loud()         { return this.s.toUpperCase(); }\n  secret()         { return this.#secret + 1; }\n  get half()         { return this.n / 2; }\n}!",
  "undefined undefined", "number NaN", "TypeError", "number 2", "TypeError",
  "string class Foo {\n  constructor(n        , s        ) { this.n = n; this.s = s; }\n  n        ; s        ; #secret = 41;\n  twice()         { return this.n * 2; }\n  loud()         { return this.s.toUpperCase(); }\n  secret()         { return this.#secret + 1; }\n  get half()         { return this.n / 2; }\n}!",
  "undefined undefined", "number NaN", "TypeError", "number 2", "TypeError",
  "string class Foo {\n  constructor(n        , s        ) { this.n = n; this.s = s; }\n  n        ; s        ; #secret = 41;\n  twice()         { return this.n * 2; }\n  loud()         { return this.s.toUpperCase(); }\n  secret()         { return this.#secret + 1; }\n  get half()         { return this.n / 2; }\n}!",
  "undefined undefined", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN", "number NaN",
  "number NaN", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "number NaN", "number 2", "number NaN", "boolean false", "number NaN", "number 2", "number NaN", "boolean false", "number NaN", "number 2",
  "number NaN", "boolean false", "number NaN", "number 2", "number NaN", "boolean false", "number NaN", "number 2", "number NaN", "boolean false", "number NaN",
  "number 2", "number NaN", "boolean false", "number 9", "number 4", "number 2", "number 6", "string XY", "number 42", "number 1.5", "number 9", "number NaN",
  "TypeError", "undefined undefined", "undefined undefined", "number 9", "number 5", "number NaN", "number 6", "number 6", "number 9", "number 7", "number 10",
  "number 14", "number 4", "number 2", "number 11", "string XY", "number 42", "number 1.5", "number 14", "number NaN", "TypeError", "undefined undefined",
  "undefined undefined", "number 14", "number 5", "number NaN", "number 11", "number 11", "number 9", "number 12", "number 10", "number 4", "number 7", "number 2",
  "number 3", "string pair", "number 0", "number 0", "number 10", "number 7", "string pair", "number 2", "number 3", "number 4", "number 0", "number -1", "number 7",
  "number 3", "number 9", "number 0", "number 0", "number 4", "number 7", "number 3", "number 3", "string pair", "number 0", "number 0", "number 10", "number 7",
  "string pair", "number 3", "number 3", "number 4", "number 0", "number -1", "number 7", "number 3", "number 9", "number 0", "number 0", "undefined undefined",
  "number NaN", "number 0", "undefined undefined", "string pair", "number 0", "number 0", "number NaN", "number NaN", "string pair", "number 0", "undefined undefined",
  "undefined undefined", "number 0", "number NaN", "number NaN", "undefined undefined", "number NaN", "number 0", "number 0", "string b", "string ab", "number 2",
  "string a", "string pair", "number 0", "number 0", "string NaNb", "string ab", "string pair", "number 2", "string a", "string b", "number 0", "number NaN", "string ab",
  "string a", "string 0aaa", "number 0", "number 0", "TypeError", "string seven1", "undefined undefined", "TypeError", "number 7", "TypeError", "undefined undefined",
  "number NaN", "number NaN", "TypeError", "undefined undefined", "undefined undefined", "TypeError", "string sevenundefined", "number NaN", "number NaN", "TypeError",
  "string 0sevensevenseven", "TypeError", "number 10", "TypeError", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN",
  "number NaN", "TypeError", "undefined undefined", "undefined undefined", "TypeError", "TypeError", "number NaN", "number NaN", "TypeError", "number NaN", "TypeError",
  "number 10", "TypeError", "number 6", "number 4", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "number NaN", "TypeError",
  "undefined undefined", "undefined undefined", "TypeError", "number 9", "number NaN", "number NaN", "TypeError", "number 15", "TypeError", "number 10", "TypeError",
  "string [object Object]1", "undefined undefined", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "number NaN", "TypeError",
  "undefined undefined", "undefined undefined", "TypeError", "string [object Object]undefined", "number NaN", "number NaN", "TypeError",
  "string 0[object Object][object Object][object Object]", "TypeError", "number 10", "TypeError", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "number NaN", "number NaN", "TypeError", "undefined undefined", "undefined undefined", "TypeError", "TypeError", "number NaN", "number NaN",
  "TypeError", "number NaN", "TypeError", "number 0", "TypeError", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number 22",
  "number 15", "TypeError", "number 2", "number 7", "TypeError", "TypeError", "number -1", "number 15", "TypeError", "number NaN", "TypeError", "number 0", "TypeError",
  "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "string NaNb", "number 4", "string ABC", "number 3", "string a", "TypeError",
  "TypeError", "number 3", "number 3", "TypeError", "number NaN", "TypeError", "number 0", "TypeError", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "string NaN€", "number 5", "string Ä€😀", "number 4", "string ä", "TypeError", "TypeError", "number 4", "number 4", "TypeError", "number NaN",
  "TypeError", "number 0", "TypeError", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "number NaN", "TypeError",
  "undefined undefined", "undefined undefined", "TypeError", "TypeError", "number NaN", "number NaN", "TypeError", "number NaN", "TypeError", "number 0", "TypeError",
  "number NaN", "TypeError", "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "number NaN", "TypeError", "undefined undefined",
  "undefined undefined", "TypeError", "TypeError", "number NaN", "number NaN", "TypeError", "number NaN", "TypeError", "number 0", "TypeError", "number NaN", "TypeError",
  "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "number NaN", "TypeError", "undefined undefined", "undefined undefined", "TypeError",
  "TypeError", "number NaN", "number NaN", "TypeError", "number NaN", "TypeError", "number 0", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "number 0", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError", "TypeError",
  "TypeError", "TypeError", "TypeError", "TypeError", "string none", "string none", "TypeError", "TypeError", "number 0", "TypeError", "number NaN", "TypeError",
  "TypeError", "TypeError", "TypeError", "undefined undefined", "number NaN", "number NaN", "TypeError", "number 0", "undefined undefined", "TypeError", "TypeError",
  "number NaN", "number NaN", "TypeError", "number NaN", "TypeError", "number 0", "TypeError", "number NaN", "TypeError", "TypeError", "TypeError", "TypeError",
  "undefined undefined", "number NaN", "number NaN", "TypeError", "number 2", "undefined undefined", "TypeError", "TypeError", "number NaN", "number NaN", "TypeError",
  "number NaN", "TypeError", "number 0",
];
let checked = 0, wrong = 0, refused = 0;
function same(name: string, f: () => unknown, fits = false): void {
  let got: string;
  try { const v = f(); got = typeof v + " " + String(v); } catch (e) { got = e instanceof TypeError ? "TypeError" : "threw " + String(e); }
  if (got === "TypeError" && node[checked] !== "TypeError") refused++;
  if (got !== node[checked] && (fits || got !== "TypeError")) { wrong++; console.log("wrong", name, "|", got, "| Node:", node[checked]); }
  checked++;
}

// The ways in: each asks nothing of the members beside the tuple
class Slot<T> { constructor(v: T) { this.v = v; } v: T; static last: FooPair | undefined; }
class FooSlot { v: FooPair = [0, 0]; }
class TextSlot { v: TextPair = ""; }
class MixedSlot { v: Mixed; }
type Ways<T> = [string, (bad: unknown) => T][];
const fooWays: Ways<FooPair> = [
  ["argument", (bad) => ((f: (x: FooPair) => FooPair) => (f as (x: unknown) => FooPair)(bad))((x) => x)],
  ["result", (bad) => ((() => bad) as () => FooPair)()],
  ["element", (bad) => { const xs: (FooPair)[] = []; (xs as unknown[]).push(bad); return xs[0]!; }],
  ["member", (bad) => { const m = new Map<string, FooPair>(); (m as Map<string, unknown>).set("k", bad); return m.get("k")!; }],
  ["slot", (bad) => { const s = new Slot<FooPair | undefined>(undefined); (s as Slot<unknown>).v = bad; return s.v!; }],
  ["optional", (bad) => { const f = (x?: FooPair) => { if (x === undefined) return undefined; return () => x; }; return (f as (x: unknown) => (() => FooPair) | undefined)(bad)!(); }],
];
const textWays: Ways<TextPair> = [
  ["argument", (bad) => ((f: (x: TextPair) => TextPair) => (f as (x: unknown) => TextPair)(bad))((x) => x)],
  ["result", (bad) => ((() => bad) as () => TextPair)()],
  ["element", (bad) => { const xs: (TextPair)[] = []; (xs as unknown[]).push(bad); return xs[0]!; }],
  ["member", (bad) => { const m = new Map<string, TextPair>(); (m as Map<string, unknown>).set("k", bad); return m.get("k")!; }],
  ["slot", (bad) => { const s = new Slot<TextPair | undefined>(undefined); (s as Slot<unknown>).v = bad; return s.v!; }],
  ["optional", (bad) => { const f = (x?: TextPair) => { if (x === undefined) return undefined; return () => x; }; return (f as (x: unknown) => (() => TextPair) | undefined)(bad)!(); }],
];
const countWays: Ways<CountPair> = [
  ["argument", (bad) => ((f: (x: CountPair) => CountPair) => (f as (x: unknown) => CountPair)(bad))((x) => x)],
  ["result", (bad) => ((() => bad) as () => CountPair)()],
  ["element", (bad) => { const xs: (CountPair)[] = []; (xs as unknown[]).push(bad); return xs[0]!; }],
  ["member", (bad) => { const m = new Map<string, CountPair>(); (m as Map<string, unknown>).set("k", bad); return m.get("k")!; }],
  ["slot", (bad) => { const s = new Slot<CountPair | undefined>(undefined); (s as Slot<unknown>).v = bad; return s.v!; }],
  ["optional", (bad) => { const f = (x?: CountPair) => { if (x === undefined) return undefined; return () => x; }; return (f as (x: unknown) => (() => CountPair) | undefined)(bad)!(); }],
];
const callWays: Ways<CallPair> = [
  ["argument", (bad) => ((f: (x: CallPair) => CallPair) => (f as (x: unknown) => CallPair)(bad))((x) => x)],
  ["result", (bad) => ((() => bad) as () => CallPair)()],
  ["element", (bad) => { const xs: (CallPair)[] = []; (xs as unknown[]).push(bad); return xs[0]!; }],
  ["member", (bad) => { const m = new Map<string, CallPair>(); (m as Map<string, unknown>).set("k", bad); return m.get("k")!; }],
  ["slot", (bad) => { const s = new Slot<CallPair | undefined>(undefined); (s as Slot<unknown>).v = bad; return s.v!; }],
  ["optional", (bad) => { const f = (x?: CallPair) => { if (x === undefined) return undefined; return () => x; }; return (f as (x: unknown) => (() => CallPair) | undefined)(bad)!(); }],
];
const mixedWays: Ways<Mixed> = [
  ["argument", (bad) => ((f: (x: Mixed) => Mixed) => (f as (x: unknown) => Mixed)(bad))((x) => x)],
  ["result", (bad) => ((() => bad) as () => Mixed)()],
  ["element", (bad) => { const xs: Mixed[] = []; (xs as unknown[]).push(bad); return xs[0]!; }],
  ["member", (bad) => { const m = new Map<string, Mixed>(); (m as Map<string, unknown>).set("k", bad); return m.get("k")!; }],
  ["slot", (bad) => { const s = new Slot<Mixed | undefined>(undefined); (s as Slot<unknown>).v = bad; return s.v!; }],
  ["optional", (bad) => { const f = (x?: Mixed) => { if (x === undefined) return undefined; return () => x; }; return (f as (x: unknown) => (() => Mixed) | undefined)(bad)!(); }],
];

const fooN = (u: FooPair) => (Array.isArray(u) ? u[0] + u[1] : u.n + 1);
const fooS = (u: FooPair) => (Array.isArray(u) ? u.length as number : u.s.length);
const fooTwice = (u: FooPair) => (Array.isArray(u) ? u[0] : u.twice());
const fooLoud = (u: FooPair) => (Array.isArray(u) ? "pair" : u.loud());
const fooSecret = (u: FooPair) => (Array.isArray(u) ? 0 : u.secret());
const fooHalf = (u: FooPair) => (Array.isArray(u) ? 0 : u.half);
function fooWrite(u: FooPair) { if (Array.isArray(u)) return 0; u.n = 9; return u.n + 1; }
const fooInstance = (u: FooPair) => (u instanceof Foo ? u.twice() + u.n : u[0] * 2 + u[1]);
const fooMethod = (u: FooPair) => { if (u instanceof Foo) return "foo"; const f = u.join; return f.call(u, "-"); };
const textLength = (u: TextPair) => (typeof u === "string" ? u.length + 1 : u[0] + u[1]);
const textUpper = (u: TextPair) => (Array.isArray(u) ? "pair" : u.toUpperCase());
const textBoth = (u: TextPair) => u.length as number;
const textSlice = (u: TextPair) => String(u.slice(0, 1));
const textPlus = (u: TextPair) => (typeof u === "object" ? u[1] * 2 : u + "!");
const textIndex = (u: TextPair) => u[0];
const countPlus = (u: CountPair) => (typeof u === "number" ? u + 1 : u[0] + 1);
const countElse = (u: CountPair) => (Array.isArray(u) ? u[0] : u * 2);
const callIt = (u: CallPair) => (typeof u === "function" ? u() : u[0]);
const callElse = (u: CallPair) => (Array.isArray(u) ? u[0] : u());
function mixedAll(u: Mixed): unknown {
  if (u === undefined) return "none";
  if (typeof u === "string") return u.length;
  if (u instanceof Foo) return u.twice();
  return u[0] + u[1];
}
const mixedNot = (u: Mixed) => (u! instanceof Foo ? 1 : typeof u! === "string" ? 2 : (u!).length as number);
const mixedElse = (u: Mixed) => { if (Array.isArray(u) || u === undefined) return 0; return typeof u === "string" ? u.charCodeAt(0) : u.n * 2; };
const same3 = (u: Mixed) => u === "abc";
const known = new Foo(1, "a");
const isKnown = (u: FooPair) => u === known;

const values: [string, unknown][] = [
  ["Foo", new Foo(3, "xy")], ["Late", new Late(3, "xy")], ["pair", [3, 4]], ["grown", [3, 4, 5]], ["empty", []], ["texts", ["a", "b"]],
  ["Swapped", new Swapped()], ["Empty", new Empty()], ["literal", { n: 5, s: "five" }], ["other literal", { s: 1, x: 2, n: {} }], ["Map", new Map([["n", 1]])],
  ["bytes", new Uint8Array([7, 8])], ["text", "abc"], ["wide text", "ä€😀"], ["number", 5], ["big", 5n], ["true", true], ["null", null], ["undefined", undefined], ["arrow", () => 6], ["class", Foo],
];
const fooUses: [string, (u: FooPair) => unknown][] = [["n", fooN], ["s", fooS], ["twice", fooTwice], ["loud", fooLoud], ["secret", fooSecret], ["half", fooHalf],
  ["instance", fooInstance], ["join", fooMethod], ["known", isKnown]];
const textUses: [string, (u: TextPair) => unknown][] = [["length", textLength], ["upper", textUpper], ["both", textBoth], ["slice", textSlice], ["plus", textPlus], ["index", textIndex]];
const mixedUses: [string, (u: Mixed) => unknown][] = [["all", mixedAll], ["not", mixedNot], ["else", mixedElse], ["same", same3]];
const pairs = ["pair", "grown"];
const fitting = { foo: ["Foo", "Late", ...pairs], text: ["text", "wide text", ...pairs], count: ["number", ...pairs], call: ["arrow", ...pairs], mixed: ["Foo", "Late", "text", "wide text", ...pairs] };
for (const [name, bad] of values) {
  for (const [way, take] of fooWays) for (const [what, f] of fooUses) same(`${way} ${name} foo ${what}`, () => f(take(bad)), fitting.foo.includes(name));
  for (const [way, take] of textWays) for (const [what, f] of textUses) same(`${way} ${name} text ${what}`, () => f(take(bad)), fitting.text.includes(name));
  for (const [way, take] of countWays) { same(`${way} ${name} count plus`, () => countPlus(take(bad)), fitting.count.includes(name)); same(`${way} ${name} count else`, () => countElse(take(bad)), fitting.count.includes(name)); }
  for (const [way, take] of callWays) { same(`${way} ${name} call`, () => callIt(take(bad)), fitting.call.includes(name)); same(`${way} ${name} call else`, () => callElse(take(bad)), fitting.call.includes(name)); }
  for (const [way, take] of mixedWays) for (const [what, f] of mixedUses) same(`${way} ${name} mixed ${what}`, () => f(take(bad)), fitting.mixed.includes(name));
}

// Without a function value in between: calls that release may inline, fields of a class, a static field, and a loop
function directFoo(u: FooPair): unknown { return Array.isArray(u) ? u[1] : u.twice() + u.n; }
function directText(u: TextPair): unknown { return typeof u === "string" ? u.length : u[0] - u[1]; }
function loop(u: FooPair): number { let s = 0; for (let i = 0; i < 3; i++) s += Array.isArray(u) ? u[0] : u.n; return s; }
function between(u: FooPair, box: { v: unknown }, bad: unknown, other: FooSlot): unknown { box.v = bad; return Array.isArray(other.v) ? 0 : other.v.twice() + (Array.isArray(u) ? 0 : u.n); }
for (const [name, bad] of values) {
  same("direct foo " + name, () => { const xs: FooPair[] = []; (xs as unknown[]).push(bad); return directFoo(xs[0]!); });
  const foos: FooPair[] = [], texts: TextPair[] = [];
  (foos as unknown[]).push(bad); (texts as unknown[]).push(bad);
  const isFoo = fitting.foo.includes(name), isText = fitting.text.includes(name);
  same("direct n " + name, () => fooN(foos[0]!), isFoo);
  same("direct s " + name, () => fooS(foos[0]!), isFoo);
  same("direct twice " + name, () => fooTwice(foos[0]!), isFoo);
  same("direct loud " + name, () => fooLoud(foos[0]!), isFoo);
  same("direct secret " + name, () => fooSecret(foos[0]!), isFoo);
  same("direct half " + name, () => fooHalf(foos[0]!), isFoo);
  same("direct instance " + name, () => fooInstance(foos[0]!), isFoo);
  same("direct length " + name, () => textLength(texts[0]!), isText);
  same("direct upper " + name, () => textUpper(texts[0]!), isText);
  same("direct both " + name, () => textBoth(texts[0]!), isText);
  same("direct index " + name, () => textIndex(texts[0]!), isText);
  const slot = new FooSlot(), text = new TextSlot(), mixed = new MixedSlot();
  same("field foo " + name, () => { (slot as { v: unknown }).v = bad; return directFoo(slot.v); }, isFoo);
  same("field foo n " + name, () => { (slot as { v: unknown }).v = bad; const v = slot.v; return Array.isArray(v) ? 0 : v.n + v.s.length; });
  same("field text " + name, () => { (text as { v: unknown }).v = bad; return directText(text.v); }, isText);
  same("field mixed " + name, () => { (mixed as { v: unknown }).v = bad; return mixedAll(mixed.v); }, fitting.mixed.includes(name));
  same("static " + name, () => { (Slot as unknown as { last: unknown }).last = bad; const v = Slot.last; return v === undefined ? "none" : Array.isArray(v) ? v[0] : v.twice(); });
  same("loop " + name, () => { const xs: FooPair[] = []; (xs as unknown[]).push(bad); return loop(xs[0]!); }, isFoo);
  same("between " + name, () => { const s = new FooSlot(); return between(known, s as { v: unknown }, bad, s); });
  same("write " + name, () => { if (bad === null || typeof bad !== "object" || Array.isArray(bad) || ArrayBuffer.isView(bad) || bad instanceof Map) return 0; const xs: FooPair[] = []; (xs as unknown[]).push(new Foo(1, "w")); return fooWrite(xs[0]!); });
}
console.log(checked, "checked,", wrong, "wrong");
