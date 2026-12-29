// A runtime token of a timer (Rust's u64 TimerId) stored in a Value field of std is an 8-byte scalar box (not via double), and clearTimeout /
// clearInterval unpack exactly that token back to the runtime: cancelled callbacks do not run, cancelling a fired or cancelled timer does nothing.
let fired = "";
let ticks = 0;
const a = setTimeout(() => { fired += "a"; }, 2);
const b = setTimeout(() => { fired += "b"; }, 2);
clearTimeout(b);
clearTimeout(b);
const iv = setInterval(() => {
  ticks++;
  if (ticks === 3) clearInterval(iv);
}, 1);
setTimeout(() => {
  clearTimeout(a);
  console.log(fired, ticks);
}, 40);
