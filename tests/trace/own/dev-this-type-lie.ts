// @deviation: #22 — A value typed `this` that is not an instance of the receiver's class (reached through a base-class or interface view) fails a checked conversion with TypeError where it is converted (an override's parameter, a read of a `this` field, a `this` result); Node goes on and reads undefined
function attempt(label: string, f: () => string): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, "TypeError", e instanceof TypeError);
  }
}

class Vec2 {
  x = 1;
  y = 2;
  copy(v: this): this { this.x = v.x; this.y = v.y; return this; }
  describe(): string { return "vec2"; }
  // a lie in return position: the result is a Vec2 whatever the receiver is
  cloneLie(): this { return new Vec2() as this; }
}
class Vec3 extends Vec2 {
  z = 3;
  override copy(v: this): this { super.copy(v); this.z = v.z; return this; }
  override describe(): string { return "vec3 z=" + this.z; }
}

// parameter position: Vec3.copy is entered with a Vec2 through the base view
const v3 = new Vec3();
const asBase: Vec2 = v3;
attempt("param", () => "" + asBase.copy(new Vec2()).x);
console.log("after param", v3.x, v3.z);
// the inherited (not overridden) method with the same argument is fine: its parameter is a Vec2
attempt("inherited", () => "" + new Vec2().copy(asBase).y);

// return position: the call site converts the result to the receiver's class
attempt("return", () => v3.cloneLie().describe());
attempt("return z", () => "" + v3.cloneLie().z);
attempt("return base view", () => asBase.cloneLie().describe());

// field position: written through the base view, read through the subclass view
class Node0 {
  parent: this | null = null;
  name = "n";
  label(): string { return "node " + this.name; }
}
class Elem extends Node0 {
  tag = "div";
  override label(): string { return "elem " + this.tag; }
}
const kid = new Elem();
const kidAsBase: Node0 = kid;
kidAsBase.parent = new Node0();
attempt("field tag", () => kid.parent!.tag);
attempt("field label", () => kid.parent!.label());
attempt("field via base view", () => kidAsBase.parent!.label());

// interface position: a `this` parameter of an interface method receives another implementer
interface Eq {
  equals(o: this): boolean;
}
class P implements Eq {
  v = 1;
  equals(o: this): boolean { return this.v === o.v; }
}
class Q implements Eq {
  w = 1;
  equals(o: this): boolean { return this.w === o.w; }
}
const e1: Eq = new P();
attempt("iface same", () => "" + e1.equals(new P()));
attempt("iface other", () => "" + e1.equals(new Q()));
