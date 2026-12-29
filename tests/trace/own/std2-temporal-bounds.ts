// PlainDate.from constrains only upper bounds; a month/day below 1 or a non-finite field is a RangeError.
// Day arithmetic from a time duration truncates toward zero (Node 26.12.1 output is the oracle).
function show(f: () => unknown): string {
  try { return String(f()); } catch (e) { return e instanceof RangeError ? "RangeError" : "other:" + String(e); }
}
const bags: [number, number, number][] = [
  [2024, 0, 1], [2024, 1, 0], [2024, 1, -1], [2024, -1, 1], [2024, NaN, 1], [2024, 1, NaN],
  [NaN, 1, 1], [2024, 1, Infinity], [2024, Infinity, 1], [2024, 1, -Infinity], [Infinity, 1, 1],
  [2024, 13, 1], [2024, 2, 31], [2023, 2, 31], [2024, 12, 99],
];
for (const [year, month, day] of bags) console.log(year, month, day, show(() => Temporal.PlainDate.from({ year, month, day })));
const d = new Temporal.PlainDate(2024, 3, 1);
const durations: Record<string, Temporal.DurationLike> = {
  "-1ns": { nanoseconds: -1 }, "-1h": { hours: -1 }, "-24h": { hours: -24 }, "-24h-1ns": { hours: -24, nanoseconds: -1 },
  "-25h": { hours: -25 }, "-48h": { hours: -48 }, "-48h-1ns": { hours: -48, nanoseconds: -1 },
  "+1ns": { nanoseconds: 1 }, "+24h": { hours: 24 }, "+24h+1ns": { hours: 24, nanoseconds: 1 }, "+48h": { hours: 48 },
  "-1d+1ns": { days: -1, nanoseconds: 1 },
};
for (const k of Object.keys(durations)) console.log(k, show(() => d.add(durations[k]!)), show(() => d.subtract(durations[k]!)));
console.log(show(() => new Temporal.PlainDate(2024, 12, 31).add({ months: 2 })), show(() => new Temporal.PlainDate(2024, 1, 31).add({ months: 1 })));
console.log(show(() => new Temporal.PlainDate(2024, 3, 31).subtract({ months: 1 })), show(() => new Temporal.PlainDate(2024, 2, 29).add({ years: 1 })));
console.log(show(() => new Temporal.PlainDate(2024, 1, 1).subtract({ days: 1 })), show(() => new Temporal.PlainDate(2024, 12, 31).add({ days: 1 })));
console.log(show(() => new Temporal.PlainDate(2024, 1, 1).subtract({ hours: 24 })), show(() => new Temporal.PlainDate(2023, 12, 31).add({ hours: 24 })));
console.log(show(() => new Temporal.PlainDate(2024, 12, 31).subtract({ years: -1, months: -2 })), show(() => new Temporal.PlainDate(2025, 1, 31).subtract({ months: 11 })));
