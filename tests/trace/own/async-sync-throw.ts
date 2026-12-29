// A throw before the first await still rejects the promise instead of throwing to the caller.
async function early(flag: boolean): Promise<number> {
  if (flag) throw new Error("early");
  await null;
  return 1;
}
async function main(): Promise<void> {
  let p: Promise<number> | undefined;
  try {
    p = early(true);
    console.log("call returned a promise");
  } catch {
    console.log("not reached");
  }
  try {
    await p;
  } catch (e) {
    console.log("awaited rejection:", (e as Error).message);
  }
  early(true).catch((e: unknown) => console.log("catch handler:", (e as Error).message));
  console.log(await early(false));
}
main();
