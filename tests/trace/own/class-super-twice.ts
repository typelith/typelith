// A second super(...) evaluates its arguments and runs the parent constructor completely (ECMA-262 SuperCall:
// Construct first, then BindThisValue throws ReferenceError). The parent works on a new object; `this` and its fields
// keep what the first call made, and the derived field initializers do not run again.
const log: string[] = [];
let second: Base | undefined;

class Res {
  constructor(public id: number) {}
}

class Base {
  tag: string;
  res: Res;
  constructor(n: number) {
    log.push(`base ${n} ${this instanceof Derived} ${this.kind()}`);
    this.tag = "b" + n;
    this.res = new Res(n);
    if (n === 2) second = this;
  }
  kind(): string { return "base"; }
}

function arg(n: number): number {
  log.push("arg " + n);
  return n;
}

class Derived extends Base {
  f = (log.push("field init"), 7);
  constructor(mode: number) {
    super(arg(1));
    if (mode === 1) {
      try {
        super(arg(2));
      } catch (e) {
        log.push(`${(e as Error).name}: ${(e as Error).message} ${e instanceof ReferenceError}`);
      }
    }
    if (mode === 2) super(arg(3));
    log.push(`after ${this.tag} ${this.res.id} ${this.f}`);
  }
  override kind(): string { return "derived"; }
}

const d = new Derived(1);
console.log(log.join(" | "));
console.log(d.tag, d.res.id, d.f, Object.keys(d).join(","));
if (second !== undefined) {
  // the parent's fields are set on the new instance; the derived initializers never ran on it
  console.log(second.tag, second.res.id, (second as unknown as { f?: number }).f, second instanceof Derived, second === d);
}

log.length = 0;
try {
  new Derived(2);
  console.log("no throw");
} catch (e) {
  console.log(`uncaught by the constructor: ${(e as Error).name} ${(e as Error).message}`);
}
console.log(log.join(" | "));

// A super(...) in a loop: the first iteration binds `this`, the second throws after running the parent again.
class Looped extends Base {
  count = 0;
  constructor() {
    let i = 0;
    while (true) {
      try {
        super(10 + i);
      } catch (e) {
        log.push(`loop ${i} ${(e as Error).name}`);
        break;
      }
      this.count++;
      i++;
    }
  }
}
log.length = 0;
const l = new Looped();
console.log(log.join(" | "));
console.log(l.tag, l.res.id, l.count);

// Branches with one super(...) each stay single calls.
class Branchy extends Base {
  g = "g";
  constructor(flag: boolean) {
    if (flag) super(20);
    else super(21);
  }
}
log.length = 0;
console.log(new Branchy(true).tag, new Branchy(false).tag, new Branchy(false).g, log.length);
