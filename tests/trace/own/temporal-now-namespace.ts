// Temporal.Now is a plain namespace object (not a constructor); aliases of Temporal keep working.
function t(label: string, f: () => unknown): void {
  try { console.log(label + ":", String(f())); } catch (e) { console.log(label + ":", (e as Error).name); }
}
t("typeof Temporal", () => typeof Temporal);
t("typeof Temporal.Now", () => typeof Temporal.Now);
t("Now toString", () => String(Temporal.Now));
t("Temporal toString", () => String(Temporal));
t("Now instant typeof", () => typeof Temporal.Now.instant);
t("Now instant is Instant", () => Temporal.Now.instant() instanceof Temporal.Instant);
t("Now timeZoneId string", () => typeof Temporal.Now.timeZoneId());
t("Now plainDateISO", () => Temporal.Now.plainDateISO("UTC") instanceof Temporal.PlainDate);
t("Now zonedDateTimeISO", () => Temporal.Now.zonedDateTimeISO("UTC").timeZoneId);
t("Now plainTimeISO", () => Temporal.Now.plainTimeISO("UTC") instanceof Temporal.PlainTime);
t("Now plainDateTimeISO", () => Temporal.Now.plainDateTimeISO("UTC") instanceof Temporal.PlainDateTime);
t("Now.instant receiver", () => { const f = Temporal.Now.instant; return f() instanceof Temporal.Instant; });
// aliases of Temporal
const T = Temporal;
t("alias instanceof", () => T.Instant.from("2024-01-01T00:00:00Z") instanceof T.Instant);
t("alias new PlainDate", () => new T.PlainDate(2024, 3, 15).toString());
t("alias Now", () => T.Now.plainDateISO("UTC") instanceof T.PlainDate);
t("alias typeof Now", () => typeof T.Now);
t("alias same", () => T === Temporal);
t("alias class same", () => T.PlainDate === Temporal.PlainDate);
function shadow(): string {
  const Temporal = { PlainDate: class { toString(): string { return "local"; } } };
  return new Temporal.PlainDate().toString();
}
t("shadow", shadow);
const { PlainDate, Now } = Temporal;
t("destructured PlainDate", () => new PlainDate(2024, 1, 2).toString());
t("destructured Now", () => Now.plainDateISO("UTC") instanceof PlainDate);
