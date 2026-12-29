// Imported from Wasmnizer-ts tests/samples/array_nested_literal.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 1 non-null assertion(s) `!`.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function nestedLiteral() {
    const array1 = [
        [1, 2],
        [3, 4],
    ];
    return array1[1]![0];
}

// ---- harness ----
console.log("nestedLiteral:", nestedLiteral());
