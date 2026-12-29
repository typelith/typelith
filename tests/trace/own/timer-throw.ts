// An exception escaping a timer callback is fatal; later timers do not run.
setTimeout(() => console.log("first timer"), 0);
setTimeout(() => {
  throw new Error("timer failure");
}, 150);
setTimeout(() => console.log("never"), 400);
