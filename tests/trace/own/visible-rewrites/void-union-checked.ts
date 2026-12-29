// @deviation: #1 — What a void function returned is checked where a union with void is narrowed or asked for; Node checks nothing.
const say = (...a: unknown[]) => console.log(...a);
const attempt = (name: string, run: () => void): void => { try { run(); } catch (e) { say(name, (e as Error).name); } };
function relay(cb: () => void): void { return cb(); }
attempt("narrowed", () => { const u: number | void = relay(() => "text"); say(u === undefined ? 0 : u * 2); });
const union: (v: number | void) => void = v => { say("union", v); };
attempt("union parameter", () => { union(relay(() => 7)); union(relay(() => "text")); });
const plain: (v: void) => void = union;
attempt("union as plain", () => { plain(relay(() => 7)); plain(relay(() => "text")); });
