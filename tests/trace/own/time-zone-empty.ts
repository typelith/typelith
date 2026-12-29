// "" is not a time zone; only a missing one is the system's.
const run = (f: () => unknown): string => { try { return String(f()); } catch (e) { return (e as Error).name; } };
console.log(run(() => new Intl.DateTimeFormat("en", { timeZone: "" }).format(0)));
console.log(run(() => new Date(0).toLocaleString("en", { timeZone: "" })));
console.log(run(() => new Intl.DateTimeFormat("en", { timeZone: undefined }).resolvedOptions().timeZone.length > 0));
console.log(run(() => new Intl.DateTimeFormat("en", { timeZone: "+01:00", hour: "numeric", hourCycle: "h23" }).format(0)));
console.log(run(() => new Temporal.ZonedDateTime(0n, "")), run(() => Temporal.Now.zonedDateTimeISO("")), run(() => Temporal.Now.timeZoneId().length > 0));
