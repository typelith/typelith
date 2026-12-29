// The exported `let` split out of dev-dynamic-import/module.ts is rejected by the front end (TSS1043), so it is
// its own program, approved in tests/expect-reject.txt; the dynamic-import case keeps a module-local `let`.
export let counter = 0;
counter += 1;
console.log(counter);
