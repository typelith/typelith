// Imported from Wasmnizer-ts tests/samples/global_generics_function.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Xiaomi Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function global_func<T>(value: T) {
  console.log("call global function");
  return value;
}

function test() {
  let number_tmp = global_func(2023);
  console.log(number_tmp);

  let string_tmp = global_func("hello world");
  console.log(string_tmp);
}

// ---- harness ----
test();
