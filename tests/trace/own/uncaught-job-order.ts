// A job that throws ends the program: neither the jobs behind it nor its own run, and a rejection is not looked at.
Promise.reject(new Error("rejected"));
queueMicrotask(() => {
  console.log("first");
  queueMicrotask(() => console.log("its own"));
  throw new RangeError("job");
});
queueMicrotask(() => console.log("second"));
