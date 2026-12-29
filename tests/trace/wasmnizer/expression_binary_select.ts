// Imported from Wasmnizer-ts tests/samples/expression_binary_select.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function selectAmpersandTrueTrue() {
    const a = 10,
        b = 20;
    const condition = a && b;
    if (condition) {
        return condition;
    }
    return 0;
}

function selectAmpersandTrueFalse() {
    const a = 10,
        b = 20;
    const condition = a && !b;
    if (condition) {
        return 1;
    }
    return 0;
}

function selectAmpersandFalseTrue() {
    const a = 10,
        b = 20;
    const condition = !a && b;
    if (condition) {
        return 1;
    }
    return 0;
}

function selectAmpersandFalseFlase() {
    const a = 10,
        b = 20;
    const condition = !a && !b;
    if (condition) {
        return 1;
    }
    return 0;
}

function selectBarTrueTrue() {
    const a = 10,
        b = 20;
    const condition = a || b;
    if (condition) {
        return condition;
    }
    return 0;
}

function selectBarTrueFalse() {
    const a = 10,
        b = 20;
    const condition = a || !b;
    if (condition) {
        return 1;
    }
    return 0;
}

function selectBarFalseTrue() {
    const a = 10,
        b = 20;
    const condition = !a || b;
    if (condition) {
        return 1;
    }
    return 0;
}

function selectBarFalseFalse() {
    const a = 10,
        b = 20;
    const condition = !a || !b;
    if (condition) {
        return 1;
    }
    return 0;
}

// ---- harness ----
console.log("selectAmpersandTrueTrue:", selectAmpersandTrueTrue());
console.log("selectAmpersandTrueFalse:", selectAmpersandTrueFalse());
console.log("selectAmpersandFalseTrue:", selectAmpersandFalseTrue());
console.log("selectAmpersandFalseFlase:", selectAmpersandFalseFlase());
console.log("selectBarTrueTrue:", selectBarTrueTrue());
console.log("selectBarTrueFalse:", selectBarTrueFalse());
console.log("selectBarFalseTrue:", selectBarFalseTrue());
console.log("selectBarFalseFalse:", selectBarFalseFalse());
