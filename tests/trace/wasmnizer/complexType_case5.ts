// Imported from Wasmnizer-ts tests/samples/complexType_case5.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 3 non-null assertion(s) `!`.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

class A {
    test() {
        return 1;
    }
}

function cpxCase3Func1() {
    const arr = [new A(), new A(), new A()];
    const arr2 = [arr];
    const yyy = arr2[arr[0]!.test() - 1]![2]!.test() + 5;
    return yyy;
}

// ---- harness ----
console.log("cpxCase3Func1:", cpxCase3Func1());
