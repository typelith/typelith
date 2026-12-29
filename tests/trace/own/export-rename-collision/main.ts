// Public export names and local declaration paths are two namespaces. When a renamed export collides with a declaration of the same name in the module, importers, re-exports, `export *`,
// namespaces and types must all resolve to the exported declaration, while the module itself still uses the local one.
import { A, B, f, g, one, two, Hidden, hid, localF, create, localNames } from "./swap-lib";
import { A as BA, C as BC, f as bf, g as bg, own, make } from "./barrel";
import { helper, useHelper, A as StarA, f as starF } from "./star";
import * as ns from "./swap-lib";
import * as viaBarrel from "./barrel";
import type { P, Q } from "./types";
import { Box, Crate } from "./types";
import { viaSelf } from "./self";
import "./cycle-a";

console.log(new A().m(2), new B().m(1), A.s(), B.s());
console.log(f(), g(), localF());
console.log(one, two);
console.log(new Hidden().m(), hid());
console.log(create(), "|", localNames());

class SubA extends A { override m(v: number): string { return super.m(v) + "sub"; } }
class SubB extends B { static twice(): string { return super.s() + B.s(); } }
const sub: unknown = new SubA();
console.log(new SubA().m(2), sub instanceof A, sub instanceof B);
console.log(new SubB().m(1), SubB.twice(), new SubB() instanceof B, (new SubB() as unknown) instanceof A);

console.log(new BA().m(3), new BC().m(4), BA.s(), BC.s(), bf(), bg(), own(), make());
console.log(BA === B, BC === A, StarA === A);
console.log(helper(), useHelper(), new StarA().m(5), starF());

console.log(new ns.A().m(6), new ns.B().m(7), ns.A.s(), ns.f(), ns.g(), ns.one, ns.two, ns.create());
console.log(new viaBarrel.A().m(8), new viaBarrel.C().m(9), viaBarrel.g(), viaBarrel.own());
const obj: Record<string, unknown> = { ...ns };
console.log(Object.keys(obj).join(), obj["A"] === A, obj["B"] === B, obj["f"] === f);

const p: P = { q: "is q" };
const q: Q = { p: 42 };
console.log(p.q, q.p);
const box: Box<number> = new Box(1);
const crate: Crate<string> = new Crate("c");
console.log(box.get(), box.items.length, crate.get(), crate.v);

console.log(viaSelf());
import("./swap-lib").then((m) => console.log("dynamic", new m.A().m(1), m.f(), m.one));
