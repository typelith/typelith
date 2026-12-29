// Constrained February is the next anchor even though CalendarDateUntil
// counts the gap to the last day of February in days.
const duration = new Temporal.Duration(0, 1, 0, 0, 10);
const relativeTo = new Temporal.PlainDate(2020, 1, 31);
console.log(duration.total({ unit: "months", relativeTo }));
console.log(duration.total({ unit: "months", relativeTo: "2020-01-31T00:00[UTC]" }));
console.log(duration.negated().total({ unit: "months", relativeTo: "2020-03-31" }));
console.log(duration.round({ smallestUnit: "month", roundingMode: "ceil", relativeTo }).toString());
export {};
