// Imported from Wasmnizer-ts tests/samples/string_or.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function string_or() {
    const str1: string = ''
    const newStr1: string = str1 || "hello"
    console.log(newStr1) // hello

    const str2: string = 'wasm'
    const newStr2: string = str2 || "hello"
    console.log(newStr2) // wasm
}

// ---- harness ----
string_or();
