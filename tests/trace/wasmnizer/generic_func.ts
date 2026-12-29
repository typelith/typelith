// Imported from Wasmnizer-ts tests/samples/generic_func.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function genericFunc<T>(param: T): T {
    return param;
}

function genericArrayFunc<T>(param: T): T[] {
    return [param];
}

function numberFunc() {
    console.log(genericFunc(100));
}

function booleanFunc() {
    console.log(genericFunc(true));
}

function stringFunc() {
    console.log(genericFunc('hello'));
}

function stringArrayFunc() {
    console.log(genericArrayFunc('hi')[0]);
}

// ---- harness ----
numberFunc();
booleanFunc();
stringFunc();
stringArrayFunc();
