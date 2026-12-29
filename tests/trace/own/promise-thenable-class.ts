// Class instances with a then method are thenables (await, Promise.resolve).
class Thenable {
  constructor(private v: number) {}
  then(resolve: (v: number) => void, reject: (e: unknown) => void): void {
    console.log("then called");
    if (this.v < 0) reject(new Error("neg"));
    else resolve(this.v * 2);
  }
}
async function main(): Promise<void> {
  const x = await (new Thenable(21) as unknown);
  console.log("awaited", x);
  try {
    await (new Thenable(-1) as unknown);
  } catch (e) {
    console.log("rejected", (e as Error).message);
  }
  const p = Promise.resolve(new Thenable(5) as unknown);
  console.log("resolved", await p);
}
main();
