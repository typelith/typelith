// Imported from Wasmnizer-ts tests/samples/loop_do_while.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function loopBodyEmpty() {
    const o = 9;
    const c = 10;
    // eslint-disable-next-line no-empty
    do {} while (c > 100);
    return c;
}

function basicDoLoop() {
    let c = 10;

    do {
        c++;
    } while (c < 100);
    return c;
}

function prefixPlusPlus(): number {
    let o = 9;
    let c = 10;
    do {
        c++;
    } while (++o < 20);
    return c;
}

function suffixPlusPlus(): number {
    let o = 9;
    let c = 10;
    do {
        c++;
    } while (o++ < 20);
    return c;
}

function numberAsCondition(): number {
    let o = 9;
    let c = 10;

    do {
        c--;
    } while (c);

    return c;
}

function doWhileWithContinue() {
    const expect = [1, 3, 5, 3, 4, 5, 6, 7, 1, 3, 1, 3, 5, 6, 7, 9];
    const res: number[] = [];

    let i = 0;
    do {
        i++;
        if (i % 2 === 0) continue;
        res.push(i);
    } while (i < 5);

    i = 0;
    do {
        i++;
        if (i < 3) continue;
        if (i > 7) continue;
        res.push(i);
    } while (i < 10);

    i = 0;
    do {
        i++;
        if (i === 5) break;
        if (i % 2 === 0) continue;
        res.push(i);
    } while (i < 10);

    i = 0;
    do {
        i++;
        if (i % 2 === 0 && i % 3 !== 0) continue;
        res.push(i);
    } while (i < 10);

    if (res.length !== expect.length) {
        return false;
    }

    for (let i = 0; i < expect.length; i++) {
        if (res[i] !== expect[i]) {
            return false;
        }
    }

    return true;
}

// ---- harness ----
console.log("loopBodyEmpty:", loopBodyEmpty());
console.log("basicDoLoop:", basicDoLoop());
console.log("prefixPlusPlus:", prefixPlusPlus());
console.log("suffixPlusPlus:", suffixPlusPlus());
console.log("numberAsCondition:", numberAsCondition());
console.log("doWhileWithContinue:", doWhileWithContinue());
