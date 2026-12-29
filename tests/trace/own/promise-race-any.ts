// Promise.race settles with the first settled input; Promise.any with the first fulfilled one.
function delay<T>(ms: number, v: T): Promise<T> {
  return new Promise<T>((resolve) => setTimeout(() => resolve(v), ms));
}
function failAfter(ms: number, msg: string): Promise<string> {
  return new Promise<string>((_, reject) => setTimeout(() => reject(new Error(msg)), ms));
}
async function main(): Promise<void> {
  console.log("race", await Promise.race([delay(300, "slow"), delay(5, "fast")]));
  console.log("race value", await Promise.race([delay(5, "timer"), "immediate"]));
  try {
    await Promise.race([delay(300, "late"), failAfter(5, "early failure")]);
  } catch (e) {
    console.log("race rejected", (e as Error).message);
  }
  console.log("any", await Promise.any([failAfter(5, "x"), delay(150, "first ok"), delay(400, "second ok")]));
  try {
    await Promise.any([failAfter(5, "a"), failAfter(1, "b")]);
  } catch (e) {
    const ae = e as AggregateError;
    console.log(ae.name, ae.message, ae.errors.length, (ae.errors[0] as Error).message, (ae.errors[1] as Error).message);
  }
  try {
    await Promise.any([]);
  } catch (e) {
    console.log("empty any:", (e as Error).message);
  }
}
main();
