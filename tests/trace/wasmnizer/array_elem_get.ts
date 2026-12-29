// Imported from Wasmnizer-ts tests/samples/array_elem_get.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function arrayTest6() {
    const array1: number[] = [1, 2, 3];
    const a = array1[0];
    return a;
}

// ---- harness ----
console.log("arrayTest6:", arrayTest6());
