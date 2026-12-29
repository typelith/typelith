class Root {
  static label(): string { return "root"; }
  static x = 1;
  static y = 10;
  static write(n: number): number { return this.y = n; }
}
class Middle extends Root {}
class Leaf extends Middle {
  static setX(n: number): number { return super.x = n; }
  static readBase(): number { return super.x; }
}
console.log(Object.hasOwn(Middle, "x"), Middle.x = 2, Root.x, Middle.x, Leaf.x);
console.log(Leaf.setX(3), Leaf.readBase(), Root.x, Middle.x, Leaf.x);
console.log(Middle.x++, Middle.x, Root.x, Object.keys(Middle).join(","));
console.log(Leaf.write(20), Leaf.y, Root.y, Object.hasOwn(Leaf, "y"));
console.log(Reflect.deleteProperty(Leaf, "x"), Leaf.x, Object.hasOwn(Leaf, "x"));

Middle.label = () => "middle";
console.log(Root.label(), Middle.label(), Leaf.label(), Object.hasOwn(Middle, "label"));

const key = "y";
Middle[key] = 15;
console.log(Root.y, Middle[key], Leaf.y, Object.hasOwn(Middle, key));
console.log(Middle[key]++, Middle.y, Root.y);
function write(C: typeof Root, k: "x" | "y", n: number): number { return C[k] = n; }
console.log(write(Leaf, "x", 30), Root.x, Middle.x, Leaf.x);
