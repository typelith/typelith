// A parameter of plain type `void` takes whatever arrives, as in Node; one that is a union with void is still checked.
type Cb = () => void;
const say = (...a: unknown[]) => console.log(...a);
const attempt = (name: string, run: () => void): void => { try { run(); } catch (e) { say(name, (e as Error).name); } };
function relay(cb: Cb): void { return cb(); }
const seven: Cb = () => 7;
function show(v: void): void { say("show", v); }
const viaVar: (v: void) => void = show;
const items: ((v: void) => void)[] = [show, v => { say("item", v); }];
class Box { set(v: void): void { say("method", v); } static make(v: void): void { say("static", v); } }
class Sub extends Box { override set(v: void): void { super.set(v); } }
function rest(...vs: void[]): void { say("rest", vs.length, vs[0]); }
function opt(v?: void): void { say("optional", v); }
function gen<T>(v: T, f: (v: T) => void): void { f(v); }
attempt("direct", () => { show(relay(seven)); });
attempt("variable", () => { viaVar(relay(seven)); });
attempt("array", () => { for (const f of items) f(relay(seven)); });
attempt("method", () => { new Box().set(relay(seven)); });
attempt("override", () => { const b: Box = new Sub(); b.set(relay(seven)); });
attempt("static", () => { Box.make(relay(seven)); });
attempt("rest", () => { rest(relay(seven)); });
attempt("optional", () => { opt(relay(seven)); opt(); });
attempt("generic", () => { gen(relay(seven), show); gen<void>(relay(seven), viaVar); });
attempt("then", () => { void Promise.resolve(relay(seven)).then(show); });
async function later(cb: Cb): Promise<void> { return cb(); }
later(seven).then(show).catch((e: unknown) => { say("later", (e as Error).name); });
later(seven).then((v: void) => { say("inline", v); }).catch((e: unknown) => { say("inline", (e as Error).name); });
