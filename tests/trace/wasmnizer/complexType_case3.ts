// Imported from Wasmnizer-ts tests/samples/complexType_case3.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

class cpxCase3Class1 {
    x = 10;
}

function cpxCase3Func1() {
    const a: cpxCase3Class1 = new cpxCase3Class1();
    return a.x;
}

// ---- harness ----
console.log("cpxCase3Func1:", cpxCase3Func1());
