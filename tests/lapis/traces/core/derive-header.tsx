// The derive / compositorFn macros. "A title that shrinks on scroll": the derive function is written as
// an ordinary TS arrow function, which the macro expands into { ir, fn, src }; the native host uploads ir and the compositor's expression engine evaluates it every frame and writes the bound properties.
// Asserted: the mount frame uploads the program, creates the derived value and binds; afterwards scrollY.animateTo sends only one value-animate, the compositor shrinks, fades and moves the title frame by frame,
// no transaction has a title command (0 from the UI thread); the presented scale equals bit for bit the value of the same function computed in TS (lithrt Math and the expression engine share one libm);
// a boolean derived value is reported back once, only when it crosses the threshold.
import { View } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { motionValue, derive, compositorFn, interpolate } from "@lapisui/core/motion";
import { renderNativeTest, type TxRecord } from "@lapisui/core/native-test";
import { presented } from "@lapisui/core/compositor";

const MIN = 0.5;                       // top-level constant: inlined by the macro
const STOPS = [0, 120, 240] as const;
const scrollY = motionValue(0);
const headerScale = derive([scrollY], (y) => Math.max(MIN, 1 - y / 400));
const collapsed = derive([scrollY], (y) => y > STOPS[1]);
export const rubber = compositorFn((x: number, d: number) => (x * d * 0.55) / (d + 0.55 * x));
const pull = derive([scrollY], (y) => rubber(y, 300));
const fade = derive([scrollY], (y) => {
  if (y <= 0) return 1;
  return interpolate(y, STOPS, [1, 0.6, 0.2]);
});
const orbit = derive([scrollY], (y) => [Math.round(Math.cos(y / 100) * 10), Math.round(Math.sin(y / 100) * 10)]);
const px = orbit[0]!, py = orbit[1]!;

let header = 0;
function App() {
  return (<View class="flex flex-col w-full h-full bg-white">
    <View ref={(n) => (header = nativeNode(n))} class="w-20 h-8 bg-blue-500" style={{ scale: headerScale, opacity: fade, translateY: pull }}/>
    <View class="w-4 h-4 bg-red-500" style={{ translateX: px, translateY: py }}/>
  </View>);
}
const app = renderNativeTest(App, { width: 160, height: 120, checksum: true });
app.traceTransactions(true);

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function forHeader(recs: TxRecord[]): number {
  const g = app.groupOf(header);
  let n = 0;
  for (const r of recs) if (r.id === g) n++;
  return n;
}
function expectScale(y: number): number {
  return Math.max(MIN, 1 - y / 400);
}

async function main(): Promise<void> {
  console.log("-- mount: one program per derive, the bindings in the first transaction");
  app.frame();
  const first = app.lastTransaction();
  check("five programs and five derives", first.filter((r) => r.op === "program").length === 5 && first.filter((r) => r.op === "derive").length === 5);
  check("the header binds scale (x and y), opacity and translateY", first.filter((r) => r.op === "bind" && r.id === app.groupOf(header)).length === 4);
  const flips: number[] = [];
  const sub = collapsed.subscribe((v) => flips.push(v));

  console.log("-- scrollY.animateTo(400): the compositor scales, fades and pulls the header");
  let finished = "pending";
  void scrollY.animateTo(400, { duration: 0.2, ease: "linear" }).then((done) => { finished = done ? "done" : "interrupted"; });
  let commands = 0;
  let exact = true;
  for (let i = 0; i < 15; i++) {
    app.frame();
    const p = presented(app.groupOf(header));
    const y = scrollY.value;
    commands += forHeader(app.lastTransaction());
    if (p === null) { exact = false; continue; }
    if (p.scaleX !== Math.fround(expectScale(y)) || p.scaleY !== p.scaleX) exact = false;
    console.log("frame " + i + " scrollY " + y + " scale " + p.scaleX + " opacity " + p.opacity + " y " + p.y + " headerScale " + headerScale.value + " fade " + fade.value + " pull " + pull.value + " collapsed " + collapsed.value + " px " + px.value + " py " + py.value);
  }
  for (let i = 0; i < 10; i++) await Promise.resolve();
  check("no UI-thread commands for the header while it moves", commands === 0);
  check("the presented scale is bit-identical to the same function in TS", exact);
  check("the boolean derive reported once, when it crossed the threshold", flips.length === 2 && flips[0] === 0 && flips[1] === 1);
  console.log("collapsed " + flips.join(" ") + " animateTo " + finished);
  sub.unsubscribe();
  check("the scale bottoms out at MIN", headerScale.value === 0.5);
  console.log("checksum " + app.checksum());
  app.stop();
}
void main();
