// Imported from Wasmnizer-ts tests/samples/array_contain_closure.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 1 non-null assertion(s) `!`.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function outer() {
    let i = 10;
    function inner1() {
        i++;
        return i;
    }
    function inner2() {
        i--;
        return i;
    }
    return [inner1, inner2];
}

function containClosure() {
    const arr = outer();
    const res = arr[0];
    return res!(); // 11
}

// ---- harness ----
console.log("containClosure:", containClosure());
