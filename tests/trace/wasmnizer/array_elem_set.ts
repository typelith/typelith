// Imported from Wasmnizer-ts tests/samples/array_elem_set.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function setElem() {
    const array1: number[] = [1, 2, 3];
    array1[0] = 5;
    return array1[0];
}

// ---- harness ----
console.log("setElem:", setElem());
