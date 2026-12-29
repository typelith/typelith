// Imported from Wasmnizer-ts tests/samples/closure_set_ctx_value.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Not called (need arguments): setCtxValue
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function setCtxValue(m: number) {
    function test2(x: number) {
        let y = 10 + m;
        const func = function () {
            const z = x + y++;
            return z;
        };
        x++;
        return func;
    }
    const x = test2(10);
    const y = x();
    return y;
}

// ---- harness ----
console.log(setCtxValue(5));
