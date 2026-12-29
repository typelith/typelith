// Imported from Wasmnizer-ts tests/samples/inner_generics_function.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Xiaomi Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function test() {
    function inner_func<T>(value: T) {
        console.log("call inner function");
        return value;
    }

    let number_tmp = inner_func(2023);
    console.log(number_tmp);

    let string_tmp = inner_func("hello world");
    console.log(string_tmp);
}

// ---- harness ----
test();
