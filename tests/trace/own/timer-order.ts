// Timer ordering fixed by event-loop semantics: microtasks before timers, equal delays FIFO
// (0, undefined and negative delays all mean 1 ms), timers created inside a timer run after
// it, and deadlines that compete are at least 100 ms apart.
setTimeout(() => console.log("t 400"), 400);
setTimeout(() => console.log("t 0 first"), 0);
setTimeout(() => console.log("t 200"), 200);
setTimeout(() => console.log("t 0 second"), 0);
setTimeout(() => console.log("t undefined delay"));
setTimeout(() => console.log("t negative delay"), -10);
Promise.resolve().then(() => console.log("microtask"));
console.log("sync");
setTimeout(() => {
  console.log("t 0 outer");
  Promise.resolve().then(() => console.log("microtask inside timer"));
  setTimeout(() => {
    console.log("t nested 0");
    setTimeout(() => console.log("t nested nested 0"), 0);
  }, 0);
}, 0);
