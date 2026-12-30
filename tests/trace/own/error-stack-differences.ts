// @deviation: #51 — `stack` cannot be deleted
const e = new Error("kept");
try {
  delete e.stack;
  console.log("deleted");
} catch (error) {
  console.log(error instanceof TypeError, e.stack!.split("\n")[0]);
}
