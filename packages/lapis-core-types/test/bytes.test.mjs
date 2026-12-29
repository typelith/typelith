// Bytes a capability hands out go straight into `new Blob([bytes])`. The DOM library types a view by its buffer and takes only views of
// an ArrayBuffer there, so a result declared as plain `Uint8Array` (which may view shared memory) is refused in a web page.
// A native app is checked with Typelith's library, whose views have no such parameter; the same declarations have to check there too.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { withTargetConfig } from "./support/libraries.mjs";
import { tsc } from "../../../tools/lib/tsc.mjs";

const packages = resolve(import.meta.dirname, "../..");
const from = path => JSON.stringify(join(packages, path));

const imports = `
import type * as Picker from ${from("picker/src/index.ts")};
import type * as Keychain from ${from("keychain/src/index.ts")};
import type * as Signing from ${from("keychain/src/signing.ts")};
import type * as App from ${from("app/src/index.ts")};
import type * as Audio from ${from("audio/src/record.ts")};
import type * as Camera from ${from("camera/src/index.ts")};
import type * as MediaLibrary from ${from("media-library/src/manage.ts")};
import type * as Bluetooth from ${from("bluetooth/src/index.ts")};
import type * as Nfc from ${from("nfc/src/index.ts")};
import type * as Clipboard from ${from("clipboard/src/index.ts")};
import type * as Passkeys from ${from("passkeys/src/index.ts")};
import type * as WebView from ${from("webview/src/index.ts")};
import type * as Image from ${from("image/src/index.ts")};
import type * as Loro from ${from("loro/src/index.ts")};
import type * as LoroStore from ${from("loro/src/store/index.ts")};
type Chunk<S extends { openStream(): Promise<ReadableStream<unknown>> }> = Awaited<ReturnType<S["openStream"]>> extends ReadableStream<infer C> ? C : never;
type Result<F extends (...args: never[]) => unknown> = NonNullable<Awaited<ReturnType<F>>>;
declare function some<T>(): T;
`;
const results = {
  "picker: PickedFile.readBytes": `Result<Picker.PickedFile["readBytes"]>`,
  "picker: a chunk of PickedFile.openStream": `Chunk<Picker.PickedFile>`,
  "app: a chunk of an opened file": `Chunk<App.OpenItemSelection["files"][number]>`,
  "audio: a chunk of a recording": `Chunk<Result<Audio.Recorder["stop"]>>`,
  "camera: a chunk of a photo": `Chunk<Result<Camera.CameraSession["capture"]>>`,
  "media-library: a chunk of an asset": `Chunk<MediaLibrary.MediaAsset>`,
  "keychain: getBytes": `Result<typeof Keychain.getBytes>`,
  "keychain: public point": `Signing.SigningKey["publicKey"]`,
  "keychain: signature": `Result<typeof Signing.sign>`,
  "bluetooth: BleConnection.read": `Result<Bluetooth.BleConnection["read"]>`,
  "nfc: NfcTag.transceive": `Result<Nfc.NfcTag["transceive"]>`,
  "nfc: NdefRecord.data": `Result<Nfc.NfcTag["readNdef"]>[number]["data"]`,
  "clipboard: readImagePng": `Result<typeof Clipboard.readImagePng>`,
  "webview: WebMessage.data": `WebView.WebMessage["data"]`,
  "passkeys: rawId": `Passkeys.RegistrationCredential["rawId"]`,
  "passkeys: registration clientDataJSON": `Passkeys.RegistrationCredential["response"]["clientDataJSON"]`,
  "passkeys: attestationObject": `Passkeys.RegistrationCredential["response"]["attestationObject"]`,
  "passkeys: authentication clientDataJSON": `Passkeys.AuthenticationCredential["response"]["clientDataJSON"]`,
  "passkeys: authenticatorData": `Passkeys.AuthenticationCredential["response"]["authenticatorData"]`,
  "passkeys: signature": `Passkeys.AuthenticationCredential["response"]["signature"]`,
  "passkeys: userHandle": `NonNullable<Passkeys.AuthenticationCredential["response"]["userHandle"]>`,
  "image: ResizedImage.data": `Result<typeof Image.resizeImage>["data"]`,
  "loro: LoroDoc.export": `Result<Loro.LoroDoc["export"]>`,
  "loro: LoroDoc.version": `Result<Loro.LoroDoc["version"]>`,
  "loro: LoroDoc.frontiers": `Result<Loro.LoroDoc["frontiers"]>`,
  "loro/store: Version.frontiers": `LoroStore.Version["frontiers"]`,
  "loro/store: Commit.update": `LoroStore.Commit["update"]`,
};
const targets = { "a web page, with the DOM library": "web", "a native app, with Typelith's library": "android" };

for (const [name, target] of Object.entries(targets)) {
  describe(`new Blob([bytes]) checks in ${name}`, () => {
    const dir = mkdtempSync(join(import.meta.dirname, ".bytes-"));
    after(() => rmSync(dir, { recursive: true, force: true }));
    const lines = imports.split("\n"), at = new Map();
    for (const [name, type] of Object.entries(results)) at.set(name, lines.push(`new Blob([some<${type}>()]);`));
    // the probe can tell the two kinds apart: a view that may be shared is refused by the DOM library
    const shared = lines.push(`new Blob([some<Uint8Array>()]);`);
    const wrong = lines.push(`new Blob([some<number>()]);`);
    writeFileSync(join(dir, "probe.ts"), lines.join("\n"));
    let checked;
    const check = () => checked ??= (async () => {
      const { stdout } = await withTargetConfig(dir, target, {
        extends: join(packages, "tsconfig/tsconfig.json"),
        compilerOptions: { target: "ESNext", module: "NodeNext", moduleDetection: "force", types: [], noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true },
        files: [join(dir, "probe.ts")],
      }, config => tsc(["-p", config, "--pretty", "false"]));
      return stdout.split(/\r?\n/).filter(line => line.includes("probe.ts("));
    })();
    const problems = async line => (await check()).filter(problem => problem.includes(`probe.ts(${line},`));

    for (const [name, line] of at) test(name, async () => assert.deepEqual(await problems(line), []));
    test("only the results above were in question", async () => {
      const others = (await check()).filter(p => ![...at.values(), shared, wrong].some(line => p.includes(`probe.ts(${line},`)));
      assert.deepEqual(others, []);
      assert.equal((await problems(shared)).length, target === "web" ? 1 : 0);
      assert.equal((await problems(wrong)).length, 1);
    });
  });
}
