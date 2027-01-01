import "../../host-node/src/ts-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { open } from "../src/host/web.ts";
import { showPreview } from "../src/host/preview/web.ts";
import { scan } from "../src/host/scanner/web.ts";

function setup(play) {
  const state = { stops: 0 };
  navigator.mediaDevices = { async getUserMedia(options) {
    assert.equal(options.audio, false);
    return { getTracks: () => [{ stop() { state.stops++; } }] };
  } };
  globalThis.document = { createElement: tag => tag === "video" ? state.video = { play, videoWidth: 2, videoHeight: 2 } : {
    getContext: () => ({ drawImage() {} }),
    toBlob: (callback, type) => callback(new Blob(["png"], { type })),
  } };
  return state;
}

test("failed preview startup releases the camera", async () => {
  const state = setup(() => { throw new DOMException("blocked", "NotAllowedError"); });
  await assert.rejects(open(), { code: "PERMISSION_DENIED" });
  assert.equal(state.stops, 1);
});

test("scanner borrows preview and capture survives session disposal", async () => {
  const state = setup(() => {});
  const session = await open();
  assert.equal(session.preview.kind, "web");
  assert.ok(!("element" in session.preview));
  globalThis.BarcodeDetector = class {
    detect(element) {
      assert.equal(element, state.video);
      return [{ format: "qr_code", rawValue: "ok" }];
    }
  };
  const codes = await scan(session);
  const iterator = codes[Symbol.asyncIterator]();
  assert.deepEqual((await iterator.next()).value, { format: "qr_code", value: "ok" });
  await codes.close();
  const photo = await session.capture();
  await session.close();
  await session[Symbol.asyncDispose]();
  assert.equal(state.stops, 1);
  await assert.rejects(session.capture(), { code: "HARDWARE_UNAVAILABLE" });
  assert.equal(await new Response(await photo.openStream()).text(), "png");
});

test("the preview fills its element until it is hidden, and mirrors a camera that looks at the user", async () => {
  for (const [facing, mirrored] of [["user", true], ["environment", false]]) {
    const state = setup(() => {});
    const session = await open({ facing });
    const video = state.video, children = [];
    video.style = {};
    video.srcObject.getVideoTracks = () => [{ getSettings: () => ({ facingMode: facing }) }];
    video.remove = () => { children.length = 0; };
    const hide = showPreview(session, { prepend: child => children.unshift(child) });
    assert.deepEqual(children, [video]);
    assert.match(video.style.cssText, /object-fit:cover/);
    assert.equal(video.style.cssText.includes("scaleX(-1)"), mirrored);
    hide();
    assert.deepEqual(children, []);
    await session.close();
  }
});
