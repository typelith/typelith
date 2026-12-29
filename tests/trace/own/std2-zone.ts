const shanghai = new Temporal.ZonedDateTime(0n, "Asia/Shanghai");
console.log(shanghai.toString(), shanghai.offsetNanoseconds);
const ny = new Temporal.PlainDateTime(2024, 3, 9, 12).toZonedDateTime("America/New_York");
console.log(ny.add({ days: 1 }).toString(), ny.add({ hours: 24 }).toString());
console.log(new Temporal.PlainDate(2024, 1, 1, "buddhist").year);
