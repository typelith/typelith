import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { permission, selectedTypes, barcodeFormat } from "../src/host/macos-values.ts";

test("camera authorization maps AVAuthorizationStatus to Permission states", () => {
  assert.equal(permission(3n), "granted");
  assert.equal(permission(0n), "prompt");
  assert.equal(permission(1n), "restricted");
  assert.equal(permission(2n), "denied");
  assert.throws(() => permission(99n), { code: "INTERNAL" });
});

const qr = "org.iso.QRCode";
const formats = new Map([
  [qr, "qr_code"], ["org.iso.MicroQR", "qr_code"], ["org.iso.Aztec", "aztec"], ["Codabar", "codabar"],
  ["org.iso.Code39", "code_39"], ["org.iso.Code39Mod43", "code_39"], ["com.intermec.Code93", "code_93"],
  ["org.iso.Code128", "code_128"], ["org.iso.DataMatrix", "data_matrix"], ["org.gs1.EAN-8", "ean_8"],
  ["org.gs1.EAN-13", "ean_13"], ["org.ansi.Interleaved2of5", "itf"], ["org.gs1.ITF14", "itf"],
  ["org.iso.PDF417", "pdf417"], ["org.iso.MicroPDF417", "pdf417"], ["org.gs1.UPC-E", "upc_e"],
  ["org.gs1.GS1DataBar", "gs1_databar"], ["org.gs1.GS1DataBarExpanded", "gs1_databar_expanded"],
  ["org.gs1.GS1DataBarLimited", "gs1_databar_limited"],
]);

test("the metadata filter selects only offered codes, including compact variants", () => {
  for (const [type, name] of formats) assert.equal(barcodeFormat(type), name);
  const available = ["face", ...formats.keys()];
  assert.deepEqual(selectedTypes(available), [...formats.keys()]);
  assert.deepEqual(selectedTypes(available, ["qr_code", "other"]), [qr, "org.iso.MicroQR"]);
  assert.deepEqual(selectedTypes([qr], ["qr_code", "aztec"]), [qr]);
  for (const requested of [[], ["aztec"]]) assert.throws(() => selectedTypes([qr], requested), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => selectedTypes(["face"]), { code: "UNSUPPORTED_OPTION" });
});

// as crates/lith-core/src/reply.rs writes it
const reply = (status, ...parts) => Uint8Array.from(Buffer.concat([Buffer.of(status), ...parts.flatMap(part => {
  const bytes = Buffer.from(part), length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(bytes.length));
  return [length, bytes];
})]));
const ok = reply(0);
const error = code => reply(1, code, "camera operation failed");
const jpeg = Uint8Array.of(255, 216, 1, 255, 217);

async function fixture() {
  const state = { status: 3n, declared: true, grants: false, requests: 0, users: [], closes: 0, stops: 0, scans: [], hides: 0, detached: [] };
  state.Camera = class {
    static declared() { return state.declared; }
    static async start(_, user) { state.users.push(user); return state.start ?? ok; }
    static async close() { state.closes++; state.answer?.(ok); return ok; }
    static async capture() { return state.capture ?? reply(0, jpeg); }
    static read(_, types) {
      state.scans.push(types);
      return new Promise(resolve => { state.answer = resolve; });
    }
    formats() { return [qr, "face"]; }
    failed() { return state.failed; }
    preview() { return 37; }
    detach(slot) { state.detached.push(slot); }
    stop() { state.stops++; if (!state.delayStop) state.answer(ok); }
  };
  const native = { "lith:native:camera": "export const MacCamera = state.Camera;" };
  state.session = await importWithStubs(new URL("../src/host/macos-session.ts", import.meta.url), native, state);
  const session = "export const { MacSession } = state.session;";
  const host = await importWithStubs(new URL("../src/host/macos.ts", import.meta.url), {
    ...native, "./macos-session.js": session,
    "../gen/macos.gen.js": `
      export const AVCaptureDevice = {
        authorizationStatusForMediaType(media) { state.queried = media; return state.status; },
        requestAccessForMediaTypeCompletionHandler(media, cb) { state.requested = media; state.requests++; queueMicrotask(() => cb(state.grants)); }
      };`,
  }, state);
  const { scan } = await importWithStubs(new URL("../src/host/scanner/macos.ts", import.meta.url), {
    ...native, "../macos.js": session,
  }, state);
  const { show } = await importWithStubs(new URL("../src/host/preview/macos.ts", import.meta.url), {
    "../macos.js": session,
    "@lapisui/core/external-runtime": `
      export function showExternalTexture(element, slot) {
        if (!element) throw Error("no surface");
        state.shown = slot;
        return () => { state.hides++; };
      }`,
  }, state);
  return { state, ...host, scan, show };
}

test("only an undetermined grant with a usage description can ask", async () => {
  const { state, permission, open } = await fixture();
  state.declared = false;
  state.status = 0n;
  assert.equal(await permission.get(), "prompt");
  assert.equal(state.queried, "vide");
  await assert.rejects(permission.request(), { code: "BUNDLE_REQUIRED" });
  await assert.rejects(open(), { code: "BUNDLE_REQUIRED" });
  state.declared = true;
  state.status = 1n;
  assert.equal(await permission.get(), "restricted");
  assert.equal(await permission.request(), "restricted");
  for (state.status of [2n, 1n]) await assert.rejects(open(), { code: "PERMISSION_DENIED" });
  assert.equal(state.requests, 0);
  state.status = 0n;
  await assert.rejects(open(), { code: "PERMISSION_DENIED" });
  assert.deepEqual(state.users, []);
  assert.equal(state.requested, "vide");
  state.grants = true;
  await (await open({ facing: "user" })).close();
  state.status = 3n;
  state.start = error("HARDWARE_UNAVAILABLE");
  await assert.rejects(open(), { code: "HARDWARE_UNAVAILABLE" });
  assert.equal(state.requests, 2);
  assert.deepEqual(state.users, [true, false]);
});

test("preview bindings and a replayable JPEG have independent lifetimes", async () => {
  const { state, open, show, scan } = await fixture();
  const camera = await open();
  assert.deepEqual(camera.preview, { kind: "external-texture" });
  const hide = show(camera, {});
  assert.equal(state.shown, 37);
  hide[Symbol.dispose]();
  hide[Symbol.dispose]();
  assert.equal(state.hides, 1);
  assert.throws(() => show(camera, null), { code: "INTERNAL" });
  assert.deepEqual(state.detached, [37, 37]);
  const photo = await camera.capture();
  state.capture = error("INTERNAL");
  await assert.rejects(camera.capture(), { code: "INTERNAL" });
  for (state.capture of [ok, reply(0, []), reply(0, jpeg).subarray(0, -1), reply(2)]) await assert.rejects(camera.capture(), { code: "INTERNAL" });
  await Promise.all([camera.close(), camera[Symbol.asyncDispose]()]);
  assert.equal(state.closes, 1);
  await assert.rejects(camera.capture(), { code: "INTERNAL" });
  await assert.rejects(scan(camera)[Symbol.asyncIterator]().next(), { code: "INTERNAL" });
  assert.throws(() => show(camera, {}), { code: "INTERNAL" });
  assert.deepEqual([photo.name, photo.mimeType, photo.size, photo.replay], ["capture.jpg", "image/jpeg", jpeg.length, "reopen"]);
  await assert.rejects(photo.openStream({ signal: AbortSignal.abort() }), { name: "AbortError" });
  const first = await new Response(await photo.openStream()).bytes();
  assert.deepEqual(first, jpeg);
  first.fill(0);
  assert.deepEqual(await new Response(await photo.openStream()).bytes(), jpeg);
});

test("each pending read owns metadata until a code, cancellation or session close", async () => {
  const { state, open, scan } = await fixture();
  const camera = await open();
  await assert.rejects(scan(camera, { formats: ["aztec"] })[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OPTION" });
  const feed = scan(camera, { formats: ["qr_code"] });
  const it = feed[Symbol.asyncIterator]();
  assert.deepEqual(state.scans, []);
  const pending = it.next();
  assert.deepEqual(state.scans, [[qr]]);
  await assert.rejects(feed[Symbol.asyncIterator]().next(), { code: "INTERNAL" });
  const other = scan(camera);
  await assert.rejects(other[Symbol.asyncIterator]().next(), { code: "INTERNAL" });
  assert.equal(state.stops, 0);
  state.answer(reply(0, qr, "a\0b"));
  assert.deepEqual(await pending, { value: { format: "qr_code", value: "a\0b" }, done: false });
  assert.equal(state.scans.length, 1);
  await it.return();
  assert.equal(state.stops, 0);
  const next = scan(camera);
  const reading = next[Symbol.asyncIterator]().next();
  state.delayStop = true;
  let closed = false;
  const stopping = next.close().then(() => { closed = true; });
  const disposing = next[Symbol.asyncDispose]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  state.answer(ok);
  await Promise.all([stopping, disposing]);
  assert.equal(closed, true);
  assert.equal((await reading).done, true);
  assert.equal(state.stops, 1);
  const ac = new AbortController();
  const sigRead = scan(camera, { signal: ac.signal })[Symbol.asyncIterator]().next();
  ac.abort();
  state.answer(ok);
  assert.equal((await sigRead).done, true);
  assert.equal(state.stops, 2);
  const last = scan(camera)[Symbol.asyncIterator]().next();
  await camera.close();
  assert.equal((await last).done, true);
});

test("interruption fails pending and future work with HARDWARE_UNAVAILABLE", async () => {
  const { state, open, scan, show } = await fixture();
  const camera = await open();
  const pending = scan(camera)[Symbol.asyncIterator]().next();
  state.failed = true;
  state.answer(error("HARDWARE_UNAVAILABLE"));
  await assert.rejects(pending, { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(scan(camera)[Symbol.asyncIterator]().next(), { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(camera.capture(), { code: "HARDWARE_UNAVAILABLE" });
  assert.throws(() => show(camera, {}), { code: "HARDWARE_UNAVAILABLE" });
  await camera.close();
});
