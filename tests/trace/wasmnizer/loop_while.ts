// Imported from Wasmnizer-ts tests/samples/loop_while.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function basicLoop(): number {
    let c = 100;
    while (c > 90) {
        c = 10;
    }
    return c;
}

function loopBodyEmpty(): number {
    const c = 100;
    // eslint-disable-next-line no-empty
    while (c > 100) {}
    return c;
}

function loopBodySemicolon(): number {
    const c = 100;
    // eslint-disable-next-line no-empty
    while (c > 100);
    return c;
}

function complexLoop(): number {
    let c = 100;
    while (c > 0) {
        c--;
        for (let i = 0; i < 100; i++) {
            c--;
            if (c < 50) {
                break;
            }
        }
        break;
    }
    return c;
}

function whileWithContinue(): boolean {
    const expect = [3, 4, 5, 6, 7, 1, 3];
    const res: number[] = [];

    let i = 0;

    while (i < 10) {
        i++;
        if (i < 3) continue;
        if (i > 7) continue;
        res.push(i);
    }

    i = 0;

    while (i < 10) {
        i++;
        if (i % 2 === 0) continue;
        if (i === 5) break;
        res.push(i);
    }

    if (res.length !== expect.length) return false;
    for (let i = 0; i < expect.length; i++) {
        if (res[i] !== expect[i]) return false;
    }

    return true;
}

// ---- harness ----
console.log("basicLoop:", basicLoop());
console.log("loopBodyEmpty:", loopBodyEmpty());
console.log("loopBodySemicolon:", loopBodySemicolon());
console.log("complexLoop:", complexLoop());
console.log("whileWithContinue:", whileWithContinue());
