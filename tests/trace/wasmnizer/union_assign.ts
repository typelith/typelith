// Imported from Wasmnizer-ts tests/samples/union_assign.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function unionTypeAssign(){
    const a: number|string = 100;
    let res: number|string;
    res = a; 
    return res as number;
}

// ---- harness ----
console.log("unionTypeAssign:", unionTypeAssign());
