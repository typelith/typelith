// The failing shape of liblith extraction in a native Stage 1 self-build (packages/driver/src/liblith.ts mergeManifest / readLibLith): a value nested in a dictionary
// is read back again through `unknown as Record<string, unknown>`, rewritten and serialized. When the nested value is written as `runtime: { ... }` its contextual type is unknown,
// natively it is a shape object, and the conversion on read back throws "invalid cast" (Node runs it, so that form cannot be a comparison case); declaring it as
// Record<string, unknown> first and then putting it in makes native and Node agree. This case fixes that form: read back, rewrite, read back again, JSON round trip.
function asRecord(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

function manifest(layoutHash: string, inline: string[]): Record<string, unknown> {
  const layout: Record<string, unknown> = { layoutHash, size: 3 };
  const abi: Record<string, unknown> = { entries: "e.rs", escape: "x.txt" };
  const runtime: Record<string, unknown> = { layoutHash: layout["layoutHash"] ?? null, layout, inline, abi };
  return { format: 4, kind: "liblith", features: ["a", "b"], runtime };
}

const doc = manifest("h123", ["f", "g"]);
const rt = asRecord(doc["runtime"]);
const abiText = asRecord(rt["abi"]);
console.log(Object.keys(rt).join(","), String(abiText["entries"]), String(abiText["escape"]));
rt["abi"] = "abi/";
console.log(JSON.stringify(doc));
console.log(JSON.stringify(asRecord(doc["runtime"])["layout"] ?? null));
const back = asRecord(JSON.parse(JSON.stringify(doc)) as unknown);
const backRt = asRecord(back["runtime"]);
console.log(String(backRt["abi"]), Object.keys(asRecord(backRt["layout"])).join(","));
console.log(Object.keys(asRecord(doc["missing"])).length, Object.keys(asRecord(doc["features"])).length);
