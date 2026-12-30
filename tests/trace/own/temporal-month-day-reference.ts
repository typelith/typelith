// The date behind a PlainMonthDay lies in the reference year of its calendar, whatever year it comes from, so equal days of a
// year are equal.
const text = (make: () => unknown): string => {
  try {
    return String(make()).replace(/\[.*/, "");
  } catch (e) {
    return (e as Error).name;
  }
};
for (const calendar of ["gregory", "buddhist", "japanese", "roc", "coptic", "ethiopic", "hebrew", "indian", "islamic-civil", "persian", "chinese", "dangi"]) {
  const of = (date: string): Temporal.PlainMonthDay => Temporal.PlainDate.from(date).withCalendar(calendar).toPlainMonthDay();
  const out: string[] = [];
  for (const date of ["2024-03-10", "2024-02-29", "2023-12-31", "1900-01-31", "2020-05-23"]) out.push(text(() => of(date)));
  const m = of("2024-03-10");
  out.push(text(() => m.with({ day: 5 })), text(() => m.with({ month: 5 })), text(() => m.with({ monthCode: "M05" })), text(() => m.with({ year: 2000, day: 30 })),
    text(() => m.toPlainDate({ year: 2001 })),
    text(() => Temporal.PlainMonthDay.from({ calendar, monthCode: "M02", day: 31 })),
    text(() => Temporal.PlainMonthDay.from({ calendar, monthCode: "M02", day: 40 }, { overflow: "reject" })),
    text(() => Temporal.PlainMonthDay.from({ calendar, month: 2, day: 3 })));
  console.log(calendar, out.join(" "));
}
const a = Temporal.PlainDate.from("2024-03-10[u-ca=gregory]").toPlainMonthDay();
const b = Temporal.PlainDate.from("2023-03-10[u-ca=gregory]").toPlainMonthDay();
console.log(a.equals(b), a.toString(), Temporal.PlainMonthDay.from("2020-02-29[u-ca=gregory]").toString(), Temporal.PlainMonthDay.from(a).equals(a));
console.log(Temporal.PlainDate.from("2024-02-29").toPlainMonthDay().toString({ calendarName: "always" }));
