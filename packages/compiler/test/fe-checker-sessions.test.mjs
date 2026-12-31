// One checker process answers all sessions of a Node process, one after the other. Its threads keep what they know of a program by a
// name; when the number of a closed session was given to the next one, that one got the module keys of the closed one's files.
import { it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";

import { openChecker } from "../../../tools/lib/checker.mjs";

it("the number of a closed session is not given out again, and names no session", async () => {
  const numbers = [];
  let last;
  for (let i = 0; i < 200; i++) {
    last = openChecker(tmpdir());
    await last.closeChecker();
    numbers.push(last.sessionId());
  }
  assert.equal(new Set(numbers).size, numbers.length);
  await assert.rejects(last.closeChecker(), /no session/);
});
