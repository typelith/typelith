// Imported from Wasmnizer-ts tests/samples/expression_condition.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function binaryAsCondition() {
    const a = 10,
        b = 20;
    if (a + b) {
        return 1;
    }
    return 0;
}

// ---- harness ----
console.log("binaryAsCondition:", binaryAsCondition());
