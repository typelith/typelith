// <Svg> shape tree, gradients and clipPath on the native headless host (reference renderer).
// Every shape is a compositor group (SetPath) whose box comes from geometry (not part of flex); fill / stroke / strokeLinecap inherit along <Svg> / <G>; a G transform is folded into
// the shape's matrix; gradients are uploaded once by content (UploadGradient) and released when replaced (ReleaseGradient); <G clipPath> and clipPath of View are SetClip
// (the subtree is drawn into a layer multiplied by the clip path coverage), and nothing is hit outside the clip; with strokeEnd of a shape bound to a MotionValue the trim runs on the compositor thread.
import { View, linearGradient, radialGradient } from "@lapisui/core";
import { Svg, G, Circle, Line, Polyline, Path, Rect } from "@lapisui/core/svg";
import { nativeNode } from "@lapisui/core/native";
import { motionValue } from "@lapisui/core/motion";
import { signal } from "@lapisui/core/signals";
import { renderNativeTest, formatRecord, type TxRecord } from "@lapisui/core/native-test";
import { pixel } from "@lapisui/core/compositor";

const orange = linearGradient({ x1: 0, y1: 0, x2: 0, y2: 1, stops: [[0, "#f97316ff"], [1, "#2563ebff"]] });
const glow = radialGradient({ cx: 0.5, cy: 0.5, r: 0.5, stops: [[0, "#ffffffff"], [1, "#7c3aedff"]] });
const areaFill = signal(orange);
const score = motionValue(0.25);
const hatch: number[] = [];
for (let x = -100; x <= 100; x += 12) hatch.push(x);
let arcNode = 0;
let tabNode = 0;
let hatchNode = 0;
const clicks: string[] = [];
function App() {
  return (<View class="flex flex-col gap-2 p-2 w-full h-full bg-white">
    <View class="flex flex-row gap-2">
    <Svg class="w-24 h-24" viewBox="0 0 120 120" fill="none" strokeWidth={10}>
      <Circle cx={60} cy={60} r={50} class="stroke-gray-200"/>
      <G transform="rotate(-90 60 60)" stroke="#3b82f6">
        <Circle ref={(n) => (arcNode = nativeNode(n))} cx={60} cy={60} r={50} strokeLinecap="round" strokeEnd={score}
          onClick={() => clicks.push("arc")}/>
      </G>
    </Svg>
    <Svg class="w-24 h-24" viewBox="0 0 100 100">
      <Path d="M0 100 L0 60 L25 40 L50 55 L75 20 L100 30 L100 100 Z" fill={areaFill.value}/>
      <Polyline points={[0, 60, 25, 40, 50, 55, 75, 20, 100, 30]} fill="none" stroke="#111827" strokeWidth={2}/>
    </Svg>
    <Svg class="w-24 h-24" viewBox="0 0 100 100">
      <G ref={(n) => (hatchNode = nativeNode(n))} clipPath="M50 10 A40 40 0 1 1 49.99 10 Z" stroke="#ef4444" strokeWidth={4}>
        {hatch.map((x) => <Line x1={x} y1={0} x2={x + 100} y2={100}/>)}
      </G>
    </Svg>
    </View>
    <View class="flex flex-row gap-2">
    <View ref={(n) => (tabNode = nativeNode(n))} class="w-24 h-12 bg-emerald-500" style={{ clipPath: "M0 0 H36 A12 12 0 0 0 60 0 H96 V48 H0 Z" }}
      onClick={() => clicks.push("tab")}/>
    <Svg class="w-12 h-12" viewBox="0 0 10 10">
      <Rect x={1} y={1} width={8} height={8} rx={2} fill={glow}/>
    </Svg>
    </View>
  </View>);
}
const app = renderNativeTest(App, { width: 320, height: 240, checksum: true });
app.recordTransactions(true);

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function vectorRecords(recs: TxRecord[]): string[] {
  return recs.filter((r) => ["path", "upload-path", "release-path", "upload-gradient", "release-gradient", "clip"].indexOf(r.op) >= 0).map(formatRecord);
}
function count(recs: TxRecord[], op: string): number {
  return recs.filter((r) => r.op === op).length;
}
function forGroup(recs: TxRecord[], node: number): number {
  const g = app.groupOf(node);
  let n = 0;
  for (const r of recs) if (r.id === g) n++;
  return n;
}
function hex(x: number, y: number): string {
  return (pixel(Math.floor(x), Math.floor(y)) >>> 0).toString(16);
}
function channel(x: number, y: number, shift: number): number {
  return ((pixel(Math.floor(x), Math.floor(y)) >>> 0) >>> shift) & 255;
}
const WHITE = "ffffffff";

console.log("-- mount: one SetPath per shape, one upload per distinct gradient, SetClip for <G clipPath> and View clipPath");
app.frame();
for (const line of vectorRecords(app.lastTransaction())) console.log("  " + line);
check("two gradients uploaded once each", count(app.lastTransaction(), "upload-gradient") === 2);
check("two clip paths", count(app.lastTransaction(), "clip") === 2);
console.log("checksum mount " + app.checksum());

console.log("-- ring: G rotate(-90) moves the circle's start (3 o'clock) to the top; strokeEnd 0.25 draws the first quarter");
// first <Svg>: box (8, 8) 96 × 96, viewBox 120 → 0.8×
const k = 0.8;
const top = [8 + 60 * k, 8 + 10 * k], right = [8 + 110 * k, 8 + 60 * k], left = [8 + 10 * k, 8 + 60 * k];
console.log("top " + hex(top[0]!, top[1]!) + " right " + hex(right[0]!, right[1]!) + " left " + hex(left[0]!, left[1]!));
check("the arc starts at the top and runs clockwise to 3 o'clock", hex(top[0]!, top[1]!) === "3b82f6ff" && hex(right[0]!, right[1]!) === "3b82f6ff");
check("the rest of the ring is the gray track (class stroke-gray-200, inherited strokeWidth)", hex(left[0]!, left[1]!) === "e5e7ebff");
check("fill none is inherited from <Svg>", hex(8 + 60 * k, 8 + 60 * k) === WHITE);

console.log("-- chart: the area under the curve has an objectBoundingBox gradient (orange at the top, blue at the bottom)");
const cx = 112, s = 0.96;
const upper = [cx + 75 * s, 8 + 24 * s], lower = [cx + 75 * s, 8 + 98 * s];
console.log("upper " + hex(upper[0]!, upper[1]!) + " lower " + hex(lower[0]!, lower[1]!));
check("upper is orange-ish, lower is blue-ish", channel(upper[0]!, upper[1]!, 24) > channel(upper[0]!, upper[1]!, 8) &&
  channel(lower[0]!, lower[1]!, 8) > channel(lower[0]!, lower[1]!, 24));
check("the polyline is drawn over the area", hex(cx + 25 * s, 8 + 40 * s) === "111827ff");

console.log("-- hatching: <G clipPath> cuts the lines to a circle");
const hx = 216;
let outside = 0;
let inside = 0;
for (let y = 0; y < 96; y += 3) {
  for (let x = 0; x < 96; x += 3) {
    const ux = (x + 0.5) / s, uy = (y + 0.5) / s;
    const d = Math.sqrt((ux - 50) * (ux - 50) + (uy - 50) * (uy - 50));
    const drawn = hex(hx + x, 8 + y) !== WHITE;
    if (d > 41.5 && drawn) outside++;
    if (d < 38 && drawn) inside++;
  }
}
console.log("drawn outside the circle " + outside + ", inside " + inside);
check("nothing outside the clip, lines inside", outside === 0 && inside > 20);
check("a point on a line but outside the clip does not hit the group", app.hitNode(hx + 2, 8 + 2) !== hatchNode);

console.log("-- tab bar: View clipPath cuts a notch; the notch takes no clicks");
const tx = 8, ty = 112;
console.log("notch " + hex(tx + 48, ty + 2) + " body " + hex(tx + 10, ty + 24));
check("the notch is cut, the body is emerald", hex(tx + 48, ty + 2) === WHITE && hex(tx + 10, ty + 24) === "10b981ff");
app.click(tx + 48, ty + 2);
app.click(tx + 10, ty + 24);

console.log("-- hit testing: a shape is hit on its stroke, not in its unfilled middle");
const onArc = app.hitNode(top[0]!, top[1]!);
const middle = app.hitNode(8 + 60 * k, 8 + 60 * k);
console.log("on the arc " + (onArc === arcNode ? "arc" : "other") + ", middle " + (middle === arcNode ? "arc" : "other"));
check("stroke hits, unfilled middle does not", onArc === arcNode && middle !== arcNode);
app.click(top[0]!, top[1]!);
app.frame();
console.log("clicks " + clicks.join(","));
check("one click on the tab body, one on the arc", clicks.join(",") === "tab,arc");

console.log("-- radial gradient: white center, violet edge");
console.log("center " + hex(112 + 24, 112 + 24) + " edge " + hex(112 + 6, 112 + 24));
check("center lighter than the edge", channel(112 + 24, 112 + 24, 16) > channel(112 + 6, 112 + 24, 16));

console.log("-- trim bound to a MotionValue on a shape: animated on the compositor, no commands for the arc");
void score.animateTo(1, { duration: 0.064, ease: "linear" });
app.frame();
const seen: number[] = [];
for (let i = 0; i < 5; i++) {
  app.frame();
  seen.push(forGroup(app.lastTransaction(), arcNode));
}
console.log("arc commands " + seen.join(","));
check("no arc commands while the compositor animates the trim", seen.every((n) => n === 0));
check("the full ring is drawn at the end", hex(left[0]!, left[1]!) === "3b82f6ff" && score.value === 1);
console.log("checksum full ring " + app.checksum());

console.log("-- swap the area gradient: the new one is uploaded, the old one released");
areaFill.value = linearGradient({ x1: 0, y1: 0, x2: 1, y2: 0, stops: [[0, "#16a34aff"], [1, "#16a34a00"]] });
app.frame();
for (const line of vectorRecords(app.lastTransaction())) console.log("  " + line);
check("one upload and one release", count(app.lastTransaction(), "upload-gradient") === 1 && count(app.lastTransaction(), "release-gradient") === 1);
check("the area is green now", channel(cx + 10, 8 + 90 * s, 16) > channel(cx + 10, 8 + 90 * s, 24));
console.log("checksum end " + app.checksum());
app.stop();
console.log("done");
