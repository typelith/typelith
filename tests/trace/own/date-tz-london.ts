// @tz: Europe/London
// local time: British summer time (forward on the last Sunday of March at 01:00 UTC, back in October), the names GMT / British Summer Time
const show = (d: Date): string => `${d.getTime()} ${d.toString()} | ${d.getHours()}:${d.getMinutes()} off${d.getTimezoneOffset()} ${d.toLocaleString("en-US", { timeZoneName: "short" })}`;
const local: number[][] = [[2021, 2, 28, 0, 59], [2021, 2, 28, 1, 0], [2021, 2, 28, 1, 30], [2021, 2, 28, 2, 0], [2021, 9, 31, 0, 59], [2021, 9, 31, 1, 0], [2021, 9, 31, 1, 30],
  [2021, 9, 31, 2, 0], [1970, 5, 1, 0, 0], [1990, 0, 1, 0, 0], [1800, 0, 1, 0, 0]];
for (const p of local) console.log(show(new Date(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!)));
for (const t of [Date.UTC(2021, 2, 28, 0, 59), Date.UTC(2021, 2, 28, 1), Date.UTC(2021, 9, 31, 0, 59), Date.UTC(2021, 9, 31, 1)]) console.log(show(new Date(t)));
for (const loc of ["en-US", "zh-CN"]) for (const t of [Date.UTC(2021, 0, 15), Date.UTC(2021, 6, 15)]) {
  console.log(loc, new Intl.DateTimeFormat(loc, { timeStyle: "full" }).format(t), "|", new Intl.DateTimeFormat(loc, { timeStyle: "long" }).format(t));
}
