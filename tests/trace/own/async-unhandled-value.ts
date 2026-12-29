// @deviation: #48 — The uncaught report line is formatted unlike Node.
// Rejecting with a non-Error value is reported too.
async function main(): Promise<void> {
  await null;
  console.log("about to reject");
  await Promise.reject("plain string reason");
}
main();
