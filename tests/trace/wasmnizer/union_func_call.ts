// Imported from Wasmnizer-ts tests/samples/union_func_call.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function testFunc(a: boolean) {
    if (a) {
        return 10;
    }
    return 11;
}

function unionFuncCall() {
    let fn: undefined | ((a: boolean)=> number) = testFunc;
    const a = fn(true);
    console.log(a);
}

// ---- harness ----
unionFuncCall();
