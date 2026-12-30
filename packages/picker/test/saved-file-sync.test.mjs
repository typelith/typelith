// The order of a desktop save: what was written is on the disk before the new file takes the old one's name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("a save syncs its file before the rename, and a failed sync leaves the target alone", async () => {
  for (const broken of [false, true]) {
    const state = { calls: [], broken };
    const { savedFile } = await importWithStubs(new URL("../src/host/saved-file.ts", import.meta.url), {
      "lith:fs": `
        const say = (what) => async path => { state.calls.push(what); };
        export const lstat = async () => undefined, stat = lstat, realpath = async p => p, chmod = say("chmod"), rename = say("rename"), rm = say("rm"), writeFile = say("create");
        export const writeStream = () => new WritableStream({ write() { state.calls.push("write"); }, close() { state.calls.push("written"); } });
        export const open = async () => ({ async sync() { state.calls.push("sync"); if (state.broken) throw new Error("EIO"); }, close: say("close") });`,
    }, state);
    const file = await savedFile("/x/a.txt", "a.txt");
    const writer = file.writable.getWriter();
    await writer.write(new Uint8Array(1));
    if (broken) await assert.rejects(writer.close(), { code: "INTERNAL" });
    else await writer.close();
    assert.deepEqual(state.calls, ["create", "write", "written", "sync", "close", broken ? "rm" : "rename"]);
  }
});
