// Imported from Wasmnizer-ts tests/samples/func_cast_interface.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Xiaomi Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

interface MathFunction {
  (x: number, y: number): number;
}

function foo(f: MathFunction): MathFunction{
  console.log(f(1,1));
  return f;
}

let add: MathFunction = (x, y) => x + y;
console.log(add(1, 2));

function test() {
  console.log(add(1, 3));
  add = (x, y) => x * 2 + y;

  let multiple: MathFunction = (x, y) => x * y;
  console.log(multiple(2, 2));

  let f = foo(add);
  console.log(f(2,3));
}

// ---- harness ----
test();
