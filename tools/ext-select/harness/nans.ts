// test262 harness nans.js in the Typelith subset. Derived from tc39/test262,
// Copyright (C) 2016 the V8 project authors. All rights reserved. BSD 3-Clause licence.

const NaNs: number[] = [
  NaN,
  Number.NaN,
  NaN * 0,
  0 / 0,
  Infinity / Infinity,
  -(0 / 0),
  Math.pow(-1, 0.5),
  -Math.pow(-1, 0.5),
  Number("Not-a-Number"),
];
