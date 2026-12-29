// Imported from Wasmnizer-ts tests/samples/infc_assign_infc.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

interface I {
    x: number;
    y: boolean;
}

interface I2 {
    y: boolean;
    x: number;
    z: string;
}

function infcAndInfc() {
    const i: I2 = { y: true, x: 10, z: 'str' };
    const f: I = i;
    return f.x;
}

// ---- harness ----
console.log("infcAndInfc:", infcAndInfc());
