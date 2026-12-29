import type { NfcTag } from "../src/index.ts";
import type { VideoPresentation } from "../../video/src/index.ts";
import type { WebViewOptions } from "../../webview/src/index.ts";
import type { VerificationResult } from "../../storekit/src/index.ts";
import type { BillingFlowOptions, ProductDetails } from "../../play-billing/src/index.ts";

async function check(tag: NfcTag, presentation: VideoPresentation, result: VerificationResult,
  product: Extract<ProductDetails, { productType: "subs" }>) {
  await using session = tag;
  // @ts-expect-error native release is asynchronous
  using sync = tag;
  // @ts-expect-error a subscription requires an offer token
  const flow: BillingFlowOptions = { product };
  // @ts-expect-error a message handler must opt into specific origins
  const options: WebViewOptions = { url: "https://example.org", surfaceId: "a", onMessage() {} };
  if (!result.verified) {
    // @ts-expect-error unverified JWS cannot grant or finish
    await result.transaction.finish();
  }
  if (presentation.kind === "platform-view") {
    // @ts-expect-error protected playback cannot be treated as a texture
    const slot: "ExternalTextureSlot" = presentation.slot;
  }
}

import * as nfc from "../src/index.ts";
nfc satisfies typeof import("../src/contract.d.ts");

import * as video from "../../video/src/index.ts";
video satisfies typeof import("../../video/src/contract.d.ts");

async function playback(request: video.MediaRequest) {
  await using player = await video.openVideoPlayer(request);
  const progress: video.VideoPlaybackProgress = await player.progress();
  const seconds: [number, number | null, number] = [progress.position, progress.duration, progress.buffered];
  // @ts-expect-error video has no track queue
  progress.track;
  return seconds;
}

import * as webview from "../../webview/src/index.ts";
webview satisfies typeof import("../../webview/src/contract.d.ts");

import * as sensors from "../../sensors/src/index.ts";
sensors satisfies typeof import("../../sensors/src/contract.d.ts");

import * as playbilling from "../../play-billing/src/index.ts";
playbilling satisfies typeof import("../../play-billing/src/contract.d.ts");

import * as storekit from "../../storekit/src/index.ts";
storekit satisfies typeof import("../../storekit/src/contract.d.ts");
