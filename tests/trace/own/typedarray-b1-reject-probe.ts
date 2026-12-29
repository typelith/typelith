// Checker diagnostics remain visible on these operations.
const buffer = new ArrayBuffer(9);
const u = new Uint8Array(buffer, 1, 7);
// @ts-ignore canonical '-0' is deliberately not a normal TS numeric index.
console.log(u['-0']);
