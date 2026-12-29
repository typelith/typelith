// Imported from Wasmnizer-ts tests/samples/boolean_logic_operator.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function logicOr(): boolean {
    const j5 = 123,
        j6 = 456;
    const i7 = j5 > 200 || j6 > 200;
    return i7;
}

function logicAnd(): boolean {
    const j7 = 123,
        j8 = 456;
    const i8 = j7 > 200 && j8 < 200;
    return i8;
}

function conditionExpr(): number {
    const j11 = 123,
        j12 = 456;
    let i10 = j11 > j12 ? 1 : 2; // not support const type, for its union type.
    return i10;
}

// ---- harness ----
console.log("logicOr:", logicOr());
console.log("logicAnd:", logicAnd());
console.log("conditionExpr:", conditionExpr());
