import assert from "node:assert/strict";
import test from "node:test";

import { environmentNotes, VARIABLES } from "../src/driver/environment.ts";

const notes = env => environmentNotes(Object.keys(env), name => env[name]);

test("a variable that has no effect is named with the one that has", () => {
  assert.deepEqual(notes({ LITH_GC_VERIFY_STACK: "64", LITH_CACHE_VERIFY: "1" }),
    ["LITH_GC_VERIFY_STACK has no effect; use LITH_GC=verify-stack=N", "LITH_CACHE_VERIFY has no effect; use LITH_VERIFY=cache"]);
  assert.deepEqual(notes({ LITH_CACH_DIR: "/x", LITH_UI_GPUS: "1", LITH_MAX_JOBSS: "2" }).map(note => note.split("; use ")[1]), ["LITH_CACHE_DIR", "LITH_UI_GPU", "LITH_MAX_JOBS"]);
  assert.deepEqual(notes({ LITH_VERIFY: "hir,mri," }), ['LITH_VERIFY: unknown word "mri"; it knows hir, mir, cache']);
});

test("a name of ours, and one that may be somebody else's, gets no note", () => {
  assert.deepEqual(notes({ ...Object.fromEntries(VARIABLES.map(name => [name, ""])), PATH: "/bin", LITH_APP_DATA_DIR: "/data", LITH_LEASE: "x", LITH_VERIFY: "hir,mir,cache" }), []);
});
