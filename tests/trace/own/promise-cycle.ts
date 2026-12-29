// Resolving a promise with itself rejects with a TypeError.
const holder: ((v: unknown) => void)[] = [];
const p: Promise<unknown> = new Promise((resolve) => {
  holder.push(resolve);
});
holder[0]!(p);
p.catch((e: unknown) => {
  console.log(e instanceof TypeError, (e as Error).message);
});
const w = Promise.withResolvers<number>();
w.promise.then((v) => console.log("withResolvers", v));
w.resolve(9);
w.reject(new Error("ignored"));
