// Date: the constructor forms, UTC components, string forms, invalid dates, JSON, comparison and display. Local time is covered by date-tz-* with a fixed TZ
const times = [0, -1, 1, 8.64e15, -8.64e15, Date.UTC(-1, 0, 1), Date.UTC(-271821, 3, 20), Date.UTC(10000, 0, 1), Date.UTC(275760, 8, 13), Date.UTC(99, 5),
  Date.UTC(0, 0, 1), -62198755200000, -62198755200001, Date.UTC(2000, 1, 29, 23, 59, 59, 999), Date.UTC(1900, 1, 28), Date.UTC(2100, 1, 28, 12), Date.UTC(1600, 1, 29),
  Date.UTC(-400, 1, 29), Date.UTC(-401, 1, 28), Date.UTC(1969, 11, 31, 23, 59, 59), 1e12, 1577836800000, 4102444800000];
for (const t of times) {
  const d = new Date(t);
  console.log(t, d.toUTCString(), "|", d.toISOString(), "|", JSON.stringify(d));
  console.log("  ", d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCDay(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds(), d.getTime(), d.valueOf());
}

// construction from components (overflow of month, day, h/m/s, two-digit years), truncation and range of the time value
console.log(Date.UTC(2020), Date.UTC(99), Date.UTC(100), Date.UTC(2020, 1, 29, 1.9, 2.9), Date.UTC(1e20), Date.UTC(2020, 13, 35, 25, 61, 61, 1001), Date.UTC(2020, -1, 0), Date.UTC(2020, 0, 1, -1));
console.log(Date.UTC(NaN), Date.UTC(2020, NaN), Date.UTC(2020, 0, Infinity), Date.UTC(-0.5), Date.UTC(275760, 8, 13, 0, 0, 0, 1), Date.UTC(-271821, 3, 19, 23, 59, 59, 999));
console.log(new Date(1.7).getTime(), new Date(-1.7).getTime(), new Date(8.64e15 + 1).getTime(), new Date(NaN).getTime(), new Date(Infinity).getTime(), new Date(new Date(77)).getTime());
console.log(new Date(2020, 0).getTime() === new Date(2020, 0, 1, 0, 0, 0, 0).getTime(), new Date(99, 0).getFullYear(), new Date(100, 0).getFullYear(), new Date(2020, NaN).getTime());

// UTC setters: omitted components keep the old value, the new time value is returned
const d = new Date(Date.UTC(2020, 0, 31));
console.log(d.setUTCMonth(1), d.toISOString(), d.setUTCDate(0), d.setUTCFullYear(2021, 1), d.setUTCHours(25), d.toISOString());
console.log(d.setUTCMinutes(-1, 120), d.setUTCSeconds(30), d.setUTCMilliseconds(-1), d.toISOString(), d.setUTCHours(1, 2, 3, 4), d.toISOString());
console.log(d.setUTCMonth(11, 31), d.setUTCFullYear(2024, 1, 29), d.toISOString(), d.setUTCFullYear(2023), d.toISOString());
console.log(d.setTime(5), d.setTime(NaN), d.setUTCHours(1), d.setUTCDate(3), d.setUTCFullYear(2000), d.toISOString(), d.setTime(8.64e15), d.setUTCMilliseconds(1));

// invalid dates
const bad = new Date(NaN);
console.log(bad.getTime(), bad.getUTCDay(), bad.getUTCFullYear(), bad.toString(), bad.toUTCString(), bad.toDateString(), bad.toTimeString(), String(bad), `${bad}`);
console.log(JSON.stringify({ d: bad, e: new Date(0), f: [new Date(1e12)] }), bad.toJSON(), new Date(0).toJSON());
try {
  bad.toISOString();
} catch (e) {
  console.log(e instanceof RangeError);
}

// comparison, plus, display
const a = new Date(1), b = new Date(2);
console.log(a < b, a > b, a <= b, b >= a, +b, b.getTime() - a.getTime(), Object.keys(a), [a].length);
console.log(new Date(0), [new Date(0), new Date(NaN)], { at: new Date(1e12) });
console.log(typeof Date(), typeof Date.now(), Date.now() > 1.5e12, new Date().getTime() >= Date.now() - 1000);
