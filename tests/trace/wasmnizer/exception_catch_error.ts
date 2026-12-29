// Imported from Wasmnizer-ts tests/samples/exception_catch_error.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function throwNewError() {
    throw new Error('A new error');
}

function noThrow() {
    let a = 1;
    try {
        throw 'hh';
        a += 10;
    } finally {
        a += 100;
        console.log('execute in finally');
        throw 'iii'
        return a;
    }
    return a;
}

function throwErrorInTry() {
    let a = 1;
    try {
        a += 1;
        throw new Error('throw error in try');
    } catch (e) {
        a += 2;
    } finally {
        a += 3;
    }
    return a;
}

function throwErrorInFunc() {
    let a = 1;
    try {
        a += 1;
        throwNewError();
    } catch (e) {
        a += 2;
    } finally {
        a += 3;
    }
    return a;
}

function throwErrorInCatch() {
    let a = 1;
    try {
        a += 1;
    } catch (e) {
        a += 2;
        throw new Error('throw error in catch');
    } finally {
        a += 3;
    }
    return a;
}

function throwErrorInFinally() {
    let a = 1;
    try {
        a += 1;
    } catch (e) {
        a += 2;
    } finally {
        a += 3;
        throw new Error('throw error in finally');
    }
    return a;
}

function throwErrorInTryAndCatch() {
    let a = 1;
    try {
        a += 1;
        throw new Error('throw error in try');
    } catch (e) {
        a += 2;
        throw new Error('throw error in catch');
    } finally {
        a += 3;
    }
    return a;
}

function throwErrorInTryAndFinally() {
    let a = 1;
    try {
        a += 1;
        throw new Error('throw error in try');
    } catch (e) {
        a += 2;
    } finally {
        a += 3;
        throw new Error('throw error in finally');
    }
    return a;
}

function throwErrorInTryAndCatchAndFinally() {
    let a = 1;
    try {
        a += 1;
        throw new Error('throw error in try');
    } catch (e) {
        a += 2;
        throw new Error('throw error in catch');
    } finally {
        a += 3;
        throw new Error('throw error in finally');
    }
    return a;
}

function nestedThrowError() {
    let a = 1;
    try {
        a += 1;
        try {
            a += 1;
            throw new Error('throw error in try');
        } catch (e) {
            a += 2;
            throw new Error('throw error in catch');
        } finally {
            a += 3;
            throw new Error('throw error in finally');
        }
    } catch (e) {
        a += 2;
    } finally {
        a += 3;
    }
    return a;
}

// ---- harness ----
try { console.log("noThrow:", noThrow()); } catch (e) { console.log("noThrow: threw"); }
console.log("throwErrorInTry:", throwErrorInTry());
console.log("throwErrorInFunc:", throwErrorInFunc());
console.log("throwErrorInCatch:", throwErrorInCatch());
try { console.log("throwErrorInFinally:", throwErrorInFinally()); } catch (e) { console.log("throwErrorInFinally: threw"); }
try { console.log("throwErrorInTryAndCatch:", throwErrorInTryAndCatch()); } catch (e) { console.log("throwErrorInTryAndCatch: threw"); }
try { console.log("throwErrorInTryAndFinally:", throwErrorInTryAndFinally()); } catch (e) { console.log("throwErrorInTryAndFinally: threw"); }
try { console.log("throwErrorInTryAndCatchAndFinally:", throwErrorInTryAndCatchAndFinally()); } catch (e) { console.log("throwErrorInTryAndCatchAndFinally: threw"); }
console.log("nestedThrowError:", nestedThrowError());
