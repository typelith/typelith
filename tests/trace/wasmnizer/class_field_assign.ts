// Imported from Wasmnizer-ts tests/samples/class_field_assign.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

class A11 {
    a: number = 10;
    constructor(a1: number) {
        this.a = a1;
        this.b = true;
    }
    b = false;
    c = 'c';
}

function withCtor() {
    let a: A11 = new A11(18);
    return a.a;
}

class A12 {
    a = 10;
    b = false;
    c = 'c';
}

function withoutCtor() {
    const a = new A12();
    return a.b;
}

const enum Count {
    ZERO,
    ONE,
    TWO,
}

class A13 {
    count: Count;
    constructor() {
        this.count = Count.ONE;
    }
}

function withEnum() {
    const a = new A13();
    return a.count;
}

// ---- harness ----
console.log("withCtor:", withCtor());
console.log("withoutCtor:", withoutCtor());
console.log("withEnum:", withEnum());
