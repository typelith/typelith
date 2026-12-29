// @tz: America/Los_Angeles
const formatter = new Intl.DateTimeFormat("en-US");
console.log(formatter.resolvedOptions().timeZone);
console.log(new Date(Date.UTC(2024, 0, 1)).getTimezoneOffset());
console.log(new Date(Date.UTC(2024, 6, 1)).getTimezoneOffset());
