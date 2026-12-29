// test262 PlainDate/prototype/{add,until,since}/basic.js (Igalia 2022, 2025)
const date = Temporal.PlainDate.from("1976-11-18");
console.log(date.add({ years: 43 }).toString(), date.add({ months: 3 }).toString());
console.log(date.add({ days: 20 }).toString(), date.add(Temporal.Duration.from("P43Y")).toString());
console.log(Temporal.PlainDate.from("2019-01-31").add({ months: 1 }).toString());
const moon = new Temporal.PlainDate(1969, 7, 24);
for (const later of [new Temporal.PlainDate(1969, 10, 5), new Temporal.PlainDate(1996, 3, 3)]) {
  console.log(later.until(moon).toString(), later.since(moon).toString());
}
