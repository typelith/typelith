// the arguments after the delay
setTimeout((a, b) => console.log("two", a + 1, b.toUpperCase()), 1, 41, "x");
setTimeout((...all: number[]) => console.log("rest", all), 2, 1, 2, 3);
setTimeout((a?: string) => console.log("optional", a), 3);
setTimeout((o: { n: number }) => console.log("object", o.n), 4, { n: 5 });
function named(this: void, s: string, flag: boolean): void { console.log(s, flag); }
setTimeout(named, 5, "named", true);
setTimeout(console.log, 6, "log", 1, [2]);

let ticks = 0;
let stopped = (): void => {};
const ticked = new Promise<void>((resolve) => { stopped = resolve; });
const id = setInterval((step: number, label: string) => {
  ticks += step;
  console.log(label, ticks);
  if (ticks === 6) { clearInterval(id); stopped(); }
}, 10, 2, "tick");

const gone = setTimeout((s: string) => console.log(s), 7, "never");
clearTimeout(gone);

// without arguments, as before: a callback with fewer or no parameters, a promise's resolve, setTimeout as a value
await ticked; // the third tick, however long the machine takes for it
await new Promise<void>((resolve) => setTimeout(resolve, 1));
const later: (f: () => void, ms?: number) => number = setTimeout;
await new Promise<void>((resolve) => { later(() => { console.log("value"); resolve(); }, 1); });
await new Promise<string>((resolve) => setTimeout(resolve, 1, "resolved")).then((s) => console.log(s));
