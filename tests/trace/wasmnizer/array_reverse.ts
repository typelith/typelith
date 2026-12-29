// Imported from Wasmnizer-ts tests/samples/array_reverse.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 2 non-null assertion(s) `!`.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function array_reverse_number() {
    let array: number[] = [1, 2, 4];
    let x = array.reverse();
    return array.length;             // 3
}

function array_reverse_boolean() {
    let array: boolean[] = [true, false, false];
    let b = array.reverse();
    return array.length;             // 3
}

function array_reverse_string() {
    let array: string[] = ['hello', 'world'];
    let s = array.reverse();
    return array.length;             // 2
}

class A {
    x: string = 'xxx'
}

class B extends A {
    y: number = 1
}

function array_reverse_class() {
    let array: A[] = [new A(), new A()];
    let o = array.reverse();
    return array.length;              // 2
}

interface I {
    x: string
}

function array_reverse_interface() {
    let array: I[] = [{ x: '' }, { x: '' }];
    let i = array.reverse();
    return array.length;              // 2
}

function array_reverse_number_array() {
    let array: Array<Array<number>> = [[1, 2, 3], [4, 3, 5], [2, 5, 2], [44, 2]];
    let a = array.reverse();
    console.log(a[0]![0]);              // 44
    return array.length + a.length;    // 8 (4 + 4)
}

function array_reverse_string_array() {
    let array: Array<Array<string>> = [['h', 'sl'], ['world'], ['123']];
    console.log(array.reverse()[0]![0]); // 123
    return array.length;                // 3
}

// ---- harness ----
console.log("array_reverse_number:", array_reverse_number());
console.log("array_reverse_boolean:", array_reverse_boolean());
console.log("array_reverse_string:", array_reverse_string());
console.log("array_reverse_class:", array_reverse_class());
console.log("array_reverse_interface:", array_reverse_interface());
console.log("array_reverse_number_array:", array_reverse_number_array());
console.log("array_reverse_string_array:", array_reverse_string_array());
