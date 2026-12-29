// Two independent chains interleave one reaction per tick.
const log: string[] = [];
Promise.resolve()
  .then(() => log.push("a1"))
  .then(() => log.push("a2"))
  .then(() => log.push("a3"))
  .then(() => log.push("a4"));
Promise.resolve()
  .then(() => log.push("b1"))
  .then(() => log.push("b2"))
  .then(() => log.push("b3"))
  .then(() => log.push("b4"));
setTimeout(() => console.log(log.join(" ")), 0);
