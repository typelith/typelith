// @tz: Asia/Shanghai
// local time: China's DST of 1986–1991, offsets before 1949, local components, time zone names in toString (China Standard / Daylight Time), Intl's local time zone
const show = (d: Date): string =>
  `${d.getTime()} ${d.toString()} | ${d.getFullYear()}-${d.getMonth()}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}:${d.getSeconds()} wd${d.getDay()} off${d.getTimezoneOffset()}`;
const local: number[][] = [
  [1986, 4, 4, 1, 59], [1986, 4, 4, 2, 0], [1986, 4, 4, 2, 30], [1986, 8, 14, 1, 30], [1988, 3, 17, 2, 30], [1988, 8, 11, 0, 30], [1991, 8, 15, 1, 30],
  [1940, 5, 3, 0, 0], [1900, 0, 1, 0, 0], [1970, 0, 1, 8, 0], [2000, 0, 1, 0, 0], [2024, 1, 29, 23, 59], [1, 0, 1, 0, 0], [2050, 6, 1, 12, 0],
];
for (const p of local) console.log(show(new Date(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!)));
for (const t of [0, -1e12, 1e12, Date.UTC(1988, 6, 1), Date.UTC(1991, 8, 14, 17), Date.UTC(1991, 8, 14, 18)]) console.log(show(new Date(t)));
for (const s of ["2020-06-01", "2020-06-01T00:00", "2020-06-01 08:00", "Jun 1 2020", "1988-07-01T12:00", "Mon Jun 01 2020 08:00:00 GMT+0800 (China Standard Time)"]) {
  console.log(s, Date.parse(s));
}
const d = new Date(1988, 3, 16, 12);
console.log(d.setDate(17), d.toString(), d.setHours(2, 30), d.toString(), d.setMonth(8, 11), d.setHours(1, 30), d.toString());
for (const t of [Date.UTC(2021, 0, 15, 4), Date.UTC(1988, 6, 15, 4)]) {
  for (const loc of ["en-US", "zh-CN"]) {
    console.log(loc, new Intl.DateTimeFormat(loc, { dateStyle: "full", timeStyle: "full" }).format(t), "|", new Intl.DateTimeFormat(loc, { timeStyle: "long" }).format(t), "|",
      new Date(t).toLocaleString(loc), "|", new Date(t).toLocaleDateString(loc, { weekday: "long" }), "|", new Date(t).toLocaleTimeString(loc, { hour12: true }));
  }
}
console.log(new Intl.DateTimeFormat().resolvedOptions().timeZone, new Intl.DateTimeFormat("zh-CN", { timeZone: "UTC", timeStyle: "full" }).format(0));
