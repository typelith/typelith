// Imported from Wasmnizer-ts tests/samples/array_new_literal_string.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function newLiteralString() {
    let array1: string[] = ['hello', 'world'];
    return array1;
}

// ---- harness ----
console.log("newLiteralString:", newLiteralString());
