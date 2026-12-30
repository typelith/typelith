// The entry module throws, and then one of its jobs: the error of the job is reported, and the jobs behind it do not run.
queueMicrotask(() => {
  console.log("first job");
  throw new Error("job");
});
queueMicrotask(() => console.log("second job"));
console.log("sync");
throw new Error("entry");
