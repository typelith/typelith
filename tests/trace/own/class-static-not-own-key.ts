// Static fields live on the class, not on its instances: they are not own keys of an instance and take no instance slot.
class St {
  static count = 0;
  static label = "L";
  pub = 2;
  other = "o";
  static make(): St {
    St.count++;
    return new St();
  }
}
const s = St.make();
console.log(Object.keys(s).join(","), JSON.stringify(s), "count" in s, Object.entries(s).length);
const ks: string[] = [];
for (const k in s) ks.push(k);
console.log(ks.join(","));
const dyn = s as unknown as { [k: string]: unknown };
console.log(dyn["count"], dyn["label"], dyn["pub"]);
console.log(JSON.stringify({ ...s }));

class Sub extends St {
  static extra = 1;
  mine = true;
}
console.log(Object.keys(new Sub()).join(","), JSON.stringify(new Sub()), St.count, St.label, Sub.extra);

function local(): string {
  class Local {
    x = 7;
    static created = 0;
    constructor() {
      Local.created++;
    }
  }
  const a = new Local();
  const b = new Local();
  return Object.keys(a).join(",") + ":" + JSON.stringify(b) + ":" + Local.created;
}
console.log(local());

const Point = class {
  static created = 0;
  x = 1;
  y = 2;
};
Point.created++;
console.log(Object.keys(new Point()).join(","), JSON.stringify(new Point()), Point.created);

// A static field called name or length is an own key like any other; what a function is born with, or gets from bind, is not.
class Named {
  static id = 1;
  static name = "x";
}
class Sized {
  static id = 1;
  static length = 7;
}
function twice(a: number): number {
  return a * 2;
}
console.log(JSON.stringify(Object.keys(Named)), JSON.stringify(Object.entries(Sized)), Object.keys(twice.bind(null)).length, Named.name);
