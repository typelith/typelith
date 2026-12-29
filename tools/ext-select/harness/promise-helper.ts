// test262 harness promiseHelper.js in the Typelith subset. Derived from tc39/test262,
// Copyright (C) 2017 Ecma International. All rights reserved. BSD 3-Clause licence.

function checkSequence(arr: readonly unknown[], message?: string): boolean {
  arr.forEach((e: unknown, i: number): void => {
    if (e !== i + 1) {
      throw new Test262Error((message ?? "Steps in unexpected sequence:") + " '" + arr.join(",") + "'");
    }
  });
  return true;
}

type ExpectedSettled = { status: "fulfilled"; value: unknown } | { status: "rejected"; reason: unknown };

function checkSettledPromises(settleds: readonly PromiseSettledResult<unknown>[], expected: readonly ExpectedSettled[], message?: string): void {
  const prefix = message !== undefined ? `${message}: ` : "";
  assert.sameValue(Array.isArray(settleds), true, `${prefix}Settled values is an array`);
  assert.sameValue(settleds.length, expected.length, `${prefix}The settled values has a different length than expected`);
  settleds.forEach((settled: PromiseSettledResult<unknown>, i: number): void => {
    const exp = expected[i];
    if (exp === undefined) throw new Test262Error(`${prefix}missing expectation ${i}`);
    assert.sameValue(settled.status, exp.status, `${prefix}status for item ${i}`);
    if (settled.status === "fulfilled") {
      if (exp.status === "fulfilled") assert.sameValue(settled.value, exp.value, `${prefix}value for item ${i}`);
    } else {
      if (exp.status === "rejected") assert.sameValue(settled.reason, exp.reason, `${prefix}Reason value for item ${i}`);
    }
  });
}
