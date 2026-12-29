// Generator parameters and prologue locals of type void / never have no frame slot (core:all coroutine split).
function nothing(): void {}
function thrower() { throw new Error("thrown in default"); }
function* g(a = nothing(), b = 2) { yield a; yield b; }
console.log([...g()].join("|"));
function* f({ x = thrower() } = {}) { yield 1; }
try { f().next(); console.log("not reached"); } catch (e) { console.log("caught", (e as Error).message); }
async function h(v = nothing()) { await 0; return v === undefined; }
h().then((r) => console.log("async", r));
