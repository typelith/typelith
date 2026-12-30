// <Path> on the native headless host (reference renderer).
// A path is uploaded once, deduplicated by content (UploadPath); a group's SetPath is sent only on change; fill-* / stroke-* / stroke-N are style fields overriding element attributes;
// with strokeEnd bound to a MotionValue the trim runs on the compositor thread (SetPath carries keep-trim and later frames have no command for the group); hit testing is by geometry.
import { View, Path, path } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { motionValue } from "@lapisui/core/motion";
import { signal } from "@lapisui/core/signals";
import { renderNativeTest, formatRecord, type TxRecord } from "@lapisui/core/native-test";
import { pixel } from "@lapisui/core/compositor";

const ring = path().circle(50, 50, 40).toString();
const progress = motionValue(0.25);
const rule = signal<"evenodd" | "nonzero">("evenodd");
let ringNode = 0;
let barNode = 0;
let starNode = 0;
const clicks: string[] = [];
function App() {
  return (<View class="flex flex-row flex-wrap gap-2 p-2 w-full h-full bg-white">
    <Path ref={(n) => (ringNode = nativeNode(n))} class="w-24 h-24 stroke-blue-500" viewBox="0 0 100 100" d={ring} fill="none" strokeWidth={10}
      strokeLinecap="round" strokeEnd={progress}/>
    <Path ref={(n) => (starNode = nativeNode(n))} class="w-24 h-24 fill-red-500" viewBox="0 0 100 100" fill="#00ff00" fillRule={rule.value}
      d="M50 5 L79 95 L2 39 L98 39 L21 95 Z"/>
    <Path class="w-24 h-12" viewBox="0 0 100 50" d="M0 45 L25 20 L50 30 L75 5 L100 15" fill="none" stroke="#111827" strokeWidth={3}
      strokeDasharray={[8, 4]} strokeLinejoin="round"/>
    <Path ref={(n) => (barNode = nativeNode(n))} class="w-12 h-24 fill-emerald-500" viewBox="0 0 40 80" d="M5 30 H35 V80 H5 Z"
      onClick={() => clicks.push("bar")}/>
    <Path class="w-24 h-24 stroke-gray-300 stroke-2" viewBox="0 0 100 100" d={ring} fill="none"/>
  </View>);
}
const app = renderNativeTest(App, { width: 320, height: 240, checksum: true });
app.recordTransactions(true);

function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function pathRecords(recs: TxRecord[]): string[] {
  return recs.filter((r) => r.op === "path" || r.op === "upload-path" || r.op === "release-path").map(formatRecord);
}
function forGroup(recs: TxRecord[], node: number): number {
  const g = app.groupOf(node);
  let n = 0;
  for (const r of recs) if (r.id === g) n++;
  return n;
}
/** painted (not the white background): pixel is 0xRRGGBBAA */
function drawn(x: number, y: number): boolean {
  return (pixel(Math.floor(x), Math.floor(y)) >>> 0) !== 0xffffffff;
}
function hex(x: number, y: number): string {
  return (pixel(Math.floor(x), Math.floor(y)) >>> 0).toString(16);
}

console.log("-- mount: one upload per distinct path (the ring is shared), one SetPath per <Path>");
app.frame();
for (const line of pathRecords(app.lastTransaction())) console.log("  " + line);
const uploads = app.lastTransaction().filter((r) => r.op === "upload-path").length;
check("four distinct paths, five <Path> nodes", uploads === 4 && app.lastTransaction().filter((r) => r.op === "path").length === 5);
console.log("checksum mount " + app.checksum());

console.log("-- pixels (reference renderer)");
// ring (top-left 96 × 96, box from (8, 8)): at strokeEnd 0.25 only the quarter clockwise from the top is drawn
const rx = 8, ry = 8, k = 96 / 100;
const top = [rx + 50 * k, ry + 10 * k];
const left = [rx + 10 * k, ry + 50 * k];
console.log("ring top " + hex(top[0]!, top[1]!) + " left " + hex(left[0]!, left[1]!));
check("trimmed ring: the top is drawn, the left quarter is not", drawn(top[0]!, top[1]!) && !drawn(left[0]!, left[1]!));
// star (second box, x = 112): the evenodd center is empty; the class fill-red-500 overrides the attribute fill="#00ff00"
const sx = 112, sy = 8;
console.log("star center " + hex(sx + 48, sy + 52) + " arm " + hex(sx + 48, sy + 14));
check("evenodd star: hollow center, red arm (class fill-red-500 wins over the fill attribute)", !drawn(sx + 48, sy + 52) && hex(sx + 48, sy + 14) === "ef4444ff");

console.log("-- trim bound to a MotionValue: animated on the compositor, no commands for the ring");
void progress.animateTo(1, { duration: 0.064, ease: "linear" });
app.frame();
const seen: number[] = [];
for (let i = 0; i < 5; i++) {
  app.frame();
  seen.push(forGroup(app.lastTransaction(), ringNode));
  console.log("frame " + i + " ring-commands " + seen[i] + " left " + hex(left[0]!, left[1]!));
}
check("no ring commands while the compositor animates the trim", seen.every((n) => n === 0));
check("the full ring is drawn at the end", drawn(left[0]!, left[1]!) && progress.value === 1);
console.log("checksum full ring " + app.checksum());

console.log("-- hit testing follows the geometry");
const box = { x: 8, y: 8 + 96 + 8 };
// second row: the bar chart box (48 × 96) at (8, 112); bars start at viewBox y = 30 (36 points in the box)
const above = app.hitNode(box.x + 24, box.y + 10);
const inside = app.hitNode(box.x + 24, box.y + 70);
console.log("above the bar " + (above === barNode ? "bar" : "other") + ", on the bar " + (inside === barNode ? "bar" : "other"));
check("a point in the box but above the bar misses it; on the bar hits", above !== barNode && inside === barNode);
app.click(box.x + 24, box.y + 70);
app.click(box.x + 24, box.y + 10);
app.frame();
console.log("clicks " + clicks.join(","));
check("one click on the bar", clicks.length === 1);

console.log("-- attribute change: one SetPath for that node, no upload");
rule.value = "nonzero";
app.frame();
for (const line of pathRecords(app.lastTransaction())) console.log("  " + line);
check("only the star's SetPath is sent", pathRecords(app.lastTransaction()).length === 1 && forGroup(app.lastTransaction(), starNode) >= 1);
check("nonzero fills the star's center", hex(sx + 48, sy + 52) === "ef4444ff");
console.log("checksum end " + app.checksum());
app.stop();
console.log("done");
