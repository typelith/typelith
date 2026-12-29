// Object.assign and optional members: an absent member leaves the target alone, a member that is present with
// the value undefined sets the target's to undefined. The object representation tells the two apart (own keys per object).
interface Opts { a: number; b: string; c?: boolean; d?: number | undefined; e: string | undefined }
function show(o: Opts): string {
  return JSON.stringify(o) + " keys=" + Object.keys(o).join() + " d:" + ("d" in o) + " c:" + ("c" in o);
}
const o: Opts = { a: 1, b: "x", e: "e" };

// absent: nothing is written
const empty: Partial<Opts> = {};
Object.assign(o, empty);
console.log(show(o));

// present: written
const some: Partial<Opts> = { a: 2, c: true };
Object.assign(o, some);
console.log(show(o));

// present with the value undefined: the target's member becomes undefined (and present)
const undef: { d?: number | undefined; e?: string | undefined } = { d: undefined, e: undefined };
Object.assign(o, undef);
console.log(show(o), o.e, o.d);
const num: { d?: number | undefined } = { d: 7 };
Object.assign(o, num);
console.log(show(o));
// absent again: d stays 7
const none: { d?: number | undefined } = {};
Object.assign(o, none);
console.log(show(o));
Object.assign(o, undef);
console.log(show(o));

// the same static type, decided per object at run time
function patch(target: Opts, p: Partial<Opts>): Opts {
  return Object.assign(target, p);
}
const fresh = (): Opts => ({ a: 0, b: "", e: undefined });
console.log(show(patch(fresh(), {})));
console.log(show(patch(fresh(), { b: "only b" })));
console.log(show(patch(fresh(), { c: false, a: 5 })));
const grown: Partial<Opts> = {};
grown.b = "late";
console.log(show(patch(fresh(), grown)));
grown.d = 1;
grown.a = 2;
console.log(show(patch(fresh(), grown)));

// an optional member of the target becomes present in the order of the writes
interface Slots { p?: number; q?: number; r?: number }
const slots: Slots = {};
Object.assign(slots, { r: 3 }, { p: 1 });
console.log(JSON.stringify(slots), Object.keys(slots).join(), "q" in slots);
const more: Slots = { q: 2 };
Object.assign(slots, more);
console.log(JSON.stringify(slots), Object.keys(slots).join());
const none2: Slots = {};
Object.assign(slots, none2, none2);
console.log(JSON.stringify(slots));

// required from optional: the write happens only when the member is there
interface Size { w: number; h: number }
const size: Size = { w: 1, h: 2 };
const half: { w?: number; h?: number } = { h: 20 };
Object.assign(size, half);
console.log(size.w, size.h);

// a class's optional field is always an own property (undefined until assigned)
class Conf {
  name?: string;
  level: number = 1;
}
const conf = new Conf();
const view: { name?: string | undefined; level: number } = { name: "old", level: 0 };
Object.assign(view, conf);
console.log(JSON.stringify(view), "name" in view, view.name);
conf.name = "set";
Object.assign(view, conf);
console.log(JSON.stringify(view));
const conf2 = new Conf();
Object.assign(conf2, conf);
console.log(conf2.name, conf2.level);
Object.assign(conf2, new Conf());
console.log(conf2.name, "name" in conf2);

// optional members into a class
const upd: { name?: string; level?: number } = { level: 9 };
Object.assign(conf, upd);
console.log(conf.name, conf.level);

// a fresh target keeps absence too (as the spread does)
const few: { u?: number; v?: string; w?: boolean | undefined } = { v: "v" };
const merged = Object.assign({}, few, { z: 1 });
console.log(JSON.stringify(merged), Object.keys(merged).join(), "u" in merged, "v" in merged, "w" in merged);
few.w = undefined;
const merged2 = Object.assign({}, { z: 0 }, few);
console.log(JSON.stringify(merged2), Object.keys(merged2).join(), "u" in merged2, "w" in merged2);

// into a dictionary: only the members that are there
const dict: Record<string, number | boolean | string | undefined> = {};
Object.assign(dict, some, undef);
console.log(JSON.stringify(dict), Object.keys(dict).join());
