// Imported from https://github.com/microsoft/pxt
// tests/runtime-trace-tests/cases/TODO_callback_num_args.ts @ 7a6ed7ae5b6132fa3af133686f65c7c096de26e1.
// Copyright (c) Microsoft Corporation. MIT licence, see ./LICENSE and
// tests/trace/third_party/NOTICE.md.
// (Upstream "TODO_" marks a known ts2py/py2ts translation gap, not a TypeScript issue.)
// Code unchanged; only this header (and a final newline) added.

function onEvent(callback: (a: number, b: number) => void) {
    callback(7, 9)
}
onEvent(function (b: number) {
    console.log('hi!')
})
