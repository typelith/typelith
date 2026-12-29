// Imported from Wasmnizer-ts tests/samples/infc_field_assign.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

interface I {
    x: number;
    z: string;
}

interface I2 {
    y: boolean;
    x: number;
    z: string;
}

interface I3 {
    x: number;
    y: boolean;
}

function fieldAssignToOther() {
    const i1: I2 = { x: 1, y: true, z: 'str' };
    const i: I = i1;
    const b = i.x;
    return b;
}

function otherAssignToField() {
    const i: I3 = { y: true, x: 10 };
    const b = 20;
    i.x = b;
    return i.x;
}

// ---- harness ----
console.log("fieldAssignToOther:", fieldAssignToOther());
console.log("otherAssignToField:", otherAssignToField());
