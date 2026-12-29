// Imported from Wasmnizer-ts tests/samples/function_expression.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

const fe_case1_1 = function (a: number, b: number) {
    return a + b;
};

function functionExpression() {
    return fe_case1_1(7.1, 1997);
}

const arrowFunc = (a: number) => {
    return a + 1
};

function arrowFunction() {
    return arrowFunc(1);
}

const arrowFuncNoReturn = (a: number) => a + 1;
const arrowFuncNoReturn1 = (a: number) => console.log(a);

function arrowFunctionWithoutReturn() {
    arrowFuncNoReturn1(1);
    return arrowFuncNoReturn(1);
}

function foo(f: (x: number, y: number) => number): (x: number, y: number) => number {
    console.log(f(1, 1));
    console.log("foo");
    return f;
}

let add: (x: number, y: number)=>number = (x, y) => x + y;
function functionReturnClosure() {
  console.log(foo(add)(2,3));
}

// ---- harness ----
console.log("functionExpression:", functionExpression());
console.log("arrowFunction:", arrowFunction());
console.log("arrowFunctionWithoutReturn:", arrowFunctionWithoutReturn());
functionReturnClosure();
