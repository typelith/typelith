// Imported from Wasmnizer-ts tests/samples/if_statement_case1.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Not called (need arguments): returnInIf
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function ifElse() {
    const a = 10;
    const b = 5;
    const c = 1;
    let d = 1;
    if (a > 1) {
        d = 10;
    } else {
        d = 100;
    }
    return a + b + c + d;
}
// 26

function nestedIf() {
    let a = 10;
    const b = 5;
    const c = 1;
    let d = 1;
    if (a > 1) {
        d = 10;
        if (b > 2) {
            a = d + 10;
        }
    } else {
        d = 100;
    }
    return a + b + c + d;
}
// 36

function noElseBranch() {
    const a = 10;
    const b = 5;
    const c = 1;
    const d = 1;
    // eslint-disable-next-line no-empty
    if (a > 1) {
    }
    return a + b + c + d;
}
// 17

class A {
    //
}

function returnInIf(x: number) {
    const res: A | null = null;
    if (!res) {
        if (x) {
            return x;
        }
    }
    return -1;
}

function stringAsCond() {
    let b = '';
    if (!b) {
        console.log('b');
    }
    b = 'b';
    if (b) {
        console.log(b);
    }
}

function noBlockInIfStmt(params?: string) {
    if (params) 
        return console.log('params is not undefined');
    else
        console.log('else when not undefined');
    if (!params) 
        return console.log('params is undefined');
    else
        return console.log('else when undefined');
}

function paramNotUndefined() {
    noBlockInIfStmt('a');
}

function paramUndefined() {
    noBlockInIfStmt();
}

// ---- harness ----
console.log("ifElse:", ifElse());
console.log("nestedIf:", nestedIf());
console.log("noElseBranch:", noElseBranch());
stringAsCond();
paramNotUndefined();
paramUndefined();
