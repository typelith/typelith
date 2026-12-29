// @deviation: #1 — Checked conversion to object throws before entering truth on primitive input.
function truth(x: object): boolean { return !!x; }
function consult(x: unknown): void {
  try {
    console.log("accepted", truth(x as object));
  } catch (error) {
    console.log("rejected", error instanceof TypeError);
  }
}
consult(null);
consult(undefined);
consult(42);
consult(true);
consult("s");
consult(BigInt(1));
consult({ a: 1 });
consult([1]);
