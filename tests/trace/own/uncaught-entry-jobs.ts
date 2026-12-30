// The entry module throws: the jobs that it queued run before the program ends, and no timer does.
Promise.resolve().then(() => {
  console.log("job");
  queueMicrotask(() => console.log("job of the job"));
});
setTimeout(() => console.log("timer"), 0);
console.log("sync");
throw new Error("entry");
