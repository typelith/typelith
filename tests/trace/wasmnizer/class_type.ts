// Imported from Wasmnizer-ts tests/samples/class_type.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

class A17 {
    test() {
        return 1;
    }
}

function uniqueType() {
    const a = new A17();
    {
        class A17 {
            //
        }
        const b = a.test();
        if (b > 0) {
            return b;
        }
    }
    return -1;
}

// ---- harness ----
console.log("uniqueType:", uniqueType());
