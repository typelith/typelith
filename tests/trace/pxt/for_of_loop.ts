// Imported from https://github.com/microsoft/pxt
// tests/runtime-trace-tests/cases/for_of_loop.ts @ 7a6ed7ae5b6132fa3af133686f65c7c096de26e1.
// Copyright (c) Microsoft Corporation. MIT licence, see ./LICENSE and
// tests/trace/third_party/NOTICE.md.
// Code unchanged; only this header (and a final newline) added.

const word = "def";

for (const letter of word) {
    console.log(letter);
}
for (const letter of "abc") {
    console.log(letter);
}

const strList = ["Hi", "bye"];
for (const text of strList) {
    console.log(text)
}

for (const num of [1, 2, 3]) {
    console.log(num)
}

for (let animal of ["alligator", "hippopotamus", "lionfish", "coelacanth"]) {
    console.log(animal)
}

