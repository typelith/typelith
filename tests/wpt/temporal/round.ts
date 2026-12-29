// test262 PlainTime/prototype/round/roundingmode-halfexpand.js (Igalia 2022)
const time = new Temporal.PlainTime(13, 46, 23, 123, 987, 500);
for (const smallestUnit of ["hour", "minute", "second", "millisecond", "microsecond", "nanosecond"]) {
  console.log(smallestUnit, time.round({ smallestUnit, roundingMode: "halfExpand" }).toString());
}
