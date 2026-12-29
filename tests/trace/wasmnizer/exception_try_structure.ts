// Imported from Wasmnizer-ts tests/samples/exception_try_structure.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function oneTryCatch() {
    let a = 1;
    try {
        a += 1;
    } catch {
        a += 2;
    }
    return a;
}

function oneTryFinally() {
    let a = 1;
    try {
        a += 1;
    } finally {
        a += 3;
    }
    return a;
}

function oneTryCatchFinally() {
    let a = 1;
    try {
        a += 1;
    } catch {
        a += 2;
    } finally {
        a += 3;
    }
    return a;
}

function nestedTryCatchInTry() {
    let a = 1;
    try {
        a += 1;
        try {
            a += 1;
        } catch {
            a += 2;
        }
    } catch {
        a += 2;
    }
    return a;
}

function nestedTryCatchInCatch() {
    let a = 1;
    try {
        a += 1;
    } catch {
        a += 2;
        try {
            a += 1;
        } catch {
            a += 2;
        }
    }
    return a;
}

function nestedTryFinallyInTry() {
    let a = 1;
    try {
        a += 1;
        try {
            a += 1;
        } finally {
            a += 3;
        }
    } finally {
        a += 3;
    }
    return a;
}

function nestedTryFinallyInFinally() {
    let a = 1;
    try {
        a += 1;
    } finally {
        a += 3;
        try {
            a += 1;
        } finally {
            a += 3;
        }
    }
    return a;
}

function nestedTryCatchFinallyInTry() {
    let a = 1;
    try {
        a += 1;
        try {
            a += 1;
        } catch {
            a += 2;
        } finally {
            a += 3;
        }
    } catch {
        a += 2;
    } finally {
        a += 3;
    }
    return a;
}

function nestedTryCatchFinallyInFinally() {
    let a = 1;
    try {
        a += 1;
    } catch {
        a += 2;
    } finally {
        a += 3;
        try {
            a += 1;
        } catch {
            a += 2;
        } finally {
            a += 3;
        }
    }
    return a;
}

// ---- harness ----
console.log("oneTryCatch:", oneTryCatch());
console.log("oneTryFinally:", oneTryFinally());
console.log("oneTryCatchFinally:", oneTryCatchFinally());
console.log("nestedTryCatchInTry:", nestedTryCatchInTry());
console.log("nestedTryCatchInCatch:", nestedTryCatchInCatch());
console.log("nestedTryFinallyInTry:", nestedTryFinallyInTry());
console.log("nestedTryFinallyInFinally:", nestedTryFinallyInFinally());
console.log("nestedTryCatchFinallyInTry:", nestedTryCatchFinallyInTry());
console.log("nestedTryCatchFinallyInFinally:", nestedTryCatchFinallyInFinally());
