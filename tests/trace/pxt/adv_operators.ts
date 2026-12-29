// Imported from https://github.com/microsoft/pxt
// tests/runtime-trace-tests/cases/adv_operators.ts @ 7a6ed7ae5b6132fa3af133686f65c7c096de26e1.
// Copyright (c) Microsoft Corporation. MIT licence, see ./LICENSE and
// tests/trace/third_party/NOTICE.md.
// Code unchanged; only this header (and a final newline) added.


let c = 7.0
let a = 5.1

c %= a
c **= a
c *= a
c /= a

console.log(c)
