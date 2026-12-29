// AD71-03. The getter must run before prefix arguments, even if the bound function is never called.
const holder = { f: () => 1 };
const bound = holder.f.bind(holder);
holder.f = () => 2;
console.log(bound(), holder.f());

class Source {
  reads = 0;
  get g(): (n: number) => number {
    const serial = ++this.reads;
    return (n: number) => serial * 10 + n;
  }
}
const obj = new Source();
const saved = obj.g.bind(obj, obj.reads);
console.log(obj.reads);
console.log(saved(), saved(), obj.reads);
console.log(obj.g.call(obj, 3), obj.g.apply(obj, [4]), obj.reads);
