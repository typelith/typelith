// Imported from Wasmnizer-ts tests/samples/boolean_not.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function notNumber(): boolean {
    const j1 = 123;
    const i4 = !j1;
    return i4;
}

function notBoolean(): boolean {
    const j2 = false;
    const i5 = !j2;
    return i5;
}

function notWithLogicOperator(): number {
    let i = 10,
        j = 10;
    let k = !(!i && !j);
    return 0;
}

// ---- harness ----
console.log("notNumber:", notNumber());
console.log("notBoolean:", notBoolean());
console.log("notWithLogicOperator:", notWithLogicOperator());
