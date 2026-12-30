// A difference that is rounded to weeks does not carry them into a month or a year; days and months do carry.
const days: [string, string][] = [["2021-02-01", "2021-02-27"], ["2020-01-31", "2021-01-30"], ["2021-03-31", "2021-02-01"], ["2024-02-01", "2024-02-29"]];
for (const [from, to] of days) {
  const a = Temporal.PlainDate.from(from), b = Temporal.PlainDate.from(to);
  for (const largestUnit of ["year", "month", "week"] as const) {
    const out: string[] = [];
    for (const smallestUnit of ["week", "day"] as const) {
      for (const roundingMode of ["ceil", "expand", "trunc", "halfExpand"] as const) {
        out.push(a.until(b, { largestUnit, smallestUnit, roundingMode, roundingIncrement: smallestUnit === "day" ? 3 : 1 }).toString());
      }
    }
    console.log(from, to, largestUnit, out.join(" "));
  }
}
const start = Temporal.PlainDateTime.from("2021-02-01T00:00"), end = Temporal.PlainDateTime.from("2021-02-28T12:00");
for (const smallestUnit of ["month", "week", "day", "hour"] as const) {
  console.log(smallestUnit, start.until(end, { largestUnit: "month", smallestUnit, roundingMode: "ceil" }).toString());
}
console.log(Temporal.Duration.from({ days: 27 }).round({ largestUnit: "month", smallestUnit: "week", roundingMode: "ceil", relativeTo: "2021-02-01" }).toString());
