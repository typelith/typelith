// A timer that throws ends the program: the jobs that it queued do not run.
setTimeout(() => {
  queueMicrotask(() => console.log("job"));
  console.log("timer");
  throw new TypeError("timer");
}, 1);
setTimeout(() => console.log("next timer"), 1);
