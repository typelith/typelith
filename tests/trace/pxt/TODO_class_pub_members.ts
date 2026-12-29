// Imported from https://github.com/microsoft/pxt
// tests/runtime-trace-tests/cases/TODO_class_pub_members.ts @ 7a6ed7ae5b6132fa3af133686f65c7c096de26e1.
// Copyright (c) Microsoft Corporation. MIT licence, see ./LICENSE and
// tests/trace/third_party/NOTICE.md.
// (Upstream "TODO_" marks a known ts2py/py2ts translation gap, not a TypeScript issue.)
// Code unchanged; only this header (and a final newline) added.

class Foo {
    constructor(public n: number) {
    }

    public change(m: number) {
        this.n += m
    }
}

let rope = new Foo(2)

rope.change(0.1)

console.log(rope.n)
