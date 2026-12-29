// test262 computed-property-names/class: a computed generator and the real
// constructor coexist. Only the last definition of the getter is visible.
class Example {
  *["constructor"]() { yield this.value; }
  constructor() { console.log("constructed"); }
  get ["value"](): number { throw new Error("shadowed"); }
  get value(): number { return 42; }
}
console.log([...new Example()["constructor"]()].join(","));

// S11.8.1–4_A2.4_T2: both return types are inferred as never. Even when
// comparison reverses the operands internally, only the left call runs.
const left = function () { throw "left"; };
const right = function () { throw "right"; };
for (const compare of [() => left() < right(), () => left() <= right(),
                       () => left() > right(), () => left() >= right()]) {
  try { console.log(compare()); } catch (error) { console.log(error); }
}

// Temporal/keys and Duration, Instant prototype/toString/precision.
console.log(JSON.stringify(Object.keys(Temporal)));
const { Duration, Instant } = Temporal;
const duration = Duration.from("PT0.084000159S");
console.log(duration.toString(), duration.toString({ smallestUnit: "milliseconds" }));
console.log(Instant.from("2020-01-01T23:58:57.012034Z").toString({ smallestUnit: "microseconds" }));
