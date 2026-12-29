// @tz: Asia/Kolkata
// local time: half-hour offset (+05:30), historical offsets (+05:21:10, +06:30 in 1942–1945), Intl's GMT+5:30
const show = (d: Date): string => `${d.getTime()} ${d.toString()} | ${d.getHours()}:${d.getMinutes()}:${d.getSeconds()} off${d.getTimezoneOffset()}`;
const local: number[][] = [[2021, 0, 1, 0, 0], [1943, 0, 1, 0, 0], [1900, 0, 1, 0, 0], [1970, 0, 1, 5, 30]];
for (const p of local) console.log(show(new Date(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!)));
for (const t of [0, -1, Date.UTC(2021, 5, 1, 18, 30)]) console.log(show(new Date(t)));
for (const loc of ["en-US", "zh-CN"]) {
  console.log(loc, new Intl.DateTimeFormat(loc, { timeStyle: "full" }).format(0), "|", new Intl.DateTimeFormat(loc, { timeStyle: "long" }).format(0), "|", new Date(0).toLocaleString(loc));
}
