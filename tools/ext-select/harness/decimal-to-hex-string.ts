// test262 harness decimalToHexString.js in the Typelith subset. Derived from tc39/test262,
// Copyright (C) 2017 André Bargull. All rights reserved. BSD 3-Clause licence.

function decimalToHexString(n: number): string {
  const hex = "0123456789ABCDEF";
  n >>>= 0;
  let s = "";
  while (n) {
    s = hex.charAt(n & 0xf) + s;
    n >>>= 4;
  }
  while (s.length < 4) s = "0" + s;
  return s;
}

function decimalToPercentHexString(n: number): string {
  const hex = "0123456789ABCDEF";
  return "%" + hex.charAt((n >> 4) & 0xf) + hex.charAt(n & 0xf);
}
