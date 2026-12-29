// Imported from Wasmnizer-ts tests/samples/boolean_basic.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function booleanBasicTrue(): boolean {
    const i1 = true;
    return i1;
}

function booleanBasicFalse(): boolean {
    const i1 = false;
    return i1;
}

function booleanCmp() {
    const f1 = false;
    console.log(f1 !== false); // false
    console.log(f1 === false); // true
}

// ---- harness ----
console.log("booleanBasicTrue:", booleanBasicTrue());
console.log("booleanBasicFalse:", booleanBasicFalse());
booleanCmp();
