import { __intl_optionsObject, __intl_requestedLocales, __intl_stringOption } from "./options.js";
import { NumberFormat } from "./number.js";
import { ListFormat } from "./text.js";
import { nanos, SECOND } from "../time/temporal-math.js";
import type { Duration } from "../time/temporal.js";

// Temporal.Duration.prototype.toLocaleString: Intl.DurationFormat with no option but the style. Units that are zero are left out, so a zero
// duration is "" unless the style is "digital". The digital separator is ":" in every language.
export function __durationToLocaleString(d: Duration, requested: unknown, options: unknown): string {
  const locales = __intl_requestedLocales(requested);
  const o = __intl_optionsObject(options) ? options as { style?: unknown } : {};
  const style = __intl_stringOption(o.style, ["long", "short", "narrow", "digital"], "style", "Temporal.Duration.prototype.toLocaleString", "short");
  const digital = style === "digital";
  const width = digital ? "short" : style;
  const list = new ListFormat(locales, { type: "unit", style: width });
  const units: readonly string[] = ["year", "month", "week", "day", "hour", "minute", "second", "millisecond", "microsecond", "nanosecond"];
  const values = [d.years, d.months, d.weeks, d.days, d.hours, d.minutes, d.seconds, d.milliseconds, d.microseconds, d.nanoseconds];
  const parts: string[] = [];
  for (let i = 0; i < (digital ? 4 : 10); i++) {
    const value = values[i]!;
    if (value === 0) continue;
    // only the first one carries the sign
    parts.push(new NumberFormat(locales, { style: "unit", unit: units[i], unitDisplay: width, signDisplay: parts.length === 0 ? "auto" : "never" }).format(value));
  }
  if (digital) {
    const hours = new NumberFormat(locales, { useGrouping: false });
    const two = new NumberFormat(locales, { useGrouping: false, minimumIntegerDigits: 2, maximumFractionDigits: 9 });
    const total = nanos(0, 0, Math.abs(values[6]!), Math.abs(values[7]!), Math.abs(values[8]!), Math.abs(values[9]!));
    // there is no -0: the sign of "-0:05:03" comes from another number
    const sign = d.sign < 0 && parts.length === 0 ? hours.format(-1).replace(hours.format(1), "") : "";
    parts.push(sign + hours.format(Math.abs(values[4]!)) + ":" + two.format(Math.abs(values[5]!)) + ":" +
      two.format(String(total / SECOND) + "." + String(total % SECOND).padStart(9, "0")));
  }
  return list.format(parts);
}
