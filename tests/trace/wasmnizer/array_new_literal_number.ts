// Imported from Wasmnizer-ts tests/samples/array_new_literal_number.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function newLiteralNumberWithLiteralType() {
    const array1: number[] = [1, 2, 3];
    return array1[2];
}

function newLiteralNumberWithArrayType() {
    const array1: Array<number> = [1, 2, 3];
    return array1[2];
}

function newLiteralNumberWithoutInit() {
    const array1: Array<number> = [];
    return array1;
}

// ---- harness ----
console.log("newLiteralNumberWithLiteralType:", newLiteralNumberWithLiteralType());
console.log("newLiteralNumberWithArrayType:", newLiteralNumberWithArrayType());
console.log("newLiteralNumberWithoutInit:", newLiteralNumberWithoutInit());
