// Imported from Wasmnizer-ts tests/samples/assign_different_type.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 1 non-null assertion(s) `!`.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

class A{
    x: string[];
    constructor(){
        this.x = [];
    }
}

function assignStringArray() {
    const a = new A();
    a.x.push('hello');
    console.log(a.x[0]);
}

interface I {
    instance: number;
}

type cbType = (v: I) => number;

class B {
    x: Array<cbType>;
    constructor() {
        this.x = [];
    }
}

function elemFunc(a: I) {
    return a.instance;
}

function assignClosureArray() {
    const a = new B();
    const i: I = {
        instance: 100,
    };
    a.x.push(elemFunc);
    console.log(a.x[0]!(i));
}

// ---- harness ----
assignStringArray();
assignClosureArray();
