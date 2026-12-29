function trace(f: () => unknown): void {
  try { console.log(String(f())); } catch (e) { console.log((e as Error).name); }
}
trace(() => Temporal.PlainDate.from({ year: Infinity }));
trace(() => Temporal.PlainDateTime.from({ hour: Infinity }));
trace(() => Temporal.PlainMonthDay.from({ month: -Infinity }));
trace(() => Temporal.Duration.from({ seconds: Infinity }));
trace(() => Temporal.PlainDate.from({ year: 2024 }));
const args = [-1];
trace(() => new Temporal.PlainTime(...args));
trace(() => new Temporal.PlainDateTime(1970, 1, 1, ...args));
let calls = 0;
const field: string = "days";
const obj = { valueOf() { calls++; return Infinity; } };
trace(() => Temporal.Duration.from({ [field]: obj }));
console.log(calls);
