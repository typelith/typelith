setTimeout(() => {
  console.log("first timer");
  Promise.resolve().then(() => queueMicrotask(() => console.log("nested microtask")));
}, 0);
setTimeout(() => console.log("second timer"), 0);
queueMicrotask(() => console.log("first microtask"));
