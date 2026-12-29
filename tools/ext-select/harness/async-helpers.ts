// test262 harness asyncHelpers.js in the Typelith subset. Derived from tc39/test262,
// Copyright (C) 2022 Igalia, S.L. All rights reserved. BSD 3-Clause licence.
// assert.throwsAsync(E, f, m) is rewritten by the converter to assertThrowsAsync($E, f, m).

function asyncTest(testFunc: () => Promise<unknown>): void {
  try {
    testFunc().then(
      (): void => {
        $DONE();
      },
      (error: unknown): void => {
        $DONE(error);
      },
    );
  } catch (syncError) {
    $DONE(syncError);
  }
}

function assertThrowsAsync(expected: ErrorMatcher, func: () => Promise<unknown>, message?: string): Promise<void> {
  const what = expected.name ?? "error";
  const expectation = "Expected a " + what + " to be thrown asynchronously";
  const fail = (detail: string): never => {
    throw new Test262Error(message === undefined ? detail : message + " " + detail);
  };
  let res: Promise<unknown>;
  try {
    res = func();
  } catch (thrown) {
    return Promise.reject(new Test262Error($prefixed(message) + expectation + " but the function threw synchronously"));
  }
  return res.then(
    (): void => {
      fail(expectation + " but no exception was thrown at all");
    },
    (thrown: unknown): void => {
      if (thrown === null || typeof thrown !== "object") {
        fail(expectation + " but thrown value was not an object");
      } else if (!expected.is(thrown)) {
        fail(expectation + " but got a " + $formatValue(thrown));
      } else if (expected.name !== null && thrown instanceof Error && thrown.name !== expected.name) {
        fail(expectation + " but got a " + thrown.name);
      }
    },
  );
}
