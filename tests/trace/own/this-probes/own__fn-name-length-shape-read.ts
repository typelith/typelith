// The dynamic-`this` probes split out of fn-name-length-shape-read.ts (a method read as a function value);
interface HasLen { length: number }
interface HasName { name: string }
class Box {
  name: string = "box";
  length: number = 42;
  m(a: number, b: number): number { return a + b; }
  static make(a: number): Box { return new Box(); }
}
function len(o: HasLen): number { return o.length; }
function nm(o: HasName): string { return o.name; }
const b = new Box();
const mv = b.m;
console.log(len(mv), nm(mv));
export {};
