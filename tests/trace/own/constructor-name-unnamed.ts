// `x.constructor` of classes that the program names nowhere as values: the class value is there, with its name, its static
// members and its identity, for the program's own classes and for the globals.
class Shape {
  static made = 0;
  static count(): number { return ++Shape.made; }
  self(): string { return this.constructor.name; }
}
class Square extends Shape {}
class Silent extends Shape { static override count(): number { return -1; } }
const shapes: Shape[] = [new Shape(), new Square(), new Silent()];
console.log(shapes.map(s => s.constructor.name).join(" "), shapes.map(s => s.self()).join(" "));
console.log(shapes.map(s => (s.constructor as typeof Shape).count()).join(" "));
console.log(shapes[0]!.constructor === new Shape().constructor, shapes[0]!.constructor === shapes[1]!.constructor, typeof shapes[1]!.constructor);

console.log(new Uint8Array(1).constructor.name, new Uint8ClampedArray(1).constructor.name, new Float64Array(1).constructor.name, new Uint8Array(4).subarray(1).constructor.name);
console.log(new ArrayBuffer(1).constructor.name, new DataView(new ArrayBuffer(1)).constructor.name);
console.log(new Map().constructor.name, new Set().constructor.name, new WeakMap().constructor.name);
console.log(new Date(0).constructor.name, new RegExp("a").constructor.name, Promise.resolve(1).constructor.name, new URL("http://a/").constructor.name);
const errors: Error[] = [new Error("e"), new TypeError("t"), new RangeError("r")];
console.log(errors.map(e => e.constructor.name).join(" "));
for (const a of [new Int8Array(1), new Int16Array(1), new Uint32Array(1)]) console.log(a.constructor.name, a.constructor.length);
class Pair { a: number; b: number; constructor(a: number, b: number) { this.a = a; this.b = b; } }
console.log(new Pair(1, 2).constructor.name, new Pair(1, 2).constructor.length);
