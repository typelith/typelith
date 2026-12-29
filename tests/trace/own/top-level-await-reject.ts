// A rejected top-level await ends the program with an uncaught error (the rest of the module does not run).
console.log("before");
await Promise.resolve(1);
setTimeout(() => console.log("timer never runs"), 10);
await Promise.reject(new TypeError("top-level failure"));
console.log("not printed");
export {};
