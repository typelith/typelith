// A handler attached in a later macrotask is too late: the rejection is already unhandled.
const p = Promise.reject(new Error("late"));
console.log("rejected");
setTimeout(() => {
  p.catch(() => console.log("too late"));
}, 0);
