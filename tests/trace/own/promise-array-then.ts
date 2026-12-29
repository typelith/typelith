// An array with a `then` of its own is a thenable.
const thenable = (then: unknown): unknown[] => { const a = [1, 2]; Reflect.set(a, "then", then); return a; };
const a: unknown = thenable(function (this: unknown, ok: (v: unknown) => void) { ok(this === a ? 42 : "wrong this"); });
console.log(await Promise.resolve<unknown>(a));
console.log(await a);
console.log(await Promise.resolve(1).then((): unknown => a));
console.log(await (async (): Promise<unknown> => a)());
console.log(await Promise.resolve<unknown>(thenable("not a function")) instanceof Array, (await Promise.resolve([1, 2])).length);
const both = thenable((ok: (v: unknown) => void) => { ok("first"); throw new Error("ignored"); });
console.log(await Promise.resolve<unknown>(both));
const bad = thenable(() => { throw new RangeError("bad"); });
console.log(await Promise.resolve<unknown>(bad).catch((e: unknown) => (e as Error).name));
