// A declaration's JS name comes from the structured declaration record, never from guessing at name prefixes.
// A class really named `$class` and functions named `$foo` / `$AnonClass1` keep their names; anonymous classes and
// functions report ""; static and instance members (accessors included) of the same name stay apart.
class $class {
  static who(): string { return "dollar-class"; }
}
console.log($class.name, $class.who(), new $class() instanceof $class);

class $AnonClass1 {}
console.log($AnonClass1.name);

function $foo(): number { return 1; }
const $bar = (): number => 2;
console.log($foo.name, $foo(), $bar.name, $bar());

function makeAnon(): new () => object {
  return class {};
}
const anonClass = makeAnon();
console.log(JSON.stringify(anonClass.name));
const fns: (() => number)[] = [() => 3, function (): number { return 4; }];
for (const f of fns) console.log(JSON.stringify(f.name), f());
const named = class Inner {};
const aliased = class {};
console.log(named.name, aliased.name);

class Both {
  private v = 1;
  static count = 10;
  count = 20;
  static get x(): string { return "static-x"; }
  get x(): string { return "inst-x:" + this.v; }
  set x(s: string) { this.v = s.length; }
  static set y(n: number) { Both.count = n; }
  static get y(): number { return Both.count; }
  y(): number { return this.count; }
}
const b = new Both();
console.log(Both.x, b.x);
b.x = "four";
console.log(b.x, Both.count, b.count);
Both.y = 7;
console.log(Both.y, b.y(), Both.count);
