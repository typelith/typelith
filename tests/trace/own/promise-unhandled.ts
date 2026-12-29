// An unhandled rejection terminates the program after the microtask queue drains.
console.log("start");
Promise.resolve().then(() => console.log("microtask still runs"));
Promise.reject(new Error("nobody listens"));
setTimeout(() => console.log("never printed"), 10);
