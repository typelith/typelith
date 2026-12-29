// Imported from Wasmnizer-ts tests/samples/array_new_literal_boolean.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function newLiteralBoolean() {
    let array1: boolean[] = [true, false, true];
    return array1[0];
}

// ---- harness ----
console.log("newLiteralBoolean:", newLiteralBoolean());
