// @tz: Australia/Sydney
// local time: southern hemisphere DST (forward on the first Sunday of October, back on the first Sunday of April)
const show = (d: Date): string => `${d.getTime()} ${d.toString()} | ${d.getDate()} ${d.getHours()}:${d.getMinutes()} off${d.getTimezoneOffset()}`;
const local: number[][] = [[2021, 9, 3, 1, 59], [2021, 9, 3, 2, 0], [2021, 9, 3, 2, 30], [2021, 9, 3, 3, 0], [2021, 3, 4, 1, 59], [2021, 3, 4, 2, 0], [2021, 3, 4, 2, 30],
  [2021, 3, 4, 3, 0], [2021, 0, 1, 0, 0], [2021, 6, 1, 0, 0]];
for (const p of local) console.log(show(new Date(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!)));
for (const loc of ["en-US", "zh-CN"]) for (const t of [Date.UTC(2021, 0, 15), Date.UTC(2021, 6, 15)]) {
  console.log(loc, new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeStyle: "full" }).format(t), "|", new Intl.DateTimeFormat(loc, { timeStyle: "long" }).format(t));
}
