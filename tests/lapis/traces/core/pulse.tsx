// Declarative infinite pulse / breathing effects; natively all three forms loop forever:
// 1. `animate-pulse` (the compositor's Loop track, period 2 s);
// 2. `repeat: Infinity` + `repeatType: "reverse"` of motion driving a bound MotionValue (style={{ opacity: v }}: the compositor's
//    ValueKeyframes, iterations 0 = infinite, alternating direction);
// 3. an opacity channel built by the animate attachment itself. All three loop on the compositor thread and after mounting the UI command count must be zero.
import { View } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { animate, motionValue } from "@lapisui/core/motion";
import { renderNativeTest } from "@lapisui/core/native-test";
import { presented } from "@lapisui/core/compositor";

const glow = motionValue(1);
const nodes = [0, 0, 0];
const breathing = { duration: 0.4, ease: "linear" as const, repeat: Infinity, repeatType: "reverse" as const };
function App() {
  return (<View class="flex flex-col gap-2 p-3 w-full h-full bg-white">
    <View ref={(n) => (nodes[0] = nativeNode(n))} class="size-6 rounded-full bg-green-500 animate-pulse"/>
    <View ref={(n) => (nodes[1] = nativeNode(n))} class="size-6 rounded-full bg-blue-500" style={{ opacity: glow }} use={animate({style:{opacity:glow},animate:{opacity:0.25},transition:breathing})}/>
    <View ref={(n) => (nodes[2] = nativeNode(n))} class="size-6 rounded-full bg-red-500" use={animate({initial:{opacity:1},animate:{opacity:0.25},transition:breathing})}/>
  </View>);
}
const app = renderNativeTest(App, { width: 120, height: 120, checksum: true });
app.recordTransactions(true);

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function opacity(n: number): number {
  const p = presented(app.groupOf(n));
  return p === null ? NaN : Math.round(p.opacity * 1000) / 1000;
}
app.frame();
const commands = [0, 0, 0];
const samples: number[][] = [[], [], []];
// 8 seconds (4 animate-pulse periods, 10 breathing round trips), sampled every 100 ms
for (let i = 0; i < 480; i++) {
  app.frame(1000 / 60);
  for (let k = 0; k < 3; k++) {
    if (i > 0) commands[k] = commands[k]! + app.lastTransaction().filter((r) => r.id === app.groupOf(nodes[k]!)).length;
    if (i % 6 === 5) samples[k]!.push(opacity(nodes[k]!));
  }
}
const names = ["animate-pulse", "repeat on a MotionValue", "repeat on an attachment"];
function extremes(xs: number[], from: number, to: number): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (let i = from; i < to; i++) { lo = Math.min(lo, xs[i]!); hi = Math.max(hi, xs[i]!); }
  return [lo, hi];
}
for (let k = 0; k < 3; k++) {
  console.log(names[k] + ": " + samples[k]!.slice(0, 20).join(" ") + " | UI commands after mount " + commands[k]);
}
const [p0, p1] = extremes(samples[0]!, 60, 80);
check("animate-pulse is still cycling after 3 periods (opacity 0.5..1)", p0 <= 0.52 && p1 >= 0.98);
for (const k of [1, 2]) {
  const [b0, b1] = extremes(samples[k]!, 70, 80);
  check(names[k] + " is still breathing after 7 s (opacity 0.25..1, sampled every 100 ms)", b0 <= 0.3 && b1 >= 0.95);
}
check("animate-pulse and the MotionValue loop on the compositor (no UI-thread commands)", commands[0] === 0 && commands[1] === 0 && commands[2] === 0);
console.log("checksum " + app.checksum());
app.stop();
