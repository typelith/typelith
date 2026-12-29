// Executor semantics: a throw rejects, calls after the first resolve/reject are ignored.
new Promise<number>(() => {
  throw new Error("thrown in executor");
}).catch((e: unknown) => console.log("1:", (e as Error).message));
new Promise<number>((resolve) => {
  resolve(1);
  throw new Error("ignored");
}).then((v) => console.log("2:", v));
new Promise<number>((resolve, reject) => {
  reject(new Error("first"));
  resolve(2);
  reject(new Error("second"));
}).catch((e: unknown) => console.log("3:", (e as Error).message));
const saved: ((v: string) => void)[] = [];
const later = new Promise<string>((resolve) => {
  saved.push(resolve);
});
later.then((v) => console.log("4:", v));
console.log("before resolving later");
saved[0]!("resolved from outside");
console.log("after resolving later");
