// @deviation: R10 — Temporal.Duration.toLocaleString keeps every nanosecond (Node: "0:00:10000000").
const precise = Temporal.Duration.from({ milliseconds: 10_000_000_000, nanoseconds: 1 });
console.log(precise.toLocaleString("en", { style: "digital" }));
