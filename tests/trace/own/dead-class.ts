// dead class elimination: the classes below have no instances; they appear only in types, instanceof and null values, and behavior must match V8JS.
class Base {
  tag = "base";
  describe(): string { return "I am " + this.tag; }
}
class Kid extends Base {
  tag2 = "kid";
}
// no instances, appears only in types and instanceof
class Ghost {
  v = 1;
  who(): string { return "ghost"; }
}
class GhostKid extends Base {
  extra = 2;
}
// no instances, but with member access (the receiver can only be null)
class Phantom {
  v = 7;
  who(): string { return "phantom"; }
}

class Holder {
  name = "holder";
  peer: Ghost | null = null;
  later: Ghost | undefined = undefined;
  kid: GhostKid | null = null;
}

function isGhost(x: unknown): boolean { return x instanceof Ghost; }
function isGhostKid(x: unknown): boolean { return x instanceof GhostKid; }
function noGhost(): Ghost | null { return null; }
function takeGhost(g: Ghost | undefined): string { return g === undefined ? "none" : "some"; }
function noPhantom(n: number): Phantom | null { return n > 100 ? new Phantom2().inner() : null; }
class Phantom2 { inner(): Phantom | null { return null; } }

console.log(isGhost(1), isGhost("s"), isGhost(null), isGhost(undefined), isGhost(new Base()), isGhost([]), isGhost({ v: 1 }));
console.log(isGhostKid(new Base()), isGhostKid(new Kid()), new Kid() instanceof Base);
console.log(noGhost() === null, takeGhost(undefined), takeGhost(noGhost() ?? undefined));

// upcast of a null of an uninstantiated subclass to a parent with instances
const k: GhostKid | null = null as GhostKid | null;
const b: Base | null = k;
console.log(b === null, b === k);
const list: Base[] = [new Base(), new Kid()];
const gs: Ghost[] = [];
const kids: GhostKid[] = [];
console.log(list.length, gs.length, kids.length, gs.map((g) => g.v).length);
for (const g of gs) console.log(g.who());

// a field whose type contains a dead class: defaults, reflection, JSON
const h = new Holder();
console.log(JSON.stringify(h), Object.keys(h).join(","));
console.log(h);
h.peer = noGhost();
h.later = noGhost() ?? undefined;
console.log(h.peer === null, h.later === undefined, h.kid === null);

// a closure type containing a dead class
const f: (g: Ghost | null) => Ghost | null = (g) => g;
console.log(f(null) === null);

// access on a null receiver: fields and methods must throw TypeError
const p = noPhantom(1);
try {
  console.log((p as Phantom).v);
} catch (e) {
  console.log(e instanceof TypeError, e instanceof Ghost);
}
try {
  console.log((p as Phantom).who());
} catch (e) {
  console.log(e instanceof TypeError, e instanceof GhostKid);
}
console.log(p?.v, p?.who());

// a caught class with instances tests false against the dead class
try {
  throw new Kid();
} catch (e) {
  console.log(e instanceof Ghost, e instanceof GhostKid, e instanceof Kid, (e as Base).describe());
}
