// Imported from Wasmnizer-ts tests/samples/array_join.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function array_join_string() {
    let array: string[] = ['hello', 'wasm', 'hello', 'world'];
    let s1 = array.join('$');
    console.log(s1);        // hello$wasm$hello$world
    let s1_len = s1.length;
    console.log(s1_len);    // 22
    let s2 = array.join();
    console.log(s2);        // hello,wasm,hello,world
    let s2_len = s2.length;
    console.log(s2_len);    // 22
}

// ---- harness ----
array_join_string();
