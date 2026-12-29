// Thenables (objects with a then method) are adopted through an extra job.
const order: string[] = [];
const thenable = {
  then(resolve: (v: number) => void): void {
    order.push("then called");
    resolve(42);
  },
};
Promise.resolve(thenable).then((v) => order.push(`adopted ${v}`));
Promise.resolve().then(() => order.push("tick 1")).then(() => order.push("tick 2")).then(() => order.push("tick 3"));
const bad = {
  then(): void {
    throw new Error("then threw");
  },
};
Promise.resolve(bad).catch((e: unknown) => order.push(`bad: ${(e as Error).message}`));
async function viaAwait(): Promise<void> {
  const v = await { then(r: (x: string) => void): void { r("awaited thenable"); } };
  order.push(v);
}
viaAwait();
setTimeout(() => console.log(order.join("\n")), 0);
