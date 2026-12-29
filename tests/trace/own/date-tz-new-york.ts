// @tz: America/New_York
// local time: DST transitions (forward 2021-03-14 02:00, back 2021-11-07 02:00), historical offset (local mean time before 1883), local components and setters,
// the toString family, local forms of Date.parse, Intl's local time zone name
const show = (d: Date): string =>
  `${d.getTime()} ${d.toString()} | ${d.getFullYear()}-${d.getMonth()}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}:${d.getSeconds()}.${d.getMilliseconds()} wd${d.getDay()} off${d.getTimezoneOffset()}`;
const local: number[][] = [
  [2021, 2, 14, 1, 59], [2021, 2, 14, 2, 0], [2021, 2, 14, 2, 30], [2021, 2, 14, 3, 0], [2021, 10, 7, 0, 59], [2021, 10, 7, 1, 0], [2021, 10, 7, 1, 30],
  [2021, 10, 7, 1, 59], [2021, 10, 7, 2, 0], [2007, 2, 11, 2, 30], [2006, 3, 2, 2, 30], [1974, 0, 6, 2, 30], [1945, 7, 14, 12, 0], [2024, 1, 29, 12, 0],
  [1900, 0, 1, 0, 0], [1883, 10, 18, 12, 3], [1883, 10, 18, 11, 0], [1800, 6, 1, 0, 0], [1970, 0, 1, 0, 0], [2038, 0, 19, 3, 14], [2100, 6, 4, 12, 0],
  [-1, 6, 1, 0, 0], [12, 0, 1, 0, 0], [275760, 8, 12, 0, 0], [275760, 8, 13, 0, 0],
];
for (const p of local) console.log(show(new Date(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!)));
const utc = [Date.UTC(2021, 2, 14, 6, 59), Date.UTC(2021, 2, 14, 7), Date.UTC(2021, 10, 7, 5, 59), Date.UTC(2021, 10, 7, 6), 0, -1e12, 1e12, 4e12, -5e12, 8.64e15, -8.64e15];
for (const t of utc) console.log(show(new Date(t)));
for (const s of ["2021-03-14T02:30", "2021-11-07T01:30", "2021-03-14 02:30", "Mar 14 2021 02:30:00", "2020-06-01", "2020-06-01T00:00", "Jun 1 2020", "Jun 1 2020 EDT",
  "2020-06-01T00:00:00.000Z", "6/1/2020 12:00 PM", "Sun Nov 07 2021 01:30:00 GMT-0500 (Eastern Standard Time)"]) console.log(s, Date.parse(s));
const d = new Date(2021, 2, 13, 2, 30);
console.log(d.setDate(14), d.toString(), d.setHours(26), d.toString(), d.setMonth(10, 7), d.setHours(1), d.toString(), d.setMinutes(90), d.setSeconds(-1), d.setMilliseconds(1500));
console.log(d.setFullYear(2000), d.toString(), d.setFullYear(2001, 5), d.setMonth(-1), d.setDate(0), d.toDateString(), d.toTimeString());
const e = new Date(NaN);
console.log(e.setFullYear(2020), e.toString(), e.getTimezoneOffset(), new Date(NaN).setHours(1), new Date(NaN).getTimezoneOffset());
console.log(new Date(2020, 0, 1).toDateString(), new Date(2020, 6, 1).toTimeString(), new Date(2020, 6, 1).toLocaleString(), new Date(2020, 0, 1).toLocaleTimeString("zh-CN"));
for (const t of [Date.UTC(2021, 0, 15, 12), Date.UTC(2021, 6, 15, 12)]) {
  for (const loc of ["en-US", "zh-CN"]) {
    console.log(loc, new Intl.DateTimeFormat(loc, { timeStyle: "full" }).format(t), "|", new Intl.DateTimeFormat(loc, { timeStyle: "long" }).format(t), "|",
      new Intl.DateTimeFormat(loc, { hour: "numeric", timeZoneName: "short" }).format(t), "|", new Intl.DateTimeFormat(loc, { dateStyle: "full", timeStyle: "short" }).format(t));
  }
}
console.log(new Intl.DateTimeFormat().resolvedOptions().timeZone, new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York" }).resolvedOptions().timeZone);
