class Parent {
  seen = 0;
  set value(n: number) { this.seen = n; }
  set twice(n: number) { this.seen = n * 2; }
  m(): string { return "parent"; }
  static count = 4;
}
class Child extends Parent {
  put(k: "value"): number { return super[k] = 7; }
  choose(k: "value" | "twice"): number { return super[markKey(k)] = markValue(); }
  replace(): void { super["m"] = () => "child"; }
  static put(k: "count", n: number): number { return super[k] = n; }
}
const c = new Child();
console.log(c.put("value"), c.seen, Object.hasOwn(c, "value"));
c.replace();
console.log(c.m(), new Child().m(), Object.hasOwn(c, "m"));
console.log(Child.put("count", 8), Child.count, Parent.count);

function markKey(k: "value" | "twice"): "value" | "twice" { console.log("key", k); return k; }
function markValue(): number { console.log("value"); return 9; }
console.log(c.choose("twice"), c.seen, c.choose("value"), c.seen);
