// Imported from Wasmnizer-ts tests/samples/array_concat.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 1 non-null assertion(s) `!`.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function array_concat_number() {
    let array1: number[] = [1, 2];
    let length: number = array1.concat(3, 4).length;
    return length; // 4
}

function array_concat_boolean() {
    let array1: boolean[] = [true, false];
    let length: number = array1.concat(true, false).length;
    return length; // 4
}

function array_concat_string() {
    let array1: string[] = ['hello', 'world'];
    let length: number = array1.concat('hello', 'world').length;
    return length;  // 4
}

class A {
    x: string = 'xxx'
}

class B extends A {
    y: number = 1
}

function array_concat_class() {
    let array1: A[] = [new A(), new A()];
    let b : A = new B();
    let length: number = array1.concat(new A(), new A(), b).length;
    return length; // 5
}

interface I {
    x: string
}

function array_concat_interface() {
    let array1: I[] = [{ x: '' }, { x: '' }];
    let obj = new B();
    let i : I = obj;
    let length = array1.concat(i).length;
    return length; // 3
}

function array_concat_number_array() {
    let array: Array<Array<number>> = [[1, 2, 3], [4, 3, 5]];
    let length = array.concat([2, 5, 2], [44, 2]).length;
    return length;  // 4
}

function array_concat_string_array() {
    let array: Array<Array<string>> = [['hello', 'wasm'], ['world']];
    console.log(array.concat(['123'])[0]![0]); // hello
    return array.length;   // 2
}

// ---- harness ----
console.log("array_concat_number:", array_concat_number());
console.log("array_concat_boolean:", array_concat_boolean());
console.log("array_concat_string:", array_concat_string());
console.log("array_concat_class:", array_concat_class());
console.log("array_concat_interface:", array_concat_interface());
console.log("array_concat_number_array:", array_concat_number_array());
console.log("array_concat_string_array:", array_concat_string_array());
