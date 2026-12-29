// Soundness probe p04_valueof. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class V { valueOf(): number { return 42; } toString(): string { return "str"; } }
const o = new V();
console.log("" + o, `${o}`);

const events: string[] = [];
class Logged {
  valueOf(): number { events.push("valueOf"); return 7; }
  toString(): string { events.push("toString"); return "text"; }
}
function right(): string { events.push("right"); return "!"; }
const logged = new Logged();
console.log(logged + right(), events.join(","));
events.length = 0;
console.log(`${logged}${right()}`, events.join(","));

class Hints {
  [Symbol.toPrimitive](hint: string): string {
    events.push(hint);
    return hint === "number" ? "19" : hint;
  }
  valueOf(): number { events.push("unexpected valueOf"); return 0; }
  toString(): string { events.push("unexpected toString"); return ""; }
}
events.length = 0;
const hints = new Hints();
console.log(hints + right(), `${hints}`, Number(hints), events.join(","));

class Invalid {
  [Symbol.toPrimitive](): object { return {}; }
  valueOf(): number { return 1; }
}
try {
  console.log(`${new Invalid()}`);
} catch (error) {
  console.log(error instanceof TypeError);
}
