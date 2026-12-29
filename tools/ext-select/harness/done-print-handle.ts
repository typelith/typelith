// Derived from tc39/test262 doneprintHandle.js, Copyright (C) 2017 Ecma International.
// BSD 3-Clause licence. Only the entry may await and report completion.
const $finished = Promise.withResolvers<void>();
export const $completion = $finished.promise;
let $called = false;

function $DONE(error?: unknown): void {
  if ($called) {
    // A promise ignores a second settlement. Make even a caught duplicate
    // visible to the exact stdout check.
    console.log("Test262:AsyncTestFailure: duplicate $DONE");
    throw new Error("duplicate $DONE");
  }
  $called = true;
  if (error === undefined || error === null || error === false || error === 0 || error === "") {
    $finished.resolve();
  } else {
    $finished.reject(error);
  }
}
