// Imported from Wasmnizer-ts tests/samples/call_expression_function_hoisting.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function funcHosting() {
    const a = foo();
    return a;
}

function foo(a = 10, b = 1, c = 99) {
    return a + b + c;
}

// ---- harness ----
console.log("funcHosting:", funcHosting());
