// An async main that rejects ends the program with an uncaught error.
async function inner(): Promise<void> {
  await null;
  throw new Error("async failure");
}
async function main(): Promise<void> {
  console.log("before");
  await inner();
  console.log("not printed");
}
main();
