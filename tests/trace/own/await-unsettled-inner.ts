// Only the promise of the entry module counts: a function that waits for ever does not fail the program.
async function never(): Promise<void> {
  await new Promise<void>(() => {});
  console.log("never");
}
void never();
await new Promise<void>(resolve => setTimeout(resolve, 1));
console.log("done");
