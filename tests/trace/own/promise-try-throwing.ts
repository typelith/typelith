// A throwing f is a rejection, never a synchronous throw.
const boom = new Error("boom");
let threw = false;
let p: Promise<number> | null = null;
try { p = Promise.try((): number => { throw boom; }); } catch (e) { threw = true; }
console.log("threw", threw);
if (p !== null) p.then((v) => console.log("value", v), (e) => console.log("rejected", e === boom));
Promise.try((a: number, b: number) => a + b, 2, 3).then((v) => console.log("sum", v));
console.log("is promise", Promise.try(() => 1) instanceof Promise);
console.log("after");
