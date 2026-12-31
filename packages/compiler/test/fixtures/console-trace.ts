console.trace("at %s", 1, { a: 2 });
console.trace();
function inner(text: string): void { console.trace(text); }
function outer(): void { inner("in"); object.trace("object"); }
const object: { trace(text: string): void } = console;
outer();
