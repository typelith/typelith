// The program runs out of work while a top-level await is pending: exit code 13.
setTimeout(() => console.log("timer"), 1);
console.log("before");
await new Promise<void>(() => {});
console.log("after");
