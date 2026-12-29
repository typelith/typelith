// Imported from Wasmnizer-ts tests/samples/block_inner_block.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function innerBlock() {
    let a: number;
    let b = 1;
    {
        const c = 9;
        a = 2;
        b = c;
    }
    return a + b;
}

// ---- harness ----
console.log("innerBlock:", innerBlock());
