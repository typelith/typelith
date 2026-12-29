// Imported from Wasmnizer-ts tests/samples/obj_method_call.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

interface I {
    f1: () => void;
    f2: () => void;
}

class A {
    f1() {
        console.log('METHOD');
    }
    f2 = () => {
        console.log('FIELD');
    };
}

function callClassTypedFunc() {
    const a = new A();
    a.f1();
    a.f2();
}

function callClassTypedClosure() {
    const a = new A();
    const f1 = a.f1;
    const f2 = a.f2;
    f1();
    f2();
}

function callInfcTypedFunc() {
    const a: I = new A();
    a.f1();
    a.f2();
}

function callInfcTypedClosure() {
    const a: I = new A();
    const f1 = a.f1;
    const f2 = a.f2;
    f1();
    f2();
}

// ---- harness ----
callClassTypedFunc();
callClassTypedClosure();
callInfcTypedFunc();
callInfcTypedClosure();
