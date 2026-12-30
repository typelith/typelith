// A MotionValue lives in the compositor thread's value table and is bound to elements through JSX style.
// The binding, derived value (transform) and color value commands are sent only in the mount frame; afterwards animateTo sends one value-animate and the compositor advances the bound properties frame by frame,
// with no command for the element in any transaction (no UI thread round trip). subscribe reports at most once per frame; .value reads the presentation value table.
import { View } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { animate, motionValue, motionColor, transform } from "@lapisui/core/motion";
import { renderNativeTest, type TxRecord } from "@lapisui/core/native-test";
import { presented, paintState } from "@lapisui/core/compositor";

const x = motionValue(0);
const fade = transform(x, [0, 100], [1, 0.25]);
const tint = motionColor("#ef4444");
const lift = motionValue(0);
let card = 0;
let chip = 0;
function App() {
  return (<View class="flex flex-col gap-2 p-3 w-full h-full bg-white">
    <View ref={(n) => (card = nativeNode(n))} class="w-10 h-6" style={{ translateX: x, opacity: fade, backgroundColor: tint }}/>
    <View ref={(n) => (chip = nativeNode(n))} class="w-10 h-6 bg-blue-500" style={{ translateY: lift }} use={animate({style:{translateY:lift},animate:{y:12},transition:{duration:0.064,ease:"linear"}})}/>
  </View>);
}
const app = renderNativeTest(App, { width: 160, height: 80, checksum: true });
app.traceTransactions(true);

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function forCard(recs: TxRecord[]): number {
  const g = app.groupOf(card);
  let n = 0;
  for (const r of recs) if (r.id === g) n++;
  return n;
}
function state(): string {
  const p = presented(app.groupOf(card));
  return p === null ? "none" : "x " + p.x + " opacity " + p.opacity + " bg " + paintState(app.groupOf(card), 0);
}

async function drain(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
async function main(): Promise<void> {
  console.log("-- mount: binds, a transform program and a color value in the first transaction");
  app.frame();
  console.log("card " + state() + " x.value " + x.value + " fade.value " + fade.value);
  const binds = app.lastTransaction().filter((r) => r.op === "bind");
  check("three bindings on the card and one on the chip", binds.length === 4);
  check("the transform is one program and one derive", app.lastTransaction().filter((r) => r.op === "program").length === 1 && app.lastTransaction().filter((r) => r.op === "derive").length === 1);
  check("animate attachment drives the bound value (a value-animate, no animate command)", app.lastTransaction().some((r) => r.op === "value-animate") && !app.lastTransaction().some((r) => r.op === "animate"));

  console.log("-- animateTo: one command, then the compositor moves the card frame by frame");
  const seen: number[] = [];
  const sub = x.subscribe((v) => seen.push(v));
  let finished = "pending";
  void x.animateTo(100, { duration: 0.08, ease: "linear" }).then((done) => { finished = done ? "done" : "interrupted"; });
  for (let i = 0; i < 7; i++) {
    app.frame();
    console.log("frame " + i + " card " + state() + " commands-for-card " + forCard(app.lastTransaction()));
  }
  await drain();
  check("the card was moved by the compositor (no card commands after the first frame)", forCard(app.lastTransaction()) === 0);
  check("subscribe delivered the start value and at most one value per frame", seen.length <= 7 && seen[0] === 0 && seen[seen.length - 1] === 100);
  console.log("subscribed " + seen.join(" "));
  console.log("animateTo " + finished + " x.value " + x.value + " fade.value " + fade.value);
  sub.unsubscribe();

  console.log("-- color value and an interrupting set");
  void tint.animateTo("#3b82f6", { duration: 0.048, ease: "linear" });
  const interrupted = x.animateTo(0, { duration: 1 });
  app.frame();
  x.set(40);
  check(".value reads the write before the compositor applies it", x.value === 40);
  app.frame();
  app.frame();
  app.frame();
  app.frame();
  console.log("interrupted animateTo resolves " + (await interrupted));
  console.log("card " + state() + " x.value " + x.value);
  console.log("checksum " + app.checksum());
  app.stop();
}
void main();
