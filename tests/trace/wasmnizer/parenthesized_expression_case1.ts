// Imported from Wasmnizer-ts tests/samples/parenthesized_expression_case1.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function parenthesizedTest() {
    const a = 1;
    const b = 6;
    const c = b - a;
    const d = ((a + b) * c) / b;
    return d;
}

// ---- harness ----
console.log("parenthesizedTest:", parenthesizedTest());
