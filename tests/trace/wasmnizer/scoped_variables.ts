// Imported from Wasmnizer-ts tests/samples/scoped_variables.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

/* eslint-disable @typescript-eslint/no-empty-function */
function nestedScopes() {
    let x = 1;
    {
        let x = 3;
        do {
            let x = 5;
            return x;
        } while (true);
    }
}

// ---- harness ----
console.log("nestedScopes:", nestedScopes());
