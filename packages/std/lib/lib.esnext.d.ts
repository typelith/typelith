// Typelith standard library: the aggregate 'esnext' (adapted from TypeScript's lib.esnext.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src (bound by the frontend's naming convention).
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>
/// <reference path="./lib.es2025.d.ts" />
/// <reference path="./lib.esnext.disposable.d.ts" />

interface ArrayConstructor {
  // iterables of values or promises, async iterables, or array-likes, as Array.from takes them
  fromAsync<T>(source: AsyncIterable<T> | Iterable<T | PromiseLike<T>> | ArrayLike<T | PromiseLike<T>>): Promise<T[]>;
  fromAsync<T, U>(source: AsyncIterable<T> | Iterable<T | PromiseLike<T>> | ArrayLike<T | PromiseLike<T>>, f: (x: T, i: number) => U | PromiseLike<U>, thisArg?: unknown): Promise<U[]>;
}

interface Date {
  toTemporalInstant(): Temporal.Instant;
}

declare namespace Intl {
  interface DateTimeFormatFunction {
    (date?: Temporal.Instant | Temporal.PlainDate | Temporal.PlainTime | Temporal.PlainDateTime | Temporal.PlainYearMonth | Temporal.PlainMonthDay): string;
  }
  interface DateTimeFormat {
    formatToParts(date?: Temporal.Instant | Temporal.PlainDate | Temporal.PlainTime | Temporal.PlainDateTime | Temporal.PlainYearMonth | Temporal.PlainMonthDay): DateTimeFormatPart[];
  }
}

// Temporal (src/time/temporal.ts)
declare namespace Temporal {
  interface OverflowOptions {
    overflow?: string;
  }
  interface DifferenceOptions {
    largestUnit?: string;
    smallestUnit?: string;
    roundingMode?: string;
    roundingIncrement?: number;
  }
  interface RoundOptions {
    smallestUnit?: string;
    largestUnit?: string;
    roundingMode?: string;
    roundingIncrement?: number;
    relativeTo?: RelativeTo;
  }
  interface CalendarToStringOptions {
    calendarName?: string;
  }
  interface TimeToStringOptions {
    fractionalSecondDigits?: "auto" | number;
    smallestUnit?: string;
    roundingMode?: string;
  }
  interface DateTimeToStringOptions extends TimeToStringOptions {
    calendarName?: string;
  }
  interface InstantToStringOptions extends TimeToStringOptions {
    timeZone?: string | ZonedDateTime;
  }
  interface ZonedDateTimeToStringOptions extends DateTimeToStringOptions {
    timeZoneName?: string;
    offset?: string;
  }
  interface ZonedDateTimeOptions {
    disambiguation?: string;
    offset?: string;
    overflow?: string;
  }
  interface DurationLike {
    years?: number;
    months?: number;
    weeks?: number;
    days?: number;
    hours?: number;
    minutes?: number;
    seconds?: number;
    milliseconds?: number;
    microseconds?: number;
    nanoseconds?: number;
  }
  interface PlainDateLike {
    year?: number;
    month?: number;
    monthCode?: string;
    day?: number;
    era?: string;
    eraYear?: number;
    calendar?: string;
  }
  interface PlainTimeLike {
    hour?: number;
    minute?: number;
    second?: number;
    millisecond?: number;
    microsecond?: number;
    nanosecond?: number;
  }
  interface PlainDateTimeLike extends PlainDateLike, PlainTimeLike {}
  interface PlainYearMonthLike {
    year?: number;
    month?: number;
    monthCode?: string;
    era?: string;
    eraYear?: number;
    calendar?: string;
  }
  interface PlainMonthDayLike {
    month?: number;
    monthCode?: string;
    day?: number;
    year?: number;
    era?: string;
    eraYear?: number;
    calendar?: string;
  }
  interface ZonedDateTimeLike extends PlainDateTimeLike {
    timeZone?: string;
    offset?: string;
  }
  type RelativeTo = PlainDate | PlainDateTime | ZonedDateTime | string | ZonedDateTimeLike;

  class Duration {
    readonly years: number;
    readonly months: number;
    readonly weeks: number;
    readonly days: number;
    readonly hours: number;
    readonly minutes: number;
    readonly seconds: number;
    readonly milliseconds: number;
    readonly microseconds: number;
    readonly nanoseconds: number;
    readonly [Symbol.toStringTag]: "Temporal.Duration";
    constructor(years?: number, months?: number, weeks?: number, days?: number, hours?: number, minutes?: number, seconds?: number, milliseconds?: number, microseconds?: number, nanoseconds?: number);
    static from(value: DurationLike | string): Duration;
    static compare(a: DurationLike | string, b: DurationLike | string, options?: { relativeTo?: RelativeTo }): number;
    with(fields: DurationLike): Duration;
    add(value: DurationLike | string): Duration;
    subtract(value: DurationLike | string): Duration;
    total(options: string | { unit: string; relativeTo?: RelativeTo }): number;
    round(options: string | RoundOptions): Duration;
    get sign(): number;
    get blank(): boolean;
    negated(): Duration;
    abs(): Duration;
    toString(options?: TimeToStringOptions): string;
    toLocaleString(locales?: string | readonly string[], options?: { style?: string }): string;
    toJSON(): string;
    valueOf(): never;
  }
  class PlainDate {
    readonly calendarId: string;
    readonly [Symbol.toStringTag]: "Temporal.PlainDate";
    constructor(year: number, month: number, day: number, calendar?: string);
    static from(value: string | PlainDate | PlainDateLike, options?: OverflowOptions): PlainDate;
    static compare(a: PlainDate | PlainDateLike | string, b: PlainDate | PlainDateLike | string): number;
    get era(): string | undefined;
    get eraYear(): number | undefined;
    get year(): number;
    get month(): number;
    get monthCode(): string;
    get day(): number;
    get dayOfWeek(): number;
    get dayOfYear(): number;
    get daysInWeek(): number;
    get daysInMonth(): number;
    get monthsInYear(): number;
    get daysInYear(): number;
    get inLeapYear(): boolean;
    get yearOfWeek(): number | undefined;
    get weekOfYear(): number | undefined;
    with(fields: PlainDateLike, options?: OverflowOptions): PlainDate;
    withCalendar(id: string): PlainDate;
    add(value: DurationLike | string, options?: OverflowOptions): PlainDate;
    subtract(value: DurationLike | string, options?: OverflowOptions): PlainDate;
    until(other: PlainDate | PlainDateLike | string, options?: DifferenceOptions): Duration;
    since(other: PlainDate | PlainDateLike | string, options?: DifferenceOptions): Duration;
    equals(other: PlainDate | PlainDateLike | string): boolean;
    toPlainYearMonth(): PlainYearMonth;
    toPlainMonthDay(): PlainMonthDay;
    toZonedDateTime(item: string | { timeZone: string; plainTime?: PlainTime | PlainTimeLike | string }): ZonedDateTime;
    toPlainDateTime(time?: PlainTime | PlainTimeLike | string): PlainDateTime;
    toString(options?: CalendarToStringOptions): string;
    toLocaleString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
    toJSON(): string;
    valueOf(): never;
  }
  class PlainTime {
    readonly hour: number;
    readonly minute: number;
    readonly second: number;
    readonly millisecond: number;
    readonly microsecond: number;
    readonly nanosecond: number;
    readonly [Symbol.toStringTag]: "Temporal.PlainTime";
    constructor(hour?: number, minute?: number, second?: number, millisecond?: number, microsecond?: number, nanosecond?: number);
    static from(value: PlainTime | PlainTimeLike | string, options?: OverflowOptions): PlainTime;
    static compare(a: PlainTime | PlainTimeLike | string, b: PlainTime | PlainTimeLike | string): number;
    with(fields: PlainTimeLike, options?: OverflowOptions): PlainTime;
    until(other: PlainTime | PlainTimeLike | string, options?: DifferenceOptions): Duration;
    since(other: PlainTime | PlainTimeLike | string, options?: DifferenceOptions): Duration;
    round(options: string | RoundOptions): PlainTime;
    equals(other: PlainTime | PlainTimeLike | string): boolean;
    add(value: DurationLike | string): PlainTime;
    subtract(value: DurationLike | string): PlainTime;
    toString(options?: TimeToStringOptions): string;
    toLocaleString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
    toJSON(): string;
    valueOf(): never;
  }
  class PlainDateTime {
    readonly [Symbol.toStringTag]: "Temporal.PlainDateTime";
    constructor(year: number, month: number, day: number, hour?: number, minute?: number, second?: number, millisecond?: number, microsecond?: number, nanosecond?: number, calendar?: string);
    static from(value: string | PlainDateTime | PlainDateTimeLike, options?: OverflowOptions): PlainDateTime;
    static compare(a: PlainDateTime | PlainDateTimeLike | string, b: PlainDateTime | PlainDateTimeLike | string): number;
    with(fields: PlainDateTimeLike, options?: OverflowOptions): PlainDateTime;
    equals(other: PlainDateTime | PlainDateTimeLike | string): boolean;
    until(other: PlainDateTime | PlainDateTimeLike | string, options?: DifferenceOptions): Duration;
    since(other: PlainDateTime | PlainDateTimeLike | string, options?: DifferenceOptions): Duration;
    round(options: string | RoundOptions): PlainDateTime;
    withCalendar(id: string): PlainDateTime;
    withPlainTime(time?: PlainTime | PlainTimeLike | string): PlainDateTime;
    toPlainDate(): PlainDate;
    toPlainTime(): PlainTime;
    add(value: DurationLike | string, options?: OverflowOptions): PlainDateTime;
    subtract(value: DurationLike | string, options?: OverflowOptions): PlainDateTime;
    toZonedDateTime(zone: string, options?: { disambiguation?: string }): ZonedDateTime;
    toString(options?: DateTimeToStringOptions): string;
    toLocaleString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
    toJSON(): string;
    valueOf(): never;
    get era(): string | undefined;
    get eraYear(): number | undefined;
    get year(): number;
    get month(): number;
    get day(): number;
    get monthCode(): string;
    get calendarId(): string;
    get dayOfWeek(): number;
    get dayOfYear(): number;
    get daysInWeek(): number;
    get daysInMonth(): number;
    get daysInYear(): number;
    get monthsInYear(): number;
    get inLeapYear(): boolean;
    get yearOfWeek(): number | undefined;
    get weekOfYear(): number | undefined;
    get hour(): number;
    get minute(): number;
    get second(): number;
    get millisecond(): number;
    get microsecond(): number;
    get nanosecond(): number;
  }
  class Instant {
    readonly epochNanoseconds: bigint;
    readonly [Symbol.toStringTag]: "Temporal.Instant";
    constructor(epochNanoseconds: bigint);
    static fromEpochMilliseconds(ms: number): Instant;
    static fromEpochNanoseconds(ns: bigint): Instant;
    static from(value: string | Instant): Instant;
    static compare(a: Instant | string, b: Instant | string): number;
    get epochMilliseconds(): number;
    equals(other: Instant | string): boolean;
    add(value: DurationLike | string): Instant;
    subtract(value: DurationLike | string): Instant;
    until(other: Instant | string, options?: DifferenceOptions): Duration;
    since(other: Instant | string, options?: DifferenceOptions): Duration;
    round(options: string | RoundOptions): Instant;
    toZonedDateTimeISO(timeZone: string): ZonedDateTime;
    toString(options?: InstantToStringOptions): string;
    toLocaleString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
    toJSON(): string;
    valueOf(): never;
  }
  class PlainYearMonth {
    readonly [Symbol.toStringTag]: "Temporal.PlainYearMonth";
    constructor(year: number, month: number, calendar?: string, referenceDay?: number);
    static from(value: string | PlainYearMonth | PlainYearMonthLike, options?: OverflowOptions): PlainYearMonth;
    static compare(a: PlainYearMonth | PlainYearMonthLike | string, b: PlainYearMonth | PlainYearMonthLike | string): number;
    with(fields: PlainYearMonthLike, options?: OverflowOptions): PlainYearMonth;
    equals(other: PlainYearMonth | PlainYearMonthLike | string): boolean;
    add(value: DurationLike | string, options?: OverflowOptions): PlainYearMonth;
    subtract(value: DurationLike | string, options?: OverflowOptions): PlainYearMonth;
    until(other: PlainYearMonth | PlainYearMonthLike | string, options?: DifferenceOptions): Duration;
    since(other: PlainYearMonth | PlainYearMonthLike | string, options?: DifferenceOptions): Duration;
    get era(): string | undefined;
    get eraYear(): number | undefined;
    get year(): number;
    get month(): number;
    get monthCode(): string;
    get calendarId(): string;
    get daysInMonth(): number;
    get daysInYear(): number;
    get monthsInYear(): number;
    get inLeapYear(): boolean;
    toPlainDate(fields: { day: number }): PlainDate;
    toString(options?: CalendarToStringOptions): string;
    toLocaleString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
    toJSON(): string;
    valueOf(): never;
  }
  class PlainMonthDay {
    readonly [Symbol.toStringTag]: "Temporal.PlainMonthDay";
    constructor(month: number, day: number, calendar?: string, referenceYear?: number);
    static from(value: string | PlainMonthDay | PlainMonthDayLike, options?: OverflowOptions): PlainMonthDay;
    with(fields: PlainMonthDayLike, options?: OverflowOptions): PlainMonthDay;
    equals(other: PlainMonthDay | PlainMonthDayLike | string): boolean;
    get monthCode(): string;
    get day(): number;
    get calendarId(): string;
    toPlainDate(fields: { year: number }): PlainDate;
    toString(options?: CalendarToStringOptions): string;
    toLocaleString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
    toJSON(): string;
    valueOf(): never;
  }
  class ZonedDateTime {
    readonly timeZoneId: string;
    readonly offsetNanoseconds: number;
    readonly [Symbol.toStringTag]: "Temporal.ZonedDateTime";
    constructor(epochNanoseconds: bigint, timeZone: string, calendar?: string);
    static from(value: string | ZonedDateTime | ZonedDateTimeLike, options?: ZonedDateTimeOptions): ZonedDateTime;
    static compare(a: ZonedDateTime | ZonedDateTimeLike | string, b: ZonedDateTime | ZonedDateTimeLike | string): number;
    with(fields: ZonedDateTimeLike, options?: ZonedDateTimeOptions): ZonedDateTime;
    withPlainTime(time?: PlainTime | PlainTimeLike | string): ZonedDateTime;
    round(options: string | RoundOptions): ZonedDateTime;
    getTimeZoneTransition(directionParam: string | { direction: string }): ZonedDateTime | null;
    equals(other: ZonedDateTime | ZonedDateTimeLike | string): boolean;
    until(other: ZonedDateTime | ZonedDateTimeLike | string, options?: DifferenceOptions): Duration;
    since(other: ZonedDateTime | ZonedDateTimeLike | string, options?: DifferenceOptions): Duration;
    get epochNanoseconds(): bigint;
    get epochMilliseconds(): number;
    get offset(): string;
    get era(): string | undefined;
    get eraYear(): number | undefined;
    get year(): number;
    get month(): number;
    get day(): number;
    get monthCode(): string;
    get calendarId(): string;
    get dayOfWeek(): number;
    get dayOfYear(): number;
    get daysInWeek(): number;
    get daysInMonth(): number;
    get daysInYear(): number;
    get monthsInYear(): number;
    get inLeapYear(): boolean;
    get yearOfWeek(): number | undefined;
    get weekOfYear(): number | undefined;
    get hour(): number;
    get minute(): number;
    get second(): number;
    get millisecond(): number;
    get microsecond(): number;
    get nanosecond(): number;
    startOfDay(): ZonedDateTime;
    get hoursInDay(): number;
    withCalendar(id: string): ZonedDateTime;
    toInstant(): Instant;
    toPlainDateTime(): PlainDateTime;
    toPlainDate(): PlainDate;
    toPlainTime(): PlainTime;
    withTimeZone(zone: string): ZonedDateTime;
    add(value: DurationLike | string, options?: OverflowOptions): ZonedDateTime;
    subtract(value: DurationLike | string, options?: OverflowOptions): ZonedDateTime;
    toString(options?: ZonedDateTimeToStringOptions): string;
    toLocaleString(locales?: string | readonly string[], options?: Intl.DateTimeFormatOptions): string;
    toJSON(): string;
    valueOf(): never;
  }
  // Temporal.Now is a plain namespace object, not a constructor: typeof is "object", it cannot be new-ed or called.
  interface NowNamespace {
    readonly [Symbol.toStringTag]: "Temporal.Now";
    instant(): Instant;
    timeZoneId(): string;
    zonedDateTimeISO(zone?: string): ZonedDateTime;
    plainDateTimeISO(zone?: string): PlainDateTime;
    plainDateISO(zone?: string): PlainDate;
    plainTimeISO(zone?: string): PlainTime;
  }
  const Now: NowNamespace;
}
