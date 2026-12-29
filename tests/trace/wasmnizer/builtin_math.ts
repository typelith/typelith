// Imported from Wasmnizer-ts tests/samples/builtin_math.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function mathSqrt() {
    const a = 9;
    const b = Math.sqrt(a);
    return b;
}

function mathMaxWithOneOperation() {
    const a = Math.max(3);
    return a;
}

function mathMaxWithMultiOperation() {
    const a = Math.max(1, 2, 4, 8, 9);
    return a;
}

function mathMinWithOneOperation() {
    const a = Math.min(2);
    return a;
}

function mathMinWithMultiOperation() {
    const a = Math.min(1, 2, 4, 8, 9);
    return a;
}

function mathPowWithZero() {
    const a = Math.pow(3, 0);
    return a;
}

function mathPowWithNegative() {
    const a = Math.pow(3, -2);
    return a;
}

function mathPowWithPositive() {
    const a = Math.pow(3, 2);
    return a;
}

function mathAbs() {
    const a = Math.abs(-3);
    return a;
}

function mathNested() {
    const a = Math.pow(3, Math.abs(-3));
    return a;
}

// ---- harness ----
console.log("mathSqrt:", mathSqrt());
console.log("mathMaxWithOneOperation:", mathMaxWithOneOperation());
console.log("mathMaxWithMultiOperation:", mathMaxWithMultiOperation());
console.log("mathMinWithOneOperation:", mathMinWithOneOperation());
console.log("mathMinWithMultiOperation:", mathMinWithMultiOperation());
console.log("mathPowWithZero:", mathPowWithZero());
console.log("mathPowWithNegative:", mathPowWithNegative());
console.log("mathPowWithPositive:", mathPowWithPositive());
console.log("mathAbs:", mathAbs());
console.log("mathNested:", mathNested());
