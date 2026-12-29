// Repeated dynamic argument lists must be copied afresh, including rest args.
const show = (...args: unknown[]): string => args.map(x => String(x)).join("|");
for (const text of ["ab", "cdef", "x"]) {
  console.log(text.replace(/(.)/g, show));
}
for (const text of ["12", "345"]) {
  console.log(text.replace(/(\d)/g, (match: string, capture: unknown, at: unknown) => `${at}:${capture}:${match}`));
}

// A successful generic read must not supply a later out-of-bounds result.
const arrays: unknown[][] = [[7], [true]];
for (const values of arrays) {
  for (const at of [0, 1, 0, -1, NaN]) console.log(values[at]);
}
