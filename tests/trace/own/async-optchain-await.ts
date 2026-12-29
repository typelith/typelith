// Awaits after ?. in an async function only run when the chain is not short-circuited.
function undefinedObject(): { arr: number[] } | undefined { return undefined; }
function some(): { arr: number[] } | undefined { return { arr: [5, 6] }; }
async function main(): Promise<void> {
  console.log(await { a: [11] }?.a[0]);
  const b = { c: [22, 33] };
  console.log(b?.c[await Promise.resolve(1)]);
  console.log(undefinedObject()?.arr[await Promise.reject(new Error("unreachable"))]);
  console.log(some()?.arr[await Promise.resolve(1)]);
  const n: number[] | null = null;
  console.log((n as number[] | null)?.[await Promise.resolve(0)] ?? "none");
}
main().then(() => console.log("done"));
