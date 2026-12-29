// `key in obj` finds what a class puts on its prototype, own or inherited; Object.hasOwn and Object.keys do not.
export {};
abstract class Base {
  x: number = 1;
  abstract todo(): void;
  m(): number { return 1; }
  get g(): number { throw new Error("`in` runs no getter"); }
  set s(_: number) {}
  static st = 1;
  static sm(): void {}
}
class Sub extends Base {
  todo(): void {}
  own(): void {}
}
const o: Sub = new Sub();
console.log("x" in o, "z" in o, "m" in o, "g" in o, "s" in o, "todo" in o, "own" in o, "st" in o, "sm" in o, "constructor" in o);
const names: string[] = ["x", "z", "m", "g", "s", "todo", "own", "st", "constructor"];
console.log(names.map(name => name in o).join(), names.map(name => Object.hasOwn(o, name)).join(), Object.keys(o).join());

interface Closes { close(): void }
interface Data { size: number }
class File implements Closes { size: number = 3; close(): void { console.log("closed"); } }
function end(v: Closes | Data): void {
  if ("close" in v) v.close(); else console.log("data", v.size);
}
end(new File());
end({ size: 4 });
end({ close() { console.log("literal"); } });
console.log("get" in new Map(), "add" in new Set(), "size" in new Map(), "then" in Promise.resolve(), "message" in new Error("e"));
