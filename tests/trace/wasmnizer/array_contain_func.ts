// Imported from Wasmnizer-ts tests/samples/array_contain_func.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 1 non-null assertion(s) `!`.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

/* eslint-disable @typescript-eslint/no-empty-function */

function inner1() {
    return 10;
}
function inner2() {
    return 20;
}
function outer() {
    return [inner1, inner2];
}

function containFunc() {
    const arr = outer();
    const res = arr[1];
    return res!(); // 20
}

// ---- harness ----
console.log("containFunc:", containFunc());
