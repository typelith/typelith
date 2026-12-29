// Classes as values: a factory registry `Map<string, new () => Base>` and `create<T>(ctor: new () => T)`.
// Plugin, Loud and Quiet are never constructed with a static `new` (only through the registry), so a closed-world
// analysis that counted only `new C()` sites would think they have no instances (RTA instantiation, dead-class layout,
// TFA cones for the virtual `speak` call, the constructor reached only through the entry).

abstract class Base {
  static made = 0;
  readonly id: number;
  constructor() {
    Base.made++;
    this.id = Base.made;
  }
  abstract speak(): string;
  describe(): string {
    return `${this.speak()}#${this.id}`;
  }
}

class Loud extends Base {
  speak(): string {
    return "LOUD";
  }
}

class Quiet extends Base {
  volume = 0.5;
  override speak(): string {
    return `quiet(${this.volume})`;
  }
}

class Plugin extends Quiet {
  name: string;
  constructor() {
    super();
    this.name = "plugin";
    this.volume = 1.25;
  }
  override speak(): string {
    return `${this.name}:${super.speak()}`;
  }
}

const registry = new Map<string, new () => Base>();
function register(key: string, ctor: new () => Base): void {
  registry.set(key, ctor);
}
register("loud", Loud);
register("quiet", Quiet);
register("plugin", Plugin);

function make(key: string): Base | undefined {
  const ctor = registry.get(key);
  return ctor ? new ctor() : undefined;
}

function create<T>(ctor: new () => T): T {
  return new ctor();
}

const all: Base[] = [];
for (const key of ["loud", "plugin", "quiet", "missing", "plugin"]) {
  const b = make(key);
  console.log(key, b === undefined ? "none" : b.describe());
  if (b) all.push(b);
}
const q: Quiet = create(Quiet);
const p = create(Plugin);
console.log(q.speak(), p.speak(), p.name, p instanceof Quiet, q instanceof Plugin);
console.log(all.map((b) => b.speak()).join(","), Base.made);

// the registry's values, compared and listed
const keys: string[] = [];
for (const [k, c] of registry) keys.push(`${k}=${c.name}/${c === Plugin ? "P" : c === Quiet ? "Q" : "?"}`);
console.log(keys.join(" "));
console.log(registry.get("plugin") === Plugin, registry.get("loud") === registry.get("loud"), typeof registry.get("quiet"));
