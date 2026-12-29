// Subclasses of Error: the prototype-level defaults (`name`, `message`, `cause`) are inherited; fields and assignments
// that the subclass writes become own, enumerable properties as in JS.
class Plain extends Error {}
class Assigned extends Error {
  constructor(m: string) {
    super(m);
    this.name = "Assigned";
  }
}
class Field extends Error {
  override name = "Field";
  extra = 3;
}
class Detail extends TypeError {
  code: number;
  constructor(m: string, code: number) {
    super(m);
    this.code = code;
  }
}
class Quiet extends Error {
  constructor() {
    super();
  }
}
function show(label: string, e: Error): void {
  console.log(
    label, e.name, JSON.stringify(e.message),
    Object.hasOwn(e, "name"), Object.hasOwn(e, "message"),
    Object.keys(e), JSON.stringify(e), String(e), e instanceof Error,
  );
}
show("plain", new Plain("p"));
show("assigned", new Assigned("a"));
show("field", new Field("f"));
show("detail", new Detail("d", 9));
show("quiet", new Quiet());
const c = new Plain("c", { cause: new Error("inner") });
console.log(Object.hasOwn(c, "cause"), (c.cause as Error).message, Object.keys(c));

// The own keys of an error come in the order in which its constructors create them: `name` after the fields of the class
// that stores it.
const keys = (label: string, e: Error): void => {
  console.log(label, Object.keys(e).join(), JSON.stringify(e), JSON.stringify({ ...e }));
  const seen: string[] = [];
  for (const k in e) seen.push(k);
  console.log(" ", seen.join(), Object.entries(e).map(([k, v]) => `${k}=${String(v)}`).join());
};

class InBody extends Error {
  code = 3;
  constructor(message: string) { super(message); this.name = "InBody"; }
}
class Below extends InBody {
  detail = "d";
  constructor(n: number) { super("m"); this.detail += n; }
}
class Again extends InBody {
  late = true;
  constructor() { super("m"); this.name = "Again"; }
}
class AsField extends Error {
  first = 1;
  override name = "AsField";
  last = 2;
}
class BelowField extends AsField { more = 3; }
class NoName extends Error { code = 7; more = 8; }
class BelowNoName extends NoName {
  own = 9;
  constructor() { super("m"); this.name = "BelowNoName"; }
}
class Sometimes extends Error {
  code = 1;
  constructor(named: boolean) { super("m"); if (named) this.name = "Sometimes"; }
}
class Typed extends TypeError {
  code = "E";
  constructor() { super("t"); this.name = "Typed"; }
}
class Declared extends Error {
  declare name: string;
  a = 1;
  b = 2;
}
class WithCause extends Error {
  code = 1;
  constructor() { super("m", { cause: "c" }); this.name = "WithCause"; }
}

keys("InBody", new InBody("m"));
keys("Below", new Below(5));
keys("Again", new Again());
keys("AsField", new AsField());
keys("BelowField", new BelowField());
const plain = new NoName("m");
keys("NoName", plain);
plain.name = "given";
keys("NoName, named later", plain);
keys("BelowNoName", new BelowNoName());
keys("Sometimes", new Sometimes(true));
keys("Sometimes not", new Sometimes(false));
keys("Typed", new Typed());
const d = new Declared("m");
d.name = "n";
keys("Declared", d);
keys("WithCause", new WithCause());
const root = new Error("m");
root.name = "base";
keys("base", root);
