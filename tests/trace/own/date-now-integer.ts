// Date.now() and new Date() must return integer milliseconds (ECMA-262 §21.4.3.1, §21.4.2.1).
const isoRe = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

let allNowInt = true;
let allNowTrunc = true;
let allNowNoDot = true;
let allNowJsonNoDot = true;
let allDateInt = true;
let allDateTrunc = true;
let allUtcMsValid = true;
let allLocalMsValid = true;
let allIsoValid = true;
let sink = 0;

for (let i = 0; i < 200; i++) {
  // Small busy work so samples land across sub-millisecond offsets.
  for (let j = 0; j < 200; j++) sink = (sink + i + j) | 0;

  const t = Date.now();
  if (!Number.isInteger(t)) allNowInt = false;
  if (t !== Math.trunc(t)) allNowTrunc = false;
  if (String(t).includes(".")) allNowNoDot = false;
  if (JSON.stringify({ ts: t }).includes(".")) allNowJsonNoDot = false;

  const d = new Date();
  const dt = d.getTime();
  if (!Number.isInteger(dt)) allDateInt = false;
  if (dt !== Math.trunc(dt)) allDateTrunc = false;

  const utcMs = d.getUTCMilliseconds();
  if (!Number.isInteger(utcMs) || utcMs < 0 || utcMs > 999) allUtcMsValid = false;

  const localMs = d.getMilliseconds();
  if (!Number.isInteger(localMs) || localMs < 0 || localMs > 999) allLocalMsValid = false;

  const iso = d.toISOString();
  if (!isoRe.test(iso)) allIsoValid = false;
}

const t0 = Date.now();
const d0 = new Date();
const json = d0.toJSON();

console.log(
  allNowInt,
  allNowTrunc,
  allNowNoDot,
  allNowJsonNoDot,
  allDateInt,
  allDateTrunc,
  allUtcMsValid,
  allLocalMsValid,
  allIsoValid,
);
console.log(
  t0 > 1.5e12,
  Math.abs(d0.getTime() - t0) < 5000,
  json !== null && isoRe.test(json),
  sink !== -1,
);
