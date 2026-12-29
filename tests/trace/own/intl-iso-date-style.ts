// temporal-intl seed 0. No Temporal value or time-zone transition needed.
const fmt = new Intl.DateTimeFormat("en-US", { calendar: "iso8601", dateStyle: "long", timeZone: "UTC" });
console.log(fmt.format(Date.UTC(2024, 2, 10)));
