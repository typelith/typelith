// A function of the standard library cannot be replaced: a call would not see it.
Date.now = () => 5;
Math["max"] = (...values: number[]) => 42;
({ now: Date.now } = { now: () => 6 });
const M = Math;
M.min = () => 0;
console.log(Date.now(), Math.max(1, 2));
