// Imported from Wasmnizer-ts tests/samples/array_pop.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 2 non-null assertion(s) `!`.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function array_pop_number() {
    let array1: number[] = [1, 2, 4];
    let x = array1.pop();
    return array1.length;  // 2
}

function array_pop_boolean() {
    let array1: boolean[] = [true, false, false];
    let b = array1.pop();
    return array1.length; // 2
}

function array_pop_string() {
    let array1: string[] = ['hello', 'world'];
    let s = array1.pop();
    return array1.length; // 1
}

class A {
    x: string = 'xxx'
}

class B extends A {
    y: number = 1
}

function array_pop_class() {
    let array1: A[] = [new A(), new A()];
    let o = array1.pop();
    return array1.length; // 1
}

interface I {
    x: string
}

function array_pop_interface() {
    let array1: I[] = [{ x: '' }, { x: '' }];
    let i = array1.pop();
    return array1.length; // 1
}

function array_pop_number_array() {
    let array: Array<Array<number>> = [[1, 2, 3], [4, 3, 5], [2, 5, 2], [44, 2]];
    let a = array.pop();
    return array.length + a!.length; // 5 (3 + 2)
}

function array_pop_string_array() {
    let array: Array<Array<string>> = [['h', 'sl'], ['world'], ['123']];
    console.log(array.pop()![0]);
    return array.length; // 2
}

// ---- harness ----
console.log("array_pop_number:", array_pop_number());
console.log("array_pop_boolean:", array_pop_boolean());
console.log("array_pop_string:", array_pop_string());
console.log("array_pop_class:", array_pop_class());
console.log("array_pop_interface:", array_pop_interface());
console.log("array_pop_number_array:", array_pop_number_array());
console.log("array_pop_string_array:", array_pop_string_array());
