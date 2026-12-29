// Imported from Wasmnizer-ts tests/samples/class_vtable_call.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 1 `override` modifier(s).
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

class A {
    test() {
        console.log('a');
    }
}

class B extends A {
    sayHi() {
        console.log('hi');
    }
    override test() {
        console.log('b');
    }
}

function foo(n: number) {
    let a = new A();
    if (n > 10) {
        a = new B();
    }
    return a;
}

function bar() {
    let a = foo(1);
    a.test();
    a = foo(20);
    a.test();
}

// ---- harness ----
bar();
