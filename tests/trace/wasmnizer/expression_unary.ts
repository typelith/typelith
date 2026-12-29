// Imported from Wasmnizer-ts tests/samples/expression_unary.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function prefixUnaryPlusPlus() {
    let a = 1;
    ++a;
    a++;
    return a;
}

function prefixUnaryMinusMinus() {
    let a = 1;
    --a;
    a--;
    return a;
}

function prefixUnaryExclamation() {
    const a = 0;
    if (!a) {
        return 1;
    }
    return 0;
}

function prefixUnaryMinusToLiteralWithBinaryExpr() {
    let a: number;
    a = -1;
    return a;
}

function prefixUnaryMinusToLiteralWithVarStmt() {
    const a = -1;
    return a;
}

function prefixUnaryMinusToVarWithBinaryExpr() {
    const a = 1;
    let b: number;
    b = -a;
    return b;
}

function prefixUnaryMinusToVarWithVarStmt() {
    const a = 1;
    const b = -a;
    return b;
}

function prefixUnaryPlus() {
    let x = 1;
    const a = +x;
    return a;
}

// ---- harness ----
console.log("prefixUnaryPlusPlus:", prefixUnaryPlusPlus());
console.log("prefixUnaryMinusMinus:", prefixUnaryMinusMinus());
console.log("prefixUnaryExclamation:", prefixUnaryExclamation());
console.log("prefixUnaryMinusToLiteralWithBinaryExpr:", prefixUnaryMinusToLiteralWithBinaryExpr());
console.log("prefixUnaryMinusToLiteralWithVarStmt:", prefixUnaryMinusToLiteralWithVarStmt());
console.log("prefixUnaryMinusToVarWithBinaryExpr:", prefixUnaryMinusToVarWithBinaryExpr());
console.log("prefixUnaryMinusToVarWithVarStmt:", prefixUnaryMinusToVarWithVarStmt());
console.log("prefixUnaryPlus:", prefixUnaryPlus());
